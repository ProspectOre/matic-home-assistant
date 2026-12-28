import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { selectMapViewToTap } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// Cords, cloth and pet waste the robot marked are emojis on the live map. A
// mouse over one or a tap says what and where, and a plan lists those in its way.

const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { id: "room-b", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const step = (id, name) => ({ kind: "room", room_id: id, name, cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] });
const plan = (id, name, entries, blocker = null) => ({
  id, name, enabled: true, run_behavior: "intelligent", return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
  rooms: ROOMS.map((room) => ({ room_id: room.id, cleaning_mode: "vacuum", coverage_setting: "standard" })), room_order: ["room-a", "room-b"],
  entries: [...ROOMS.map((room) => ({ kind: "room", room_id: room.id })),
    { kind: "area", area_id: "rug", name: "Rug", cleaning_mode: "vacuum", coverage_setting: "standard", smart_stop: false }],
  next_run_preview: { preview_token: blocker ? null : "e".repeat(64), blocker, mission_boundaries: [], entries },
});
const PLANS = {
  rooms: ROOMS.map(({ id, name }) => ({ room_id: id, name })), selected_plan: null,
  plans: [
    plan("all", "Whole floor", [step("room-a", "Kitchen"), step("room-b", "Office"),
      { kind: "area", area_id: "rug", name: "Rug", cleaning_mode: "vacuum", coverage_setting: "standard" }]),
    plan("office", "Office only", [step("room-b", "Office")]),
  ],
};
const hazard = (id, kind, x, y, room) => ({ id, kind, x, y, room_id: room?.id ?? null, room: room?.name ?? null, found_at: "2026-12-26T20:00:00+00:00" });
const CORD = hazard("cord-1", "cord", 0.4, 0.4, ROOMS[0]);
const AREAS = {
  scene_url: "/api/matic_robot/slam_scene/synthetic", floor_token: "f".repeat(64), selected_area: null, zones: [],
  rooms: ROOMS.map(({ id, name, boundary }) => ({ room_id: id, name, boundary: boundary.map(([x, y]) => [0.15 + x * 0.015, 0.15 + y * 0.015]) })),
  areas: [{ id: "rug", name: "Rug", circles: [{ x: 3, y: 3, radius: 0.3 }], outline: null, cleaning_mode: "vacuum", coverage_setting: "standard", status: "current", can_rebind: false }],
  hazards: [
    CORD, hazard("cord-2", "cord", 0.7, 0.9, ROOMS[0]), hazard("cloth-1", "cloth", 1.3, 0.5, ROOMS[1]),
    hazard("waste-1", "pet_waste", 1.3, 1, ROOMS[1]), hazard("cord-3", "cord", 3.1, 3, null), hazard("cord-4", "cord", 6, 6, null),
    { ...CORD, id: "later", kind: "a kind from a later version" },
  ],
};

const mount = async (page, options = {}) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS, initialPlanCatalog: PLANS,
    initialAreasCatalog: AREAS, posePosition: [1.1, 0.25],
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } }, ...options });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.value?.hazards.length)).toBe(6);
  return panel;
};
const openMap = async (page, ...rest) => {
  const panel = await mount(page, ...rest);
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  await selectMapViewToTap(panel, "2D photo");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  // The fixture's photo is a few cells wide, so its own fit is far closer than the rooms.
  await panel.locator("matic-map-canvas-v4").evaluate((element) => element.rendererController.setCamera({
    ...element.rendererController.camera, targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const spot = (panel, { x, y }) => panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
  const at = canvas.rendererController.mapToScreen(point);
  const overlay = canvas.renderRoot.querySelector(".scene-canvas");
  const box = overlay.getBoundingClientRect();
  return { x: box.left + at.x, y: box.top + at.y };
}, { x, y });
const tap = async (page, panel, at) => {
  const { x, y } = await spot(panel, at);
  await page.mouse.click(x, y);
};
const card = (panel) => panel.locator(".inspect");
const tip = (panel) => panel.locator(".hazard-tip");
const setCamera = (panel, change) => panel.locator("matic-map-canvas-v4").evaluate((element, camera) =>
  element.rendererController.setCamera({ ...element.rendererController.camera, ...camera }), change);

test("a tap on an item names it, its room and when it was seen, with nothing to press", async ({ page }) => {
  const panel = await openMap(page);
  await tap(page, panel, CORD);
  await expect(card(panel).getByRole("heading", { name: "Cord", exact: true })).toBeVisible();
  await expect(card(panel)).toContainText("🔌");
  await expect(card(panel)).toContainText("Kitchen");
  await expect(card(panel)).toContainText("First seen");
  await expect(card(panel).getByRole("button")).toHaveCount(1);
  await expect(card(panel).getByRole("button", { name: "Close details" })).toBeVisible();
  // The card says it all, so the pointer still on the item adds no tip.
  const { x, y } = await spot(panel, CORD);
  await page.mouse.move(x + 2, y);
  await expect(tip(panel)).toBeHidden();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("an open card follows the robot's next read, and closes once the floor is clear", async ({ page }) => {
  const panel = await openMap(page);
  await tap(page, panel, CORD);
  await expect(card(panel).getByRole("heading", { name: "Cord", exact: true })).toBeVisible();
  const read = (hazards) => page.evaluate((catalog) => {
    window.__panelFixture.setAreasCatalog(catalog);
    window.__panelFixture.announce("areas");
  }, { ...AREAS, hazards });
  await read([{ ...CORD, kind: "cloth", room: "Office", room_id: "room-b" }]);
  await expect(card(panel).getByRole("heading", { name: "Cloth", exact: true })).toBeVisible();
  await expect(card(panel)).toContainText("Office");
  await read([]);
  await expect(card(panel)).toHaveCount(0);
});

test("a mouse over an item shows its details beside it, and leaving hides them", async ({ page }) => {
  const outside = hazard("cord-5", "cord", 0.4, 0.4, null);
  const panel = await openMap(page, { initialAreasCatalog: { ...AREAS, hazards: [outside, ...AREAS.hazards.slice(1)] } });
  const waste = await spot(panel, AREAS.hazards[3]);
  await page.mouse.move(waste.x, waste.y);
  await expect(tip(panel)).toBeVisible();
  await expect(tip(panel)).toContainText("💩 Pet waste");
  await expect(tip(panel)).toContainText("Office");
  await expect(tip(panel)).toContainText("First seen");
  await expect(card(panel)).toHaveCount(0);
  const box = await tip(panel).boundingBox();
  expect(Math.min(Math.abs(box.y + box.height - waste.y), Math.abs(box.y - waste.y))).toBeLessThan(30);

  // The next item, which is in no room.
  const cord = await spot(panel, outside);
  await page.mouse.move(cord.x, cord.y);
  await expect(tip(panel)).toContainText("🔌 Cord");
  await expect(tip(panel)).not.toContainText("Office");
  await page.keyboard.press("Escape");
  await page.mouse.move(cord.x + 70, cord.y + 70);
  await expect(tip(panel)).toBeHidden();

  // A map that moves under a still mouse takes the tip with it, then away.
  await page.mouse.move(cord.x, cord.y);
  await expect(tip(panel)).toBeVisible();
  await setCamera(panel, { targetX: 1 });
  await expect(tip(panel)).toBeHidden();
});

test("while Wi-Fi shows, a click reads the signal and a mouse over an item shows no tip", async ({ page }) => {
  const cells = [{ x: 0.152, y: 0.152, size: 0.3048, dbm: -48, samples: 1, updated_at: Math.floor(Date.now() / 1000) }];
  const panel = await openMap(page, { wifiSignal: { enabled: true, cell_size: 0.3048, cells } });
  const waste = await spot(panel, AREAS.hazards[3]);
  await page.mouse.move(waste.x, waste.y);
  await expect(tip(panel)).toBeVisible();
  await page.mouse.move(waste.x + 70, waste.y + 70);
  await expect(tip(panel)).toBeHidden();
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await panel.locator("[data-layer-control=wifi]").click();
  await page.keyboard.press("Escape");
  await expect(panel.locator(".map-control-panel")).toBeHidden();
  await expect(panel.locator(".wifi-legend")).toBeVisible();
  await page.mouse.move(waste.x, waste.y);
  await expect(tip(panel)).toBeHidden();
  await page.mouse.click(waste.x, waste.y);
  await expect(card(panel)).toHaveCount(0);
});

test("the map key names each kind, and hiding zones hides the items", async ({ page }) => {
  const panel = await openMap(page);
  const key = panel.locator(".map-key");
  if (!await key.evaluate((element) => element.open)) await key.locator("summary").click();
  for (const name of ["Pet waste", "Cord", "Cloth"]) await expect(key.getByText(name, { exact: true })).toBeVisible();
  const disc = async () => {
    const { x, y } = await spot(panel, CORD);
    return page.evaluate(async ({ image, x: left, y: top }) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const scale = bitmap.width / innerWidth;
      const [red, green, blue] = context.getImageData(Math.round((left - 11.5) * scale), Math.round(top * scale), 1, 1).data;
      return red > 245 && green > 245 && blue > 245;
    }, { image: (await page.screenshot()).toString("base64"), x, y });
  };
  await expect.poll(disc).toBe(true);
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await panel.getByRole("switch", { name: "Zones and floor hazards" }).or(panel.getByRole("button", { name: "Zones and floor hazards" })).click();
  await expect.poll(disc).toBe(false);
  await expect(key.getByText("Cord", { exact: true })).toHaveCount(0);
});

test("a plan lists what to pick up where its next run cleans @mobile", async ({ page }) => {
  const panel = await mount(page);
  await spaceTab(panel, "Plans").click();
  const lines = panel.getByRole("list", { name: "Pick up first" }).getByRole("listitem");
  await panel.getByRole("button", { name: /^Whole floor/ }).first().click();
  await expect(lines).toHaveText(["💩 Pet waste in Office", "🔌 2 cords in Kitchen", "🔌 1 cord in Rug", "👕 1 piece of cloth in Office"]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // A room's own settings page has no list; the next run has the same one.
  await panel.getByRole("button", { name: "Settings for Kitchen" }).click();
  await expect(lines).toHaveCount(0);
  await page.goBack();
  await panel.getByRole("button", { name: "Next run" }).click();
  await expect(lines).toHaveCount(4);
  await spaceTab(panel, "Plans").click();
  await panel.getByRole("button", { name: /^Office only/ }).first().click();
  await expect(lines).toHaveText(["💩 Pet waste in Office", "👕 1 piece of cloth in Office"]);
});

test("a plan with a clear floor has no list", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { sceneRooms: ROOMS, initialPlanCatalog: PLANS, initialAreasCatalog: { ...AREAS, hazards: undefined } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await spaceTab(panel, "Plans").click();
  await panel.getByRole("button", { name: /^Whole floor/ }).first().click();
  await expect(panel.getByRole("button", { name: "Next run" })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.value?.hazards)).toEqual([]);
  await expect(panel.getByRole("list", { name: "Pick up first" })).toHaveCount(0);
});
