import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openPhotos } from "./map_studio_v4_space_nav.mjs";

// Building a photo check on the main map: a tap adds a room or a viewpoint,
// stops are numbered in visiting order, and a stop's spot and camera are set
// by tapping where to stand and where to look.

const KEY = "a".repeat(64);
const [KITCHEN, OFFICE, BEDROOM] = ["a", "b", "c"].map((digit) => `room_${digit.repeat(16)}`);
const ROOMS = [
  { room_id: KITCHEN, name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { room_id: OFFICE, name: "Office", center: [80, 20], boundary: [[60, 0], [100, 0], [100, 40], [60, 40]] },
  { room_id: BEDROOM, name: "Bedroom", center: [80, 60], boundary: [[60, 40], [100, 40], [100, 80], [60, 80]] },
];
const GALLERY = {
  map: { map_session_key: KEY, mission_id: 7 },
  viewpoints: [{ viewpoint_id: "v1", name: "Back door", mission_id: 7, x: 1.55, y: 0.2, heading: 0.5, room_id: OFFICE }],
  routes: [],
  albums: [],
};

const mount = async (page, blocked = [BEDROOM]) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS, photoGallery: GALLERY });
  await page.evaluate(({ closed, rooms }) => {
    window.__photoControls = { revision: "preview", vacuum: "vacuum.synthetic", button: "button.snap",
      rooms, tasks: {},
      allowed: true, blocked: closed, seconds: 900, wait: 0, running: false };
    document.body.append(window.__panelFixture.createPanel());
  }, { closed: blocked, rooms: { [KITCHEN]: "Kitchen", [OFFICE]: "Office", [BEDROOM]: "Bedroom" } });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  const canvas = panel.locator("matic-map-canvas-v4");
  await canvas.evaluate((element) => element.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "set-view", view: "top" }, bubbles: true, composed: true })));
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await openPhotos(panel);
  await panel.getByRole("button", { name: "New photo check" }).click();
  await canvas.evaluate((element) => element.rendererController.setCamera({ ...element.rendererController.camera,
    targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const marks = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().photoMarks);
const tap = async (page, panel, x, y) => {
  const at = await panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
    const screen = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + screen.x, y: box.top + screen.y };
  }, { x, y });
  await page.mouse.click(at.x, at.y);
};
const names = (panel) => panel.locator("matic-photo-actions-v4 .stop bdi");
const near = (actual, expected) => expect(Math.abs(actual - expected)).toBeLessThan(0.02);

test("map taps add rooms and viewpoints in order, and private rooms refuse", async ({ page }) => {
  const panel = await mount(page);
  await expect(panel.getByText("Tap rooms on the map in the order to visit.")).toBeVisible();
  let shown = await marks(panel);
  expect(shown.route.stops).toEqual([]);
  // The room where photos are off is shaded.
  expect(shown.route.closed).toHaveLength(1);

  await tap(page, panel, 0.4, 0.6);
  await tap(page, panel, 1.5, 0.25);
  await tap(page, panel, 1.12, 0.5);
  await expect(names(panel)).toHaveText(["Kitchen", "Back door", "Office"]);
  shown = await marks(panel);
  expect(shown.tap).toBeNull();
  expect(shown.route.stops.map(({ x, y, heading }) => ({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), heading }))).toEqual([
    { x: 0.6, y: 0.75, heading: null }, { x: 1.55, y: 0.2, heading: 0.5 }, { x: 1.35, y: 0.45, heading: null },
  ]);

  await tap(page, panel, 1.4, 1);
  await expect(panel.getByText("Photos are off in Bedroom. Choose another room.")).toBeVisible();
  await expect(names(panel)).toHaveCount(3);
  // Leaving the check gives taps back to the map.
  await panel.getByRole("button", { name: "Back to Photos" }).click();
  // Nothing is drawn, but the map still takes a tap to start a check.
  expect((await marks(panel)).route).toEqual({ stops: [], closed: [] });
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a stop is placed and aimed by tapping, by the slider or by arrow keys", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await tap(page, panel, 0.4, 0.6);
  // Tapping a room already on the check opens its stop.
  await tap(page, panel, 0.4, 0.6);
  await expect(actions.locator(".adjust").getByText("1. Kitchen")).toBeVisible();
  // The next tap in the room is where the robot stands, and later ones where it looks.
  await tap(page, panel, 0.4, 0.6);
  let [stop] = (await marks(panel)).route.stops;
  near(stop.x, 0.4);
  near(stop.y, 0.6);
  expect(stop.active).toBe(true);
  await tap(page, panel, 0.4, 1.2);
  [stop] = (await marks(panel)).route.stops;
  near(stop.x, 0.4);
  near(stop.heading, Math.PI / 2);
  await actions.getByLabel("Camera direction").fill("180");
  near((await marks(panel)).route.stops[0].heading, Math.PI);

  const move = actions.getByRole("button", { name: "Move", exact: true });
  await move.click();
  await expect(actions.getByText("Tap where the robot should stand, or use the arrow keys.")).toBeVisible();
  await tap(page, panel, 1.3, 0.5);
  await expect(actions.getByText("Choose a spot inside this room on the map.")).toBeVisible();
  await tap(page, panel, 0.8, 0.8);
  await expect(move).toHaveAttribute("aria-pressed", "false");
  await move.press("ArrowRight");
  await move.press("ArrowUp");
  [stop] = (await marks(panel)).route.stops;
  near(stop.x, 0.85);
  near(stop.y, 0.85);
  // A wall stops the arrow keys.
  for (let step = 0; step < 12; step += 1) await move.press("ArrowRight");
  expect((await marks(panel)).route.stops[0].x).toBeLessThan(1.05);

  await actions.getByRole("button", { name: "Save as viewpoint" }).click();
  await actions.getByLabel("Viewpoint name").fill("Stove");
  await actions.getByRole("button", { name: "Save", exact: true }).click();
  await expect(actions.getByText("Viewpoint saved.")).toBeVisible();
  expect((await page.evaluate(() => window.__viewpointWrites))[0].body).toMatchObject({ name: "Stove", map_session_key: KEY });
  // The check in progress stays drawn when the list of viewpoints changes.
  expect((await marks(panel)).route.stops).toHaveLength(1);

  await actions.getByRole("button", { name: "Automatic" }).click();
  [stop] = (await marks(panel)).route.stops;
  near(stop.x, 0.6);
  near(stop.y, 0.75);
  expect(stop.heading).toBeNull();
  await actions.getByRole("button", { name: "Set position" }).click();
  await actions.getByRole("button", { name: "Done" }).click();
  await expect(actions.getByText("Camera set")).toBeVisible();
});

test("Add every room visits the nearest one next, from the last stop", async ({ page }) => {
  const panel = await mount(page, []);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", { name: "Add every room" }).click();
  // Office and Bedroom are both beside the kitchen; the nearer centre comes first, then its neighbour.
  await expect(names(panel)).toHaveCount(3);
  for (let left = 3; left; left--) await actions.getByRole("button", { name: "Remove stop 1" }).click();
  await tap(page, panel, 1.4, 1);
  await actions.getByRole("button", { name: "Add the other rooms" }).click();
  await expect(names(panel)).toHaveText(["Bedroom", "Office", "Kitchen"]);
  await expect(actions.getByRole("button", { name: /^Add (every|the other)/ })).toHaveCount(0);
});

test("a tap on a room starts a check there, and a no-photo room says why not", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", { name: "Back to Photos" }).click();
  await expect(actions.getByText("Or tap a room on the map to look there.")).toBeVisible();
  await tap(page, panel, 0.4, 1.2);
  await expect(names(panel)).toHaveText(["Kitchen"]);
  await actions.getByRole("button", { name: "Back to Photos" }).click();
  await tap(page, panel, 1.4, 1);
  await expect(actions.getByText("Photos are off in Bedroom. Choose another room.")).toBeVisible();
  // The closed check opened again with its stop.
  await expect(names(panel)).toHaveText(["Kitchen"]);
});

test("Escape closes robot settings opened from a photo page", async ({ page }) => {
  const panel = await mount(page);
  const workflow = () => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow);
  await panel.locator(".robot-name").click();
  await expect.poll(workflow).toBe("robot");
  await page.keyboard.press("Escape");
  await expect.poll(workflow).toBe("photos");
});
