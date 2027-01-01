import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { START } from "./map_studio_v4_photo_fixture.mjs";
import { openPhotos } from "./map_studio_v4_space_nav.mjs";

// Choosing where a photo is taken on the main map: a tap is the exact spot,
// dragging the arrow or its arrow keys turn the camera, and more spots make a
// photo trip.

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

const mount = async (page, blocked = [BEDROOM], photoGallery = GALLERY) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS, photoGallery });
  await page.evaluate(({ closed, rooms }) => {
    window.__photoControls = { revision: "preview", vacuum: "vacuum.synthetic", button: "button.snap",
      rooms, tasks: {},
      allowed: true, blocked: closed, seconds: 900, clear: null, wait: 0, running: false };
    document.body.append(window.__panelFixture.createPanel());
  }, { closed: blocked, rooms: { [KITCHEN]: "Kitchen", [OFFICE]: "Office", [BEDROOM]: "Bedroom" } });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  const canvas = panel.locator("matic-map-canvas-v4");
  await canvas.evaluate((element) => element.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "set-view", view: "top" }, bubbles: true, composed: true })));
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await openPhotos(panel);
  await canvas.evaluate((element) => element.rendererController.setCamera({ ...element.rendererController.camera,
    targetX: 0, targetZ: 0, distance: 1.2 }));
  // Photos takes map taps once it has read the robot's rooms.
  await expect.poll(async () => (await marks(panel))?.route ?? null).not.toBeNull();
  return panel;
};
const marks = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().photoMarks);
const onPage = (panel, x, y) => panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
    const screen = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + screen.x, y: box.top + screen.y };
  }, { x, y });
const tap = async (page, panel, x, y) => {
  const at = await onPage(panel, x, y);
  await page.mouse.click(at.x, at.y);
};
const drag = async (page, panel, from, to) => {
  const [start, end] = [await onPage(panel, ...from), await onPage(panel, ...to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.mouse.up();
};
const names = (panel) => panel.locator("matic-photo-actions-v4 .spots li bdi");
const stops = async (panel) => (await marks(panel)).route.stops;
const active = async (panel) => (await stops(panel)).find((stop) => stop.active);
const near = (actual, expected) => expect(Math.abs(actual - expected)).toBeLessThan(0.02);

test("a tap on the map is all it takes to send the robot to a spot", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await expect(actions.getByText("Tap the map to send the robot, or take a photo from where it is now.")).toBeVisible();
  await tap(page, panel, 0.3, 0.4);
  await expect(actions.getByRole("heading", { name: "New photo" })).toBeVisible();
  await expect(actions.getByText("Drag the arrow to point the camera. Tap the map to move the spot.")).toBeVisible();
  await expect(names(panel)).toHaveText(["Kitchen"]);
  const spot = await active(panel);
  near(spot.x, 0.3);
  near(spot.y, 0.4);
  // The camera starts out looking across the room.
  near(spot.heading, Math.atan2(1.35 - spot.y, 1.05 - spot.x));
  // Another tap moves the spot and keeps the camera as it was turned.
  await tap(page, panel, 0.5, 0.9);
  const moved = await active(panel);
  near(moved.x, 0.5);
  near(moved.y, 0.9);
  expect(moved.heading).toBeCloseTo(spot.heading, 6);
  await expect(names(panel)).toHaveCount(1);
  await actions.getByRole("button", { name: START }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  const [call] = await page.evaluate(() => window.__panelFixture.serviceCalls);
  expect(call.service).toBe("run_photo_tour");
  expect(call.data.stops).toHaveLength(1);
  expect(call.data.stops[0]).toMatchObject({ room: KITCHEN, pose: { x: moved.x, y: moved.y, heading: moved.heading, map_session_key: KEY } });
});

test("the arrow turns the camera and the pin moves the spot, by dragging or by arrow keys", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await tap(page, panel, 0.5, 0.8);
  const aim = panel.getByRole("slider", { name: "Camera angle" });
  const pin = panel.getByRole("button", { name: "Move spot", exact: true });
  const handle = await aim.boundingBox();
  const up = await onPage(panel, 0.5, 1.4);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(up.x, up.y, { steps: 6 });
  await page.mouse.up();
  near((await active(panel)).heading, Math.PI / 2);
  await expect(aim).toHaveAttribute("aria-valuenow", "270");
  await expect(aim).toHaveAttribute("aria-valuetext", "270°");
  near((await active(panel)).x, 0.5);
  await aim.press("ArrowLeft");
  near((await active(panel)).heading, Math.PI / 2 + Math.PI / 36);
  await aim.press("ArrowRight");
  await expect(aim).toHaveAttribute("aria-valuenow", "270");
  await actions.getByRole("button", { name: "Turn left" }).click();
  near((await active(panel)).heading, Math.PI / 2 + Math.PI / 12);
  await actions.getByRole("button", { name: "Turn right" }).click();
  near((await active(panel)).heading, Math.PI / 2);

  await drag(page, panel, [0.5, 0.8], [0.7, 0.6]);
  near((await active(panel)).x, 0.7);
  near((await active(panel)).y, 0.6);
  near((await active(panel)).heading, Math.PI / 2);
  // Each arrow key moves the pin its own way on screen, 5 cm at a time.
  for (const [key, axis, sign] of [["ArrowUp", "y", -1], ["ArrowDown", "y", 1], ["ArrowRight", "x", 1], ["ArrowLeft", "x", -1]]) {
    const [before, box] = [await active(panel), await pin.boundingBox()];
    await pin.press(key);
    const after = await active(panel);
    near(Math.hypot(after.x - before.x, after.y - before.y), 0.05);
    expect(Math.sign((await pin.boundingBox())[axis] - box[axis])).toBe(sign);
  }
  await expect(names(panel)).toHaveText(["Kitchen"]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("the handles still work while the spot is being named, and a tap elsewhere doesn't", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const { heading, x } = await active(panel);
  await panel.locator("matic-photo-actions-v4 .save-route").click();
  await tap(page, panel, 0.3, 0.4);
  near((await active(panel)).x, x);
  await panel.getByRole("slider", { name: "Camera angle" }).press("ArrowRight");
  near((await active(panel)).heading, heading - Math.PI / 36);
  await panel.getByRole("button", { name: "Move spot", exact: true }).press("ArrowRight");
  expect((await active(panel)).x).not.toBeCloseTo(x, 3);
  await expect(panel.locator("matic-photo-actions-v4 .name-tour")).toBeVisible();
});

test("the handles stay on the pin when the map moves while following the robot", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const canvas = panel.locator("matic-map-canvas-v4");
  await canvas.evaluate((element) => { element.state = { ...element.state, followMode: "follow" }; });
  const pin = panel.getByRole("button", { name: "Move spot", exact: true });
  const before = await pin.boundingBox();
  await canvas.evaluate((element) => {
    const { rendererController: renderer } = element;
    renderer.setCamera({ ...renderer.camera, targetX: renderer.camera.targetX + 0.1, distance: 0.9 });
  });
  await expect.poll(async () => {
    const [box, at] = [await pin.boundingBox(), await onPage(panel, 0.5, 0.8)];
    return Math.hypot(box.x + box.width / 2 - at.x, box.y + box.height / 2 - at.y);
  }).toBeLessThan(2);
  expect(Math.abs((await pin.boundingBox()).x - before.x)).toBeGreaterThan(5);
});

test("zoomed in, the arrow stays close to its pin", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  await panel.locator("matic-map-canvas-v4").evaluate((element) => {
    const { rendererController: renderer } = element;
    renderer.setCamera({ ...renderer.camera, distance: 0.4 });
  });
  const middle = async (handle) => { const box = await handle.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  await expect.poll(async () => {
    const [arrow, pin] = [await middle(panel.getByRole("slider", { name: "Camera angle" })), await middle(panel.getByRole("button", { name: "Move spot", exact: true }))];
    return Math.round(Math.hypot(arrow[0] - pin[0], arrow[1] - pin[1]));
  }).toBe(128);
});

test("taking hold of a handle off its middle moves nothing", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const before = await active(panel);
  for (const handle of [panel.getByRole("button", { name: "Move spot", exact: true }), panel.getByRole("slider", { name: "Camera angle" })]) {
    const box = await handle.boundingBox();
    const [x, y] = [box.x + box.width / 2 + 10, box.y + box.height / 2 + 10];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 1, y);
    await page.mouse.up();
    const after = await active(panel);
    near(after.x, before.x);
    near(after.y, before.y);
    near(after.heading, before.heading);
  }
});

test("focus on a handle past the edge of the map doesn't scroll the map", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const canvas = panel.locator("matic-map-canvas-v4");
  // Zoomed in on the corner of the floor that leaves the pin past the right or bottom edge.
  expect(await canvas.evaluate((element) => {
    const { rendererController: renderer } = element;
    const { width, height } = element.renderRoot.querySelector(".scene-window").getBoundingClientRect();
    return [[-1, -1], [-1, 1], [1, -1], [1, 1]].some(([x, z]) => {
      renderer.setCamera({ ...renderer.camera, targetX: x * 0.4, targetZ: z * 0.4, distance: 0.15 });
      const at = renderer.mapToScreen({ x: 0.5, y: 0.8 });
      return (at.x > width + 40 && at.y > -height) || (at.y > height + 40 && at.x > 0);
    });
  })).toBe(true);
  const pin = panel.getByRole("button", { name: "Move spot", exact: true });
  await pin.focus();
  expect(await canvas.locator(".scene-window").evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
});

test("a full turn keeps the angle in the range Home Assistant takes", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const left = panel.locator("matic-photo-actions-v4").getByRole("button", { name: "Turn left" });
  const start = (await active(panel)).heading;
  for (let turn = 0; turn < 24; turn += 1) {
    await left.click();
    expect(Math.abs((await active(panel)).heading)).toBeLessThanOrEqual(Math.PI);
  }
  near((await active(panel)).heading, start);
});

test("more spots make a trip, a saved spot is used as it is, and a tapped spot is selected", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  const add = actions.getByRole("button", { name: "Add another spot" });
  await tap(page, panel, 0.4, 0.6);
  await add.click();
  await expect(actions.getByText("Tap the map where the robot should go next.")).toBeVisible();
  await tap(page, panel, 1.55, 0.2);
  await add.click();
  await tap(page, panel, 1.3, 0.65);
  await expect(names(panel)).toHaveText(["Kitchen", "Back door", "Office"]);
  await expect(actions.getByRole("heading", { name: "Photo trip", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Take 3 photos" })).toBeEnabled();
  await tap(page, panel, 0.4, 0.6);
  await expect(actions.getByRole("button", { name: "1. Kitchen" })).toHaveAttribute("aria-pressed", "true");
  await expect(names(panel)).toHaveCount(3);
  // Dragging the pin past another spot moves this one; it doesn't become the other.
  await drag(page, panel, [0.4, 0.6], [1.55, 0.2]);
  await expect(names(panel)).toHaveText(["Office", "Back door", "Office"]);
  expect((await stops(panel))[0].active).toBe(true);
  // Turning a saved spot turns it for this trip only.
  await actions.getByRole("button", { name: "2. Back door" }).click();
  await actions.getByRole("button", { name: "Turn left" }).click();
  await expect(names(panel)).toHaveText(["Office", "Office", "Office"]);
  near((await active(panel)).heading, 0.5 + Math.PI / 12);
  expect((await marks(panel)).viewpoints[0].heading).toBe(0.5);
});

test("each spot shows its own number of photos", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await tap(page, panel, 0.3, 0.4);
  await actions.getByText("More options").click();
  const photos = actions.getByLabel("Photos at this spot");
  await photos.selectOption("4");
  await actions.getByRole("button", { name: "Add another spot" }).click();
  await tap(page, panel, 0.8, 0.2);
  await expect(photos).toHaveValue("1");
  await names(panel).first().click();
  await expect(photos).toHaveValue("4");
  await names(panel).last().click();
  await expect(photos).toHaveValue("1");
});

test("with a keyboard, focus follows a spot as it is added, chosen and removed", async ({ page, browserName }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await tap(page, panel, 0.3, 0.4);
  const add = actions.getByRole("button", { name: "Add another spot" });
  await add.focus();
  await page.keyboard.press("Enter");
  const pick = actions.getByLabel("Or choose a room");
  await expect(pick).toBeFocused();
  await pick.selectOption({ label: "Office" });
  await expect(actions.locator(".spots .active .choose")).toBeFocused();
  await expect(names(panel)).toHaveText(["Kitchen", "Office"]);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(actions.getByRole("button", { name: "Remove spot 2", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(names(panel)).toHaveText(["Kitchen"]);
  await expect(actions.locator(".spots .active .choose")).toBeFocused();
});

test("the handles are gone while the trip runs", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.8);
  const aim = panel.getByRole("slider", { name: "Camera angle" });
  await expect(aim).toBeVisible();
  await page.evaluate(() => { window.__photoControls.running = true; });
  await panel.locator("matic-photo-actions-v4").getByRole("button", { name: START }).click();
  await expect(aim).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Move spot", exact: true })).toHaveCount(0);
});

test("a no-photo room is shaded and refuses a tap, and leaving gives the map back", async ({ page }) => {
  const panel = await mount(page);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", { name: "Choose a spot" }).click();
  await expect(actions.getByText("Tap the map where the robot should go.")).toBeVisible();
  expect((await marks(panel)).route).toMatchObject({ stops: [], closed: [{ length: 4 }] });
  await tap(page, panel, 1.4, 1.2);
  await expect(actions.getByText("Photos are off in Bedroom. Choose another room.")).toBeVisible();
  await expect(names(panel)).toHaveCount(0);
  await tap(page, panel, 0.4, 0.6);
  await tap(page, panel, 1.4, 1.2);
  near((await active(panel)).x, 0.4);
  await actions.getByRole("button", { name: "Back to Photos" }).click();
  // Nothing is drawn, but the map still takes a tap for a new spot.
  expect((await marks(panel)).route).toEqual({ stops: [], closed: [] });
  await expect(panel.getByRole("slider", { name: "Camera angle" })).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a room saved without a spot asks for one", async ({ page }) => {
  const panel = await mount(page, [BEDROOM], { ...GALLERY, routes: [{ route_id: "r", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: KITCHEN, viewpoint_id: null, spot: null, look_around: 1 }] }] });
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", { name: "Edit Evening" }).click();
  await expect(actions.getByText("Tap the map to choose the exact spot in this room.")).toBeVisible();
  await expect(actions.getByRole("button", { name: "Turn left" })).toHaveCount(0);
  await expect(panel.getByRole("slider", { name: "Camera angle" })).toHaveCount(0);
  await tap(page, panel, 0.4, 0.6);
  near((await active(panel)).x, 0.4);
  await expect(panel.getByRole("slider", { name: "Camera angle" })).toBeVisible();
});

test("on a phone a tap places the spot and both handles are big enough to touch @mobile", async ({ page }) => {
  const panel = await mount(page);
  const at = await onPage(panel, 0.5, 0.9);
  await page.touchscreen.tap(at.x, at.y);
  await expect(names(panel)).toHaveText(["Kitchen"]);
  for (const handle of [panel.getByRole("slider", { name: "Camera angle" }), panel.getByRole("button", { name: "Move spot", exact: true })]) {
    await expect(handle).toBeInViewport();
    const box = await handle.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await expect(panel.locator("matic-photo-actions-v4").getByRole("button", { name: START })).toBeInViewport();
});

test("Escape closes robot settings opened from a photo page", async ({ page }) => {
  const panel = await mount(page);
  const workflow = () => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow);
  await panel.locator(".robot-name").click();
  await expect.poll(workflow).toBe("robot");
  await page.keyboard.press("Escape");
  await expect.poll(workflow).toBe("photos");
});
