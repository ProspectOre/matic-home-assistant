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
  await page.waitForTimeout(200);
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

test("a Plans effects chunk that fails to load says the plans couldn't load and offers Try again", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/plans-effects-*.js", (route) => route.abort());
  await page.goto("/");
  const { panel } = await mount(page);
  await panel.getByRole("button", { name: "Your plans", exact: true }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.problem))
    .toBe("plan-module-unavailable");
  await expect(panel.getByRole("alert").filter({ hasText: "Home Assistant couldn't load rooms and plans." })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.planReads)).toBe(0);
});
