import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openPhotos, spaceTab } from "./map_studio_v4_space_nav.mjs";

// Saved spots in Photos: a spot chosen on the map gets a name and joins the
// Saved list, where it can be started, turned, renamed and deleted. The
// server's refusals read as what to do next.

const KEY = "a".repeat(64);
const ROOMS = [
  { room_id: "room_aaaaaaaaaaaaaaaa", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { room_id: "room_bbbbbbbbbbbbbbbb", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const GALLERY = {
  map: { map_session_key: KEY, mission_id: 7 },
  viewpoints: [{ viewpoint_id: "v1", name: "Back door", mission_id: 7, x: 1, y: 0.5, heading: 0.5, room_id: "room_bbbbbbbbbbbbbbbb" }],
  routes: [],
  albums: [],
};

const mount = async (page, photoGallery = GALLERY) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS, photoGallery });
  await page.evaluate((rooms) => {
    window.__photoControls = { revision: "preview", vacuum: "vacuum.synthetic", button: "button.snap", rooms, tasks: {},
      allowed: true, blocked: [], seconds: 900, clear: null, wait: 0, running: false };
    document.body.append(window.__panelFixture.createPanel());
  }, Object.fromEntries(ROOMS.map(({ room_id: id, name }) => [id, name])));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  // Frame the whole floor from above, as the inspect tests do.
  const canvas = panel.locator("matic-map-canvas-v4");
  await canvas.evaluate((element) => element.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "set-view", view: "top" }, bubbles: true, composed: true })));
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await openPhotos(panel);
  await expect(panel.getByRole("heading", { level: 2, name: "Photos" })).toBeVisible();
  // Frame after the sheet opens, so the floor sits in the map that is left.
  await canvas.evaluate((element) => element.rendererController.setCamera({ ...element.rendererController.camera,
    targetX: 0, targetZ: 0, distance: 1.2 }));
  await expect(panel.getByRole("button", { name: "Choose a spot" })).toBeVisible();
  return panel;
};
const photos = (panel) => {
  const actions = panel.locator("matic-photo-actions-v4");
  return { actions, saved: actions.locator(".saved-route bdi"), alert: actions.getByRole("alert"), button: (name) => actions.getByRole("button", { name, exact: true }) };
};
const marks = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().photoMarks);
const writes = (page) => page.evaluate(() => window.__viewpointWrites ?? []);
// Where a map point (metres) sits on the page.
const onPage = (panel, x, y) => panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
  const at = canvas.rendererController.mapToScreen(point);
  const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
  return { x: box.left + at.x, y: box.top + at.y };
}, { x, y });
const tap = async (page, panel, x, y) => {
  const at = await onPage(panel, x, y);
  await page.mouse.click(at.x, at.y);
};
const near = (actual, expected) => expect(Math.abs(actual - expected)).toBeLessThan(0.02);

test("a spot is saved with its camera angle and joins the list and the map", async ({ page }) => {
  const panel = await mount(page);
  const { actions, saved, button } = photos(panel);
  await expect(saved).toHaveText(["Back door"]);
  await tap(page, panel, 0.5, 0.9);
  const spot = (await marks(panel)).route.stops[0];
  await button("Save").click();
  const name = actions.getByRole("textbox", { name: "Spot name" });
  await expect(name).toBeFocused();
  await name.fill("  Stove  ");
  await page.keyboard.press("Enter");
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(actions.getByRole("heading", { name: "Stove" })).toBeVisible();
  const [write] = await writes(page);
  expect(write.method).toBe("POST");
  expect(write.path).toBe("/api/matic_robot/photo_gallery/synthetic-entry/viewpoints");
  expect(write.body).toEqual({ name: "Stove", x: spot.x, y: spot.y, heading: spot.heading, map_session_key: KEY });
  await button("Back to Photos").click();
  await expect(saved).toHaveText(["Back door", "Stove"]);
  expect((await marks(panel)).viewpoints.map((view) => view.name)).toEqual(["Back door", "Stove"]);
  expect(await page.evaluate(() => window.__routeWrites ?? [])).toEqual([]);
});

test("a saved spot starts from the list, and turning or renaming it keeps its ID", async ({ page }) => {
  const panel = await mount(page);
  const { actions, saved, button } = photos(panel);
  await button("Edit Back door").click();
  await expect(actions.getByRole("heading", { name: "Back door" })).toBeVisible();
  // Nothing has changed, so there is nothing to save.
  await expect(button("Save")).toHaveCount(0);
  await button("Turn left").click();
  await button("Save").click();
  await expect(actions.getByRole("textbox", { name: "Spot name" })).toHaveValue("Back door");
  await actions.getByRole("textbox", { name: "Spot name" }).fill("Garden door");
  await button("Save").click();
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  const [write] = await writes(page);
  expect(`${write.method} ${write.path}`).toBe("PUT /api/matic_robot/photo_gallery/synthetic-entry/viewpoints/v1");
  expect(write.body.name).toBe("Garden door");
  near(write.body.heading, 0.5 + Math.PI / 12);
  await button("Back to Photos").click();
  await expect(saved).toHaveText(["Garden door"]);
  expect((await marks(panel)).viewpoints).toHaveLength(1);
});

test("a trip that stops at a renamed spot shows the new name and still starts", async ({ page }) => {
  const kitchen = "room_aaaaaaaaaaaaaaaa";
  const stop = (label, room_id, viewpoint_id) => ({ label, room_id, viewpoint_id, spot: viewpoint_id ? null : { x: 0.3, y: 0.4, heading: 0 }, look_around: 1 });
  const panel = await mount(page, { ...GALLERY, routes: [{ route_id: "t1", name: "Evening", mission_id: 7,
    stops: [stop("Kitchen", kitchen, null), stop("Back door", GALLERY.viewpoints[0].room_id, "v1")] }] });
  const { actions, button } = photos(panel);
  const trip = actions.locator(".saved-route", { hasText: "Evening" });
  await expect(trip).toContainText("Kitchen, Back door");
  await actions.locator(".saved-route bdi", { hasText: /^Back door$/ }).click();
  await button("Rename").click();
  await actions.getByRole("textbox", { name: "Spot name" }).fill("Patio");
  await button("Save").click();
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  await button("Back to Photos").click();
  await expect(trip).toContainText("Kitchen, Patio");
  await trip.getByRole("button", { name: /^Start/ }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  const [call] = await page.evaluate(() => window.__panelFixture.serviceCalls);
  expect(call.service).toBe("run_photo_tour");
  expect(call.data.route).toBe("t1");
});

test("a trip made from a saved spot asks for its own name", async ({ page }) => {
  const panel = await mount(page);
  const { actions, button } = photos(panel);
  await button("Edit Back door").click();
  await button("Add another spot").click();
  await tap(page, panel, 0.3, 0.4);
  await button("Save").click();
  await expect(actions.getByRole("textbox", { name: "Trip name" })).toHaveValue("");
});

test("Save never replaces a saved spot with a different one", async ({ page }) => {
  const patio = { ...GALLERY.viewpoints[0], viewpoint_id: "v2", name: "Patio", x: 1.5, y: 1.2 };
  const panel = await mount(page, { ...GALLERY, viewpoints: [...GALLERY.viewpoints, patio] });
  const { actions, button } = photos(panel);
  await button("Edit Back door").click();
  // Tapping another saved spot opens that one.
  await tap(page, panel, 1.5, 1.2);
  await expect(actions.getByRole("heading", { name: "Patio" })).toBeVisible();
  await button("Turn left").click();
  await button("Save").click();
  await button("Save").click();
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  // What is left after the opened spot is removed is a new one.
  await button("Add another spot").click();
  await tap(page, panel, 0.3, 0.4);
  await actions.getByRole("button", { name: "Remove spot 1" }).click();
  await expect(actions.getByRole("heading", { name: "New photo" })).toBeVisible();
  await button("Save").click();
  await actions.getByRole("textbox", { name: "Spot name" }).fill("Sink");
  await button("Save").click();
  await expect.poll(async () => (await writes(page)).map(({ method, path }) => `${method} ${path.split("/").at(-1)}`)).toEqual(["PUT v2", "POST viewpoints"]);
});

test("a saved spot tapped for a new photo has nothing to save until it is turned", async ({ page }) => {
  const panel = await mount(page);
  const { actions, button } = photos(panel);
  await button("Choose a spot").click();
  await tap(page, panel, 1, 0.5);
  await expect(actions.locator(".spots li bdi")).toHaveText(["Back door"]);
  await expect(button("Save")).toHaveCount(0);
  await button("Turn left").click();
  await expect(button("Save")).toBeVisible();
});

test("Start on a saved spot sends that spot", async ({ page }) => {
  const panel = await mount(page);
  await photos(panel).button("Start Back door").click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  const [call] = await page.evaluate(() => window.__panelFixture.serviceCalls);
  expect(call).toMatchObject({ service: "run_photo_tour", data: { stops: [{ viewpoint: "v1" }] } });
});

test("a refused save says why and keeps the spot and its name", async ({ page }) => {
  const panel = await mount(page);
  const { actions, alert, button } = photos(panel);
  await tap(page, panel, 0.5, 0.5);
  await button("Save").click();
  await actions.getByRole("textbox", { name: "Spot name" }).fill("Desk");
  for (const [reply, message] of [
    [{ status: 400, body: { error: "viewpoint_in_no_go_zone" } }, "That spot is in or next to a no-go zone or stairs. Move it at least 25 cm away."],
    [{ status: 400, body: { error: "viewpoint_name_taken" } }, "Another spot already has this name. Choose another name."],
    [{ status: 409, body: { error: "map_changed" } }, "The robot's map changed. Go back, then choose the spot again."],
    [{ status: 500 }, "Couldn't save. Check the connection and try again."],
  ]) {
    await page.evaluate((value) => { window.__viewpointReply = value; }, reply);
    await button("Save").click();
    await expect(alert).toHaveText(message);
    await expect(actions.getByRole("textbox", { name: "Spot name" })).toHaveValue("Desk");
  }
  near((await marks(panel)).route.stops[0].x, 0.5);
  await page.evaluate(() => { window.__viewpointReply = undefined; });
  await button("Save").click();
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("a save that finishes after leaving Photos changes nothing on screen", async ({ page }) => {
  const panel = await mount(page);
  const { actions, button } = photos(panel);
  await page.evaluate(() => { window.__viewpointHold = new Promise((resolve) => { window.__release = resolve; }); });
  await tap(page, panel, 0.5, 0.9);
  await button("Save").click();
  await actions.getByRole("textbox", { name: "Spot name" }).fill("Stove");
  await button("Save").click();
  await expect.poll(async () => (await writes(page)).length).toBe(1);
  await spaceTab(panel, "Home").click();
  await openPhotos(panel);
  await page.evaluate(() => window.__release());
  await expect(button("Choose a spot")).toBeVisible();
  await expect(actions.getByRole("alert")).toHaveCount(0);
});

test("Delete asks once more, then removes the spot from the list and the map", async ({ page }) => {
  const panel = await mount(page);
  const { actions, saved, alert, button } = photos(panel);
  await button("Edit Back door").click();
  await button("Delete").click();
  await expect(actions.getByText("Delete Back door? Trips and automations that use this spot stop working.")).toBeVisible();
  await expect(button("Keep")).toBeFocused();
  await button("Keep").click();
  expect(await writes(page)).toEqual([]);
  await page.evaluate(() => { window.__viewpointReply = { status: 500 }; });
  await button("Delete").click();
  await button("Delete").click();
  await expect(alert).toHaveText("Couldn't delete it. Check the connection and try again.");
  await page.evaluate(() => { window.__viewpointReply = undefined; });
  await button("Delete").click();
  await expect(actions.getByText("Back door was deleted.")).toBeVisible();
  await expect(saved).toHaveCount(0);
  expect((await writes(page)).map(({ method, path }) => `${method} ${path}`).at(-1))
    .toBe("DELETE /api/matic_robot/photo_gallery/synthetic-entry/viewpoints/v1");
  expect((await marks(panel)).viewpoints).toEqual([]);
});

test("a spot already deleted elsewhere says so and can be saved again", async ({ page }) => {
  const panel = await mount(page);
  const { actions, alert, button } = photos(panel);
  await button("Edit Back door").click();
  await button("Turn left").click();
  await page.evaluate(() => { window.__viewpointReply = { status: 404 }; });
  await button("Save").click();
  await button("Save").click();
  await expect(alert).toHaveText("This was deleted in Home Assistant. Save it again to keep it.");
  await page.evaluate(() => { window.__viewpointReply = undefined; });
  await button("Save").click();
  await expect(actions.getByText("Saved.", { exact: true })).toBeVisible();
  expect((await writes(page)).map(({ method }) => method)).toEqual(["PUT", "POST"]);
});

test("without the robot's current map a spot can't be chosen", async ({ page }) => {
  const panel = await mount(page, { ...GALLERY, map: null });
  const { actions, button } = photos(panel);
  await expect(button("Edit Back door")).toBeDisabled();
  await button("Choose a spot").click();
  await expect(actions.getByText("The robot's map is unavailable. Try again shortly.")).toBeVisible();
  await expect(actions.getByLabel("Or choose a room")).toBeDisabled();
  await expect(button("Take photo")).toBeDisabled();
});
