import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// Each space's views and effects are a lazy chunk of their own (shell.ts,
// effects.ts): a space loads its chunks when it is entered, and no other's.

const SPACE_CHUNKS = ["home-space", "plans-space", "activity-space", "robot-settings", "plans-effects", "activity-effects"];

const mount = async (page) => {
  const requested = [];
  page.on("request", (request) => {
    const chunk = /\/map_studio_v4\/chunks\/([a-z-]+)-[A-Z0-9]+\.js$/u.exec(new URL(request.url()).pathname)?.[1];
    if (chunk && SPACE_CHUNKS.includes(chunk)) requested.push(chunk);
  });
  // Without home shortcuts, idle Home needs no space chunk.
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: null });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  return { panel, requested };
};

test("idle Home loads no space chunk", async ({ page }) => {
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await expect(panel.getByRole("button", { name: "Your plans", exact: true })).toBeVisible();
  // Home has settled once its optional controls and shortcuts are in and the
  // frame after that update has painted; any chunk Home asks for is asked by then.
  await expect.poll(() => panel.evaluate((element) => {
    const { optionalUiReady, homePins } = element.getWorkspaceSnapshot();
    return optionalUiReady && homePins.status !== "loading";
  })).toBe(true);
  await panel.evaluate(async (element) => {
    await element.updateComplete;
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(requested).toEqual([]);
});

test("opening Plans loads only the Plans chunk", async ({ page }) => {
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await panel.getByRole("button", { name: "Your plans", exact: true }).click();
  await expect(panel.getByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
  expect([...new Set(requested)].sort()).toEqual(["plans-effects", "plans-space"]);
  expect(requested.filter((chunk) => chunk === "plans-space")).toHaveLength(1);
});

test("opening Map history loads only the Activity chunk", async ({ page }) => {
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await panel.getByRole("button", { name: /^Map history Browse earlier floor maps\./ }).click();
  await expect(panel.getByRole("heading", { level: 2, name: "Map history" })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  expect([...new Set(requested)].sort()).toEqual(["activity-effects", "activity-space"]);
});

const intent = (panel, detail) => panel.locator("matic-map-shell-v4").evaluate((element, value) => element.dispatchEvent(
  new CustomEvent("matic-workspace-intent", { detail: value, bubbles: true, composed: true }),
), detail);

test("Map history reads while the Activity effects chunk still loads", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/activity-effects-*.js", () => {});
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await panel.getByRole("button", { name: /^Map history Browse earlier floor maps\./ }).click();
  await expect.poll(() => requested.includes("activity-effects")).toBe(true);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await expect(panel.getByRole("group", { name: "Mapped floors" })).toBeVisible();
});

test("an Activity effects chunk that fails says Map history is unavailable, and Try again reloads it", async ({ page }) => {
  let attempts = 0;
  await page.route("**/map_studio_v4/chunks/activity-effects-*.js", (route) => {
    attempts += 1;
    return attempts === 1 ? route.abort() : route.continue();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: null });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await panel.getByRole("button", { name: /^Map history Browse earlier floor maps\./ }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await expect.poll(() => attempts).toBe(1);
  // Refresh and Compare are the chunk's; each says it can't run.
  for (const detail of [{ type: "refresh-history" }, { type: "set-comparison-active", value: true }]) {
    await intent(panel, detail);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.problem))
      .toBe("history-module-unavailable");
  }
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().comparisonActive)).toBe(false);
  await expect(panel.getByRole("alert").filter({ hasText: "Map history is unavailable right now." })).toBeVisible();

  const reloaded = page.waitForEvent("load");
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  await reloaded;
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const resumed = page.locator(fixture.panelTag);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("history");
  await expect.poll(() => attempts).toBe(2);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await intent(resumed, { type: "refresh-history" });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.historyReads)).toBeGreaterThan(1);
  expect(await resumed.evaluate((element) => element.getWorkspaceSnapshot().resources.history.problem)).toBeNull();
});
