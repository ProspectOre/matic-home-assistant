import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { robotPicker, spaceTab } from "./map_studio_v4_space_nav.mjs";

// The live map's layers sit one tap away beside Fit map, and each robot's
// choice is saved in this browser and comes back after a reload. A key on the
// map names what the carpet, vent, zone and trail outlines mean.

const RUG = [[0.3, 0.3], [1.2, 0.3], [1.2, 0.9], [0.3, 0.9]];
const VENT = [[1.5, 0.3], [1.8, 0.3], [1.8, 0.42], [1.5, 0.42]];
const FLOOR_TYPES = { entry_id: "synthetic", page_count: 1, truncated: false, layers: { carpet: [RUG], vent: [VENT] } };
const SURVEY = { enabled: true, cell_size: 0.3048, cells: [] };
const ZONE = [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]];
const AREAS = {
  scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [],
  zones: ["no_go", "stairs", "pass_through", "unknown"]
    .map((kind) => ({ kind, outline: ZONE, holes: [], room_ids: [], area_ids: [] })),
};
const PREFERENCES = "matic-map-studio:v4:synthetic-admin";

const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", wifiSignal: SURVEY, floorTypes: FLOOR_TYPES, ...options });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  return panel;
};
const shown = (panel) => panel.evaluate((element) => {
  const { trail, wifiSignal, floorTypes } = element.getWorkspaceSnapshot();
  return { trail: trail?.id ?? null, wifi: wifiSignal?.status ?? null, floorTypes: floorTypes?.status ?? null };
});
const quick = (panel, layer) => panel.locator(`[data-layer-control=${layer}]`);
const openLayers = async (panel) => {
  const menu = panel.locator(".map-control-panel");
  if (!(await menu.isVisible().catch(() => false))) await panel.getByRole("button", { name: "Map options", exact: true }).click();
};
const keyRows = (panel) => panel.locator(".map-key li").allInnerTexts();
const saved = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.layers ?? null, PREFERENCES);

test("each layer is available in Layers and comes back after a reload", async ({ page }) => {
  let panel = await mount(page);
  await openLayers(panel);
  await expect(quick(panel, "wifi")).toHaveAttribute("aria-pressed", "false");
  await expect(quick(panel, "floor-types")).toContainText("Carpet");
  expect(await saved(page) ?? {}).toEqual({});

  await quick(panel, "floor-types").click();
  await quick(panel, "wifi").click();
  await expect.poll(() => shown(panel)).toEqual({ trail: null, wifi: "ready", floorTypes: "ready" });
  await expect(quick(panel, "floor-types")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => keyRows(panel)).toEqual(["Carpet", "Floor vent"]);
  await expect(quick(panel, "wifi")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => saved(page)).toEqual({ "synthetic-entry": { trail: false, wifi: true, floorTypes: true, zones: true, labels: true } });

  // Home Assistant mounts the panel afresh on every page load.
  panel = await mount(page);
  await expect.poll(() => shown(panel)).toEqual({ trail: null, wifi: "ready", floorTypes: "ready" });
  await openLayers(panel);
  await expect(quick(panel, "wifi")).toHaveAttribute("aria-pressed", "true");
  await quick(panel, "wifi").click();
  await expect.poll(() => saved(page)).toEqual({ "synthetic-entry": { trail: false, wifi: false, floorTypes: true, zones: true, labels: true } });
});

test("the live trail is saved too, and the key names it", async ({ page }) => {
  let panel = await mount(page);
  await openLayers(panel);
  await quick(panel, "trail").click();
  await expect.poll(() => shown(panel)).toMatchObject({ trail: "live" });
  await expect.poll(() => keyRows(panel)).toEqual(["Robot trail, earlier to later", "Direction of travel"]);
  await expect.poll(() => saved(page)).toEqual({ "synthetic-entry": { trail: true, wifi: false, floorTypes: false, zones: true, labels: true } });

  panel = await mount(page);
  await expect.poll(() => shown(panel)).toEqual({ trail: "live", wifi: null, floorTypes: null });
  await openLayers(panel);
  await expect(quick(panel, "trail")).toHaveAttribute("aria-pressed", "true");
});

test("the live trail comes back when a past clean's can't be read, and its layer still turns off", async ({ page }) => {
  const panel = await mount(page);
  await openLayers(panel);
  await quick(panel, "trail").click();
  await expect.poll(() => shown(panel)).toMatchObject({ trail: "live" });
  // The fixture keeps no past trail, so its read is refused.
  await page.evaluate(() => {
    window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [{
      id: "run-1", source: "home_assistant", started_at: "2026-10-29T10:00:00Z", ended_at: "2026-10-29T10:30:00Z",
      plan_name: "Daily", outcome: "finished", ending: "finished", rooms: [], areas: [], trail: "trail-1", thumbnail: null }] };
  });
  await spaceTab(panel, "Activity").click();
  await panel.locator('[data-run="run-1"]').click();
  await expect(panel.getByRole("button", { name: "Show trail on map", exact: true })).toBeVisible();
  await expect.poll(() => shown(panel)).toMatchObject({ trail: "live" });

  await openLayers(panel);
  await quick(panel, "trail").click();
  await expect.poll(() => shown(panel)).toMatchObject({ trail: null });
  await page.waitForTimeout(200);
  expect(await shown(panel)).toMatchObject({ trail: null });
});

test("a clean under way offers the live trail from its page while the layer is off", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => {
    window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [{
      id: "run-1", source: "home_assistant", started_at: "2026-10-29T10:00:00Z", ended_at: null,
      plan_name: "Daily", outcome: "running", ending: "running", rooms: [], areas: [], trail: "trail-1", thumbnail: null }] };
  });
  await spaceTab(panel, "Activity").click();
  await panel.locator('[data-run="run-1"]').click();
  const show = panel.getByRole("button", { name: "Show trail on map", exact: true });
  await show.click();
  await expect.poll(() => shown(panel)).toMatchObject({ trail: "live" });
  await expect(show).toHaveCount(0);
  await expect.poll(async () => (await saved(page))["synthetic-entry"].trail).toBe(true);
});

test("the key names each zone kind the Matic app draws, and a zone of unknown purpose", async ({ page }) => {
  const panel = await mount(page, { initialAreasCatalog: AREAS });
  await expect.poll(() => keyRows(panel)).toEqual(["No-go zone", "Stairs", "Pass-through zone", "Zone set in the Matic app"]);
  await page.screenshot({ path: test.info().outputPath("map-key.png") });
});

test("@mobile the full map key heading can be tapped to hide and show the legend", async ({ page }) => {
  const panel = await mount(page, { initialAreasCatalog: AREAS });
  const heading = panel.locator(".map-key > summary");
  const rows = panel.locator(".map-key ul");
  await expect(rows).toBeVisible();
  for (const open of [true, false]) {
    const box = await heading.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await heading.tap({ position: { x: 8, y: box.height - 4 } });
    await expect(rows).toBeVisible({ visible: !open });
  }
});

test("the layer toggles and key fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mount(page, { initialAreasCatalog: AREAS });
  await openLayers(panel);
  const sheet = panel.locator(".map-control-panel");
  const row = quick(panel, "floor-types");
  await expect(row).toBeVisible();
  expect((await row.boundingBox()).width).toBeGreaterThan((await sheet.boundingBox()).width * 0.8);
  await quick(panel, "floor-types").click();
  await expect.poll(() => keyRows(panel)).toEqual(["Carpet", "Floor vent", "No-go zone", "Stairs", "Pass-through zone", "Zone set in the Matic app"]);
  for (const target of [panel.locator(".map-tools"), panel.locator(".map-key")]) {
    const box = await target.boundingBox();
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844).toBe(true);
  }
  await page.screenshot({ path: test.info().outputPath("layers-mobile.png") });
  // Help lives in View with Fit, in the same Map options panel.
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toHaveAttribute("aria-expanded", "true");
  const view = panel.getByRole("group", { name: "View", exact: true });
  const helpAction = view.getByRole("button", { name: "Map controls", exact: true });
  await expect(helpAction).toBeVisible();
  const helpBox = await helpAction.boundingBox();
  expect(helpBox.width).toBeGreaterThanOrEqual(44);
  expect(helpBox.height).toBeGreaterThanOrEqual(44);
  await helpAction.click();
  const help = await panel.getByRole("dialog", { name: "How to move the map", exact: true }).boundingBox();
  const tools = await panel.locator(".map-tools").boundingBox();
  expect(help.y).toBeGreaterThanOrEqual(tools.y + tools.height);
});

const entry = (id, key, extra = {}) => ({
  entry_id: id, scene_url: "/api/matic_robot/slam_scene/synthetic",
  history_url: `/api/matic_robot/slam_history/${id}`, areas_url: `/api/matic_robot/areas/${id}`,
  plans_url: `/api/matic_robot/plans/${id}`, map_revision: 7, map_floor_coherent: true, map_session_verified: true,
  map_session_key: key.repeat(64), map_complete: true, map_truncated: false, selected_floor_ordinal: 1, map_floor_ordinal: 1,
  history_count: 1, history_floor_count: 2, map_health: "ready", stream_failures: 0, bootstrap_state: "complete",
  bootstrap_photo_seen: true, bootstrap_structure_seen: true, bootstrap_failures: 0, runner_locked: false,
  stop_settle_pending: false, plan_running: false, native_reconciliation_pending: false, native_session_active: false,
  floor_layers_url: "/api/matic_robot/floor_layers/synthetic", ...extra,
});

test("each robot keeps its own layers and a new robot starts with the defaults @household", async ({ page }) => {
  const panel = await mount(page, {
    initialCatalogEntries: [
      entry("synthetic-entry", "a", { wifi_heatmap_url: "/api/matic_robot/wifi_heatmap/synthetic" }),
      entry("synthetic-entry-b", "b"),
    ],
    initialRobotStates: {
      "vacuum.synthetic": { state: "idle", attributes: { matic_entry_id: "synthetic-entry" } },
      "vacuum.synthetic_b": { state: "docked", attributes: { matic_entry_id: "synthetic-entry-b" } },
    },
  });
  await openLayers(panel);
  await quick(panel, "wifi").click();
  await expect.poll(() => shown(panel)).toMatchObject({ wifi: "ready" });

  await (await robotPicker(panel)).selectOption("synthetic-entry-b");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry?.entryId)).toBe("synthetic-entry-b");
  await expect(panel.locator("[data-map-panel]")).toHaveCount(0);
  await openLayers(panel);
  await expect(quick(panel, "floor-types")).toHaveAttribute("aria-pressed", "false");
  expect(await shown(panel)).toMatchObject({ wifi: null, floorTypes: null });
  await quick(panel, "floor-types").click();
  await expect.poll(() => shown(panel)).toMatchObject({ floorTypes: "ready" });

  await (await robotPicker(panel)).selectOption("synthetic-entry");
  await expect.poll(() => shown(panel)).toEqual({ trail: null, wifi: "ready", floorTypes: null });
  await expect.poll(() => saved(page)).toEqual({
    "synthetic-entry": { trail: false, wifi: true, floorTypes: false, zones: true, labels: true },
    "synthetic-entry-b": { trail: false, wifi: false, floorTypes: true, zones: true, labels: true },
  });
});

test("a late layer read for one robot never replaces the next robot's layers @household", async ({ page }) => {
  const cell = (dbm) => ({ enabled: true, cell_size: 0.3048, cells: [{ x: 0.152, y: 0.152, size: 0.3048, dbm, samples: 1, updated_at: Math.floor(Date.now() / 1000) }] });
  const layers = (key) => ({ wifi_heatmap_url: `/api/matic_robot/wifi_heatmap/${key}`, floor_layers_url: `/api/matic_robot/floor_layers/${key}` });
  await page.addInitScript(() => {
    window.__layerReplies = {
      "/api/matic_robot/wifi_heatmap/a": { enabled: true, cell_size: 0.3048, cells: [{ x: 0.152, y: 0.152, size: 0.3048, dbm: -48, samples: 1, updated_at: Math.floor(Date.now() / 1000) }] },
      "/api/matic_robot/floor_layers/a": { entry_id: "a", page_count: 1, truncated: false, layers: { carpet: [[[0.3, 0.3], [1.2, 0.3], [1.2, 0.9]]], vent: [] } },
    };
  });
  const panel = await mount(page, {
    wifiSignal: cell(-88),
    floorTypes: { ...FLOOR_TYPES, layers: { carpet: [], vent: [VENT] } },
    initialCatalogEntries: [entry("synthetic-entry", "a", layers("a")), entry("synthetic-entry-b", "b", layers("b"))],
    initialRobotStates: {
      "vacuum.synthetic": { state: "idle", attributes: { matic_entry_id: "synthetic-entry" } },
      "vacuum.synthetic_b": { state: "docked", attributes: { matic_entry_id: "synthetic-entry-b" } },
    },
  });
  await openLayers(panel);
  const content = () => panel.evaluate((element) => {
    const { resources, wifiSignal, floorTypes } = element.getWorkspaceSnapshot();
    return { entry: resources.entry?.entryId, wifi: wifiSignal?.status === "ready" ? wifiSignal.cells.map((cell) => cell.dbm) : null,
      carpet: floorTypes?.status === "ready" ? floorTypes.carpet.length : null, vent: floorTypes?.status === "ready" ? floorTypes.vent.length : null };
  });
  const robot = () => robotPicker(panel);
  await quick(panel, "wifi").click();
  await quick(panel, "floor-types").click();
  await expect.poll(content).toEqual({ entry: "synthetic-entry", wifi: [-48], carpet: 1, vent: 0 });
  await (await robot()).selectOption("synthetic-entry-b");
  await expect(panel.locator("[data-map-panel]")).toHaveCount(0);
  await openLayers(panel);
  await quick(panel, "wifi").click();
  await quick(panel, "floor-types").click();
  const b = { entry: "synthetic-entry-b", wifi: [-88], carpet: 0, vent: 1 };
  await expect.poll(content).toEqual(b);

  // Robot A's restored layers are still being read when the user switches back to B.
  await page.evaluate(() => { window.__panelFixture.deferNextLayerRead(); window.__panelFixture.deferNextLayerRead(); });
  await (await robot()).selectOption("synthetic-entry");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingLayerReadCount())).toBe(2);
  await (await robot()).selectOption("synthetic-entry-b");
  await expect.poll(content).toEqual(b);
  await page.evaluate(() => { window.__panelFixture.releaseLayerRead(); window.__panelFixture.releaseLayerRead(); });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(await content()).toEqual(b);
});

test("Layers counts the switches on this map and resets only those choices", async ({ page }) => {
  const panel = await mount(page);
  await openLayers(panel);
  const options = panel.locator("[data-map-panel]");
  const count = options.locator(".layer-count");
  const reset = options.getByRole("button", { name: "Reset layers" });
  await expect(count).toHaveText("2 of 5 on");
  await expect(reset).toBeDisabled();
  for (const key of ["labels", "zones", "trail", "floor-types", "wifi"]) await quick(panel, key).click();
  await expect(count).toHaveText("3 of 5 on");
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(count).toHaveText("2 of 5 on");
  await expect(reset).toBeDisabled();
  for (const key of ["labels", "zones"]) await expect(quick(panel, key)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => shown(panel)).toEqual({ trail: null, wifi: null, floorTypes: null });
  await expect.poll(() => saved(page)).toEqual({ "synthetic-entry": {
    trail: false, wifi: false, floorTypes: false, zones: true, labels: true,
  } });
  await expect(options).toBeVisible();
});

test("Map options makes room on a phone and returns the sheet without losing a selection @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mount(page);
  const menu = panel.getByRole("button", { name: "Map options", exact: true });
  const sheet = panel.locator(".mobile-sheet");
  const palette = panel.locator("[data-map-panel]");
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await menu.tap();
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(palette).toBeVisible();
  await expect.poll(() => palette.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const targets = [...node.querySelectorAll("[data-layer-control]")].map((button) => button.getBoundingClientRect());
    return targets.length === 5 && targets.every((r) => r.height >= 44 && r.top >= box.top && r.bottom <= box.bottom);
  })).toBe(true);
  await quick(panel, "labels").tap();
  await expect(quick(panel, "labels")).toHaveAttribute("aria-pressed", "false");
  await menu.tap();
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await menu.tap();
  await expect(quick(panel, "labels")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(palette).toHaveCount(0);
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await sheet.getByRole("button", { name: "Collapse panel" }).press("Enter");
  await menu.tap();
  await expect(palette).toBeVisible();
  await menu.tap();
  await expect(palette).toHaveCount(0);
  await expect(sheet).toHaveAttribute("data-detent", "peek");
});

test("Zoom buttons stop at the limits after a gesture", async ({ page }) => {
  const panel = await mount(page);
  await openLayers(panel);
  const canvas = panel.locator("matic-map-canvas-v4");
  const controls = panel.locator("[data-map-panel]");
  for (const [factor, start, label, end] of [[1.1, "110%", "Zoom out", "100%"], [9, "900%", "Zoom in", "1000%"]]) {
    await canvas.evaluate((element, scale) => element.zoomBy(scale), factor);
    await expect(controls.locator("output")).toHaveText(start);
    const button = controls.getByRole("button", { name: label });
    await button.click();
    await expect(controls.locator("output")).toHaveText(end);
    await expect(button).toBeDisabled();
  }
});

test("Zoom updates the camera in place and Fit restores the floor and launcher focus", async ({ page }) => {
  const panel = await mount(page);
  await openLayers(panel);
  const controls = panel.locator("[data-map-panel]");
  const percent = controls.locator("output");
  await expect(percent).toHaveText("100%");
  const decrease = controls.getByRole("button", { name: "Zoom out" });
  await expect(decrease).toBeDisabled();
  await controls.getByRole("button", { name: "Zoom in" }).click();
  await expect(percent).toHaveText("125%");
  await decrease.click();
  await expect(percent).toHaveText("100%");
  await controls.getByRole("button", { name: "Zoom in" }).click();
  await controls.getByRole("button", { name: "Fit map" }).click();
  const menu = panel.getByRole("button", { name: "Map options", exact: true });
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await openLayers(panel);
  await expect(percent).toHaveText("100%");
  await panel.getByRole("heading", { name: "Matic Map", exact: true }).click();
  await expect(controls).toHaveCount(0);
});

test("a short sheet keeps map controls usable above the robot status and goes back to full", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 390 });
  const panel = await mount(page);
  const sheet = panel.locator(".mobile-sheet");
  await expect(sheet).toHaveAttribute("data-detent", "full");
  await openLayers(panel);
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  const controls = panel.locator("[data-map-panel]");
  await expect.poll(() => controls.evaluate((el) => el.clientHeight)).toBeGreaterThan(125);
  expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await quick(panel, "wifi").click();
  await expect(quick(panel, "wifi")).toHaveAttribute("aria-pressed", "true");
  const box = await controls.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual((await sheet.boundingBox()).y);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveAttribute("data-detent", "full");
});

test("Reset on a saved map preserves hidden live layers", async ({ page }) => {
  const panel = await mount(page);
  await openLayers(panel);
  for (const key of ["labels", "zones", "trail", "floor-types", "wifi"]) await quick(panel, key).click();
  const live = { zones: false, trail: true, floorTypes: true, wifi: true };
  const choices = async () => (await saved(page))?.["synthetic-entry"];
  await expect.poll(choices).toEqual({ ...live, labels: false });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-floor", floorId: "saved-1" }, bubbles: true, composed: true,
    }),
  ));
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingHistoryScenes.length)).toBe(1);
  await page.evaluate(() => window.__panelFixture.pendingHistoryScenes[0]());
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openLayers(panel);
  await expect(panel.locator(".layer-count")).toHaveText("0 of 1 on");
  await panel.getByRole("button", { name: "Reset layers" }).click();
  await expect(panel.locator(".layer-count")).toHaveText("1 of 1 on");
  await expect.poll(choices).toEqual({ ...live, labels: true });
});

test("Layers explains hidden restrictions and empty data without changing control names @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mount(page, { initialAreasCatalog: AREAS });
  await openLayers(panel);
  const zones = quick(panel, "zones");
  await zones.tap();
  await expect(zones).toHaveAccessibleName("Zones and floor hazards");
  await expect(zones).toHaveAccessibleDescription("Hidden on the map. Restrictions still apply.");
  await zones.tap();
  await expect(zones).toHaveAccessibleDescription("");
  for (const key of ["trail", "floor-types", "wifi"]) await quick(panel, key).tap();
  await expect(panel.locator(".layer-count")).toHaveText("5 of 5 on");
  await expect(quick(panel, "wifi")).toHaveAccessibleDescription(/No readings yet/);
  await expect(quick(panel, "floor-types")).toHaveAccessibleDescription(/Brown for carpet/);
  await expect(quick(panel, "wifi")).toBeInViewport({ ratio: 0.98 });
  await panel.getByRole("button", { name: "Reset layers" }).tap();
  await expect(panel.locator(".layer-count")).toHaveText("2 of 5 on");
  await expect(quick(panel, "wifi")).toHaveAccessibleDescription("");
  await expect(quick(panel, "floor-types")).toHaveAccessibleDescription("");
});

test("desktop launch frames the home whatever view was left and keeps both layer keys compact", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 841 });
  const wifiSignal = { ...SURVEY, cells: [
    { x: 0.152, y: 0.152, size: 0.3048, dbm: -48, samples: 3, updated_at: Math.floor(Date.now() / 1000) },
  ] };
  const first = await mount(page);
  const cameraKey = await first.evaluate((panel) => {
    const { owner, resources: { entry } } = panel.getWorkspaceSnapshot();
    return JSON.stringify([owner.userKey, entry.entryId, entry.selectedFloorOrdinal, entry.mapFloorOrdinal, entry.mapSessionKey]);
  });
  // Disconnect the camera-key probe before seeding a different saved view.
  // Its pending camera save must finish before the simulated next launch.
  await first.evaluate(panel => panel.remove());
  await page.evaluate(({ key, cameraKey }) => {
    localStorage.setItem(key, JSON.stringify({
      version: 4, cameraKey, view: "top",
      cameras: { top: { yaw: 0.4, pitch: 1.5, zoom: 1.5, targetX: 1, targetZ: -1 } },
      layers: { "synthetic-entry": { floorTypes: true, wifi: true, labels: true, zones: true } },
    }));
  }, { key: PREFERENCES, cameraKey });
  const panel = await mount(page, { wifiSignal });
  await expect.poll(() => shown(panel)).toMatchObject({ wifi: "ready", floorTypes: "ready" });
  await expect.poll(() => panel.locator(".map-canvas").evaluate((canvas) => {
    const d = canvas.rendererDiagnostics();
    return d.fitActive && d.cameraDistance === d.fitDistance;
  })).toBe(true);
  for (const selector of [".map-key", ".wifi-legend"]) {
    const legend = panel.locator(selector);
    await expect(legend).toHaveJSProperty("open", false);
    await legend.locator(":scope > summary").click();
    await expect(legend).toHaveJSProperty("open", true);
  }
});

test("packaged trail distinguishes a waiting path from a recorded one", async ({page}) => {
  const panel = await mount(page);
  await openLayers(panel);
  const trail = quick(panel,"trail");
  await trail.click();
  await expect(trail).toHaveAttribute("aria-pressed","true");
  await expect(panel.getByText("The trail appears as the robot moves.")).toBeVisible();
  await trail.click();
  await page.evaluate(() => { window.__testTrail = {trail:"live",map_session_key:"a".repeat(64),segments:[[[1,1],[2,2],[3,3]]]}; });
  await trail.click();
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().trail?.segments[0]?.length)).toBeGreaterThanOrEqual(3);
  await expect(panel.getByText("The trail appears as the robot moves.")).toHaveCount(0);
});

test("packaged Map history shows loading, unavailable, then confirmed settings",async ({page}) => {
  const panel = await mount(page);
  await panel.evaluate(el => {
    const original = el.hass.fetchWithAuth;
    el.hass = {...el.hass,fetchWithAuth:async(path,init) => {
      if (!path.endsWith("/manage")) return original(path,init);
      if (!window.releaseSettings) return new Promise(resolve => {window.releaseSettings=()=>resolve(new Response(null,{status:404}));});
      return Response.json({ generation:7,capture_paused:false,retention_days:30,capacity_blocked:false,records:[],
        usage:{record_count:0,automatic_count:0,kept_count:0,trash_count:0,compressed_bytes:0,active_compressed_bytes:0,
          trash_compressed_bytes:0,reserved_bytes:0,reserved_count:0} });
    }};
  });
  await panel.locator(".robot-name").click();
  await panel.getByRole("button",{name:/^Map history/}).click();
  await expect(panel.getByText("Loading map history…")).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!window.releaseSettings)).toBe(true);
  await page.evaluate(() => window.releaseSettings());
  await expect(panel.locator(".storage [role=alert]")).toBeVisible();
  await panel.getByRole("button",{name:"Refresh",exact:true}).click();
  await expect(panel.getByRole("switch",{name:"Save map history"})).toBeChecked();
  await expect(panel.getByRole("combobox",{name:"Keep history for"})).toHaveValue("30");
});

test("packaged enlarged Plans rows wrap the full name and summary beside Run",async ({page}) => {
  await page.setViewportSize({width:320,height:720});
  const makePlan = (id,name) => ({id,name,enabled:true,run_behavior:"ordered",rooms:[{room_id:"room-a",cleaning_mode:"vacuum",coverage_setting:"standard"}],
    room_order:["room-a"],return_to_base:true,finish_current_room:false,finish_current_room_threshold:50,
    next_run_preview:{preview_token:"e".repeat(64),blocker:null,mission_boundaries:[],entries:[
      {kind:"room",room_id:"room-a",name:"Kitchen",cleaning_mode:"vacuum",coverage_setting:"standard",cadence_reasons:[]}]}});
  const panel = await mount(page,{initialPlanCatalog:{rooms:[{room_id:"room-a",name:"Kitchen"}],
    plans:[makePlan("a","Daily clean"),makePlan("b","Daily clean · Upstairs 家庭")]}});
  await page.evaluate(() => {document.documentElement.style.fontSize="24px";});
  await panel.getByRole("navigation",{name:"Spaces"}).getByRole("button",{name:"Plans",exact:true}).click();
  await expect(panel.locator("[data-plan-run]")).toHaveCount(2);
  for (const row of await panel.locator(".saved-row").all()) {
    expect(await row.evaluate(el => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll(".ms-row__title bdi,.ms-row__detail,.ms-chip,.saved-row__run")].every(n => {
        // Firefox reports zero clientWidth on inline summaries. Measure each
        // rendered line as well as the control, including overflowing text.
        const range = document.createRange();
        range.selectNodeContents(n);
        return [...n.getClientRects(), ...range.getClientRects()].every(rect =>
          rect.left >= box.left - 1 && rect.right <= box.right + 1)
          && (n.clientWidth === 0 || n.scrollWidth <= n.clientWidth + 1);
      }) && box.right<=window.innerWidth;
    })).toBe(true);
  }
});
