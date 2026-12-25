import { expect, test } from "@playwright/test";

import { catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openSavedMaps, robotPicker, spaceTab } from "./map_studio_v4_space_nav.mjs";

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

const holdRoomSelectionChunk = async (page) => {
  let requestedResolve;
  let releaseResolve;
  const requested = new Promise((resolve) => { requestedResolve = resolve; });
  const blocked = new Promise((resolve) => { releaseResolve = resolve; });
  await page.route("**/map_studio_v4/chunks/room-selection-*.js", async (route) => {
    requestedResolve(route.request().url());
    await blocked;
    await route.continue();
  });
  return { requested, async releaseAndWait() {
    const url = await requested;
    releaseResolve();
    await page.evaluate(async (heldModule) => {
      // Join the same module evaluation, then let the original intent's
      // promise continuations drain before reading the workflow.
      await import(heldModule);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }, url);
  } };
};

const roomCatalog = { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [] };

const mountRoomPanel = async (page) => {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged", userData: null, initialPlanCatalog: roomCatalog,
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  return { fixture, panel };
};

test("idle Home loads no space chunk", async ({ page }) => {
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await expect(panel.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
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
  await spaceTab(panel, "Plans").click();
  await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
  expect([...new Set(requested)].sort()).toEqual(["plans-effects", "plans-space"]);
  expect(requested.filter((chunk) => chunk === "plans-space")).toHaveLength(1);
});

test("opening Map history loads only the Activity chunk", async ({ page }) => {
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await openSavedMaps(panel);
  await expect(panel.getByRole("heading", { level: 2, name: "Map history" })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  expect([...new Set(requested)].sort()).toEqual(["activity-effects", "activity-space"]);
});

const intent = (panel, detail) => panel.locator("matic-map-shell-v4").evaluate((element, value) => element.dispatchEvent(
  new CustomEvent("matic-workspace-intent", { detail: value, bubbles: true, composed: true }),
), detail);

test("room selection import failure is cached and Try again reloads into Rooms", async ({ page }) => {
  let attempts = 0;
  await page.addInitScript(() => {
    window.__unhandledRejections = [];
    window.addEventListener("unhandledrejection", (event) => window.__unhandledRejections.push(String(event.reason)));
  });
  await page.route("**/map_studio_v4/chunks/room-selection-*.js", (route) => {
    attempts += 1;
    return attempts === 1 ? route.abort() : route.continue();
  });
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    userData: null,
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [] },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  const failure = page.getByRole("alert").filter({ hasText: "This part of Matic Map didn't load." });
  await expect(failure).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");

  await intent(panel, { type: "open-workflow", workflow: "rooms" });
  await expect(failure).toBeVisible();
  expect(attempts).toBe(1);
  expect(await page.evaluate(() => window.__unhandledRejections)).toEqual([]);

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await reloaded;
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const resumed = page.locator(fixture.panelTag);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("rooms");
  await expect(resumed.getByRole("heading", { level: 2, name: "Choose rooms", exact: true })).toBeVisible();
  expect(attempts).toBe(2);
  expect(await page.evaluate(() => window.__unhandledRejections)).toEqual([]);
});

test("a pending Rooms open is retired after leaving and returning Home", async ({ page }) => {
  const chunk = await holdRoomSelectionChunk(page);
  const { panel } = await mountRoomPanel(page);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await chunk.requested;
  await intent(panel, { type: "open-workflow", workflow: "plans" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("plans");
  await intent(panel, { type: "open-workflow", workflow: "none" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");

  await chunk.releaseAndWait();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().selection.roomIds)).toEqual([]);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("rooms");
});

test("a pending Select all is retired after its context changes", async ({ page }) => {
  const chunk = await holdRoomSelectionChunk(page);
  const { panel } = await mountRoomPanel(page);
  await intent(panel, { type: "select-all-rooms" });
  await chunk.requested;
  await intent(panel, { type: "open-workflow", workflow: "plans" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("plans");
  await intent(panel, { type: "open-workflow", workflow: "none" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");

  await chunk.releaseAndWait();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().selection.roomIds)).toEqual([]);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("rooms");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().selection.roomIds)).toEqual([]);
});

test("a pending Rooms open is retired after disconnect and reconnect", async ({ page }) => {
  const chunk = await holdRoomSelectionChunk(page);
  const { panel } = await mountRoomPanel(page);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await chunk.requested;
  await panel.evaluate((element) => {
    document.body.replaceChildren();
    document.body.append(element);
  });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  await chunk.releaseAndWait();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("rooms");
});

test("a pending Rooms open is retired after a robot switchback", async ({ page }) => {
  const chunk = await holdRoomSelectionChunk(page);
  const entryA = catalogEntry();
  const entryB = {
    ...entryA,
    entry_id: "synthetic-entry-b",
    scene_url: entryA.scene_url.replace("/synthetic", "/synthetic-b"),
    history_url: entryA.history_url.replace("/synthetic", "/synthetic-b"),
    areas_url: entryA.areas_url.replace("/synthetic", "/synthetic-b"),
    plans_url: entryA.plans_url.replace("/synthetic", "/synthetic-b"),
  };
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialCatalogEntries: [entryA, entryB],
    initialRobotStates: {
      "vacuum.synthetic": { state: "idle", attributes: { matic_entry_id: "synthetic-entry" } },
      "vacuum.synthetic_b": { state: "docked", attributes: { matic_entry_id: "synthetic-entry-b" } },
    },
    initialPlanCatalog: roomCatalog,
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await chunk.requested;

  const pickerB = await robotPicker(panel);
  await pickerB.selectOption("synthetic-entry-b");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().selection.entryId)).toBe("synthetic-entry-b");
  const pickerA = await robotPicker(panel);
  await pickerA.selectOption("synthetic-entry");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().selection.entryId)).toBe("synthetic-entry");
  await intent(panel, { type: "open-workflow", workflow: "none" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");

  await chunk.releaseAndWait();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
});

test("Map history reads while the Activity effects chunk still loads", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/activity-effects-*.js", () => {});
  await page.goto("/");
  const { panel, requested } = await mount(page);
  await openSavedMaps(panel);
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
  await openSavedMaps(panel);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await expect.poll(() => attempts).toBe(1);
  // On the live map the floor list reads itself again, which clears the message.
  await intent(panel, { type: "set-history", historyId: await panel.evaluate((element) =>
    element.getWorkspaceSnapshot().resources.history.value.floors.flatMap(({ snapshots }) => snapshots)[0].id) });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().selection.historyId)).not.toBeNull();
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
