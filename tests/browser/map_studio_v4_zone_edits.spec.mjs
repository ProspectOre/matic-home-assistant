import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A tap on a room can put a no-go or pass-through zone there, and a tap on one
// of those zones can remove it after a question. The robot is only ever sent
// what the card shows, once.

// The fixture's scene: 1.5 cm cells from (0.15 m, 0.15 m).
const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { id: "room-b", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const PLANS = { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" }, rooms: ROOMS.map(({ id, name }) => ({ room_id: id, name })), plans: [], selected_plan: null };
const zone = (kind, left, region) => ({ kind, region, holes: [], room_ids: ["room-b"], area_ids: [],
  outline: [[left, 0.3], [left + 0.2, 0.3], [left + 0.2, 0.6], [left, 0.6]] });
const AREAS = {
  scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null,
  zones: [zone("no_go", 1.1, "7-0-1-abc"), zone("stairs", 1.4, null)],
};

const robot = (state) => ({ "vacuum.synthetic": { state, attributes: { matic_entry_id: "synthetic-entry" } } });

/** Opens the map with the zone endpoints answered by `answers`, in order; the last one repeats. */
const mount = async (page, answers = [{ status: 204 }], options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS,
    initialPlanCatalog: PLANS, initialAreasCatalog: AREAS, posePosition: [1.35, 1.1], initialRobotStates: robot("docked"), ...options });
  await page.evaluate((replies) => {
    const panel = window.__panelFixture.createPanel();
    const { fetchWithAuth } = panel.hass;
    window.__zoneRequests = [];
    panel.hass.fetchWithAuth = async (path, init = {}) => {
      if (!path.startsWith("/api/matic_robot/zones/")) return fetchWithAuth(path, init);
      window.__zoneRequests.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      await window.__zoneGate;
      const { status, error } = replies.length > 1 ? replies.shift() : replies[0];
      return new Response(error ? JSON.stringify({ error }) : null, { status });
    };
    document.body.append(panel);
  }, answers);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  const mapKey = panel.locator(".map-key");
  const narrow = (page.viewportSize()?.width ?? 0) <= 600;
  if (narrow && await mapKey.evaluate((element) => element.open)) await mapKey.locator("summary").click();
  await selectMapView(panel, "2D photo");
  const canvas = panel.locator("matic-map-canvas-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await canvas.evaluate((element) => element.rendererController.setCamera({ ...element.rendererController.camera,
    targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const tap = async (page, panel, x, y) => {
  const at = await panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
    const spot = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + spot.x, y: box.top + spot.y };
  }, { x, y });
  await page.mouse.click(at.x, at.y);
};
const card = (panel) => panel.locator(".inspect");
const button = (panel, name) => card(panel).getByRole("button", { name, exact: true });
const requests = (page) => page.evaluate(() => window.__zoneRequests);
const notice = (panel) => panel.evaluate((element) => {
  const { tone, key } = element.getWorkspaceSnapshot().notice ?? {};
  return { tone, key };
});
const openForm = async (page, panel) => {
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Add a zone").click();
  await expect(card(panel).getByRole("heading", { name: "Add a zone" })).toBeVisible();
};

test("a zone is added where the room was tapped, at the size and kind chosen @safety", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  const width = card(panel).getByRole("slider", { name: "Width" });
  await expect(card(panel).getByRole("radio", { name: /No-go zone/ })).toBeChecked();
  await expect(card(panel).locator("[data-zone-width]")).toHaveText("0.5 m");
  await width.focus();
  await page.keyboard.press("ArrowRight");
  await expect(card(panel).locator("[data-zone-width]")).toHaveText("0.6 m");
  await card(panel).getByRole("radio", { name: /Pass-through zone/ }).check();
  // Choosing sends nothing.
  expect(await requests(page)).toEqual([]);

  await page.evaluate(() => { window.__zoneGate = new Promise((resolve) => { window.__openZoneGate = resolve; }); });
  await button(panel, "Add zone").click();
  await expect(card(panel).getByRole("status")).toHaveText("Waiting for the robot’s map to show it…");
  await expect(button(panel, "Add zone")).toBeDisabled();
  await page.evaluate(() => window.__openZoneGate());
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_pass_through_added" });
  await expect(card(panel)).toHaveCount(0);

  const key = await panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  const [request, ...more] = await requests(page);
  expect(more).toEqual([]);
  expect(request).toMatchObject({ method: "POST", path: "/api/matic_robot/zones/synthetic-entry",
    body: { kind: "pass_through", map_session_key: key } });
  expect(request.body.radius).toBeCloseTo(0.3, 5);
  expect(request.body.x).toBeCloseTo(0.5, 1);
  expect(request.body.y).toBeCloseTo(0.9, 1);
});

test("the map draws the zone being placed, and Cancel takes it away", async ({ page }) => {
  const panel = await mount(page);
  const canvas = panel.locator("matic-map-canvas-v4");
  await openForm(page, panel);
  const box = await canvas.evaluate((element) => {
    const screen = (x, y) => element.rendererController.mapToScreen({ x, y });
    const edge = screen(0.6, 0.9), overlay = element.renderRoot.querySelector(".overlay-canvas");
    return { x: Math.round(edge.x * overlay.width / overlay.clientWidth), y: Math.round(edge.y * overlay.height / overlay.clientHeight) };
  });
  const painted = () => canvas.evaluate((element, { x, y }) =>
    element.renderRoot.querySelector(".overlay-canvas").getContext("2d").getImageData(x, y, 1, 1).data[0], box);
  // No-go red over the floor.
  await expect.poll(painted).toBeGreaterThan(150);
  await button(panel, "Cancel").click();
  await expect(button(panel, "Clean")).toBeVisible();
  await expect.poll(painted).toBeLessThan(150);
  expect(await requests(page)).toEqual([]);
});

test("a refused zone keeps its form open with the reason", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_near_dock" }, { status: 204 }]);
  await openForm(page, panel);
  await button(panel, "Add zone").click();
  await expect(card(panel).getByRole("alert")).toContainText("too close to the dock");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  await button(panel, "Add zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_no_go_added" });
  expect(await requests(page)).toHaveLength(2);
});

test("an edit the robot takes long to confirm is waited for", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_other_areas_changed" }]);
  await openForm(page, panel);
  await page.evaluate(() => { window.__zoneGate = new Promise((resolve) => { window.__openZoneGate = resolve; }); });
  await page.clock.install();
  await button(panel, "Add zone").click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  await page.clock.fastForward(60_000);
  await page.evaluate(() => window.__openZoneGate());
  await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key: "v4_zone_others_changed" });
});

for (const [name, answer, key] of [
  ["not confirmed", { status: 409, error: "zone_unconfirmed" }, "v4_zone_unconfirmed"],
  ["answered by a broken gateway", { status: 502 }, "v4_zone_unconfirmed"],
  ["followed by another zone's change", { status: 409, error: "zone_other_areas_changed" }, "v4_zone_others_changed"],
]) {
  test(`an edit ${name} asks for a look at the map and is sent once`, async ({ page }) => {
    const panel = await mount(page, [answer]);
    await openForm(page, panel);
    await button(panel, "Add zone").click();
    await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key });
    await expect(card(panel)).toHaveCount(0);
    expect(await requests(page)).toHaveLength(1);
  });
}

test("a zone is removed only after a question, and stairs never are @safety", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_changed" }, { status: 204 }]);
  await tap(page, panel, 1.5, 0.45);
  await expect(card(panel).getByRole("heading", { name: "Stairs" })).toBeVisible();
  await expect(button(panel, "Remove")).toHaveCount(0);
  await expect(card(panel).getByText("Edit this zone in the Matic app.")).toBeVisible();

  await tap(page, panel, 1.2, 0.45);
  await button(panel, "Remove").click();
  await expect(card(panel).getByText("Remove this no-go zone?")).toBeVisible();
  await button(panel, "Cancel").click();
  expect(await requests(page)).toEqual([]);

  await button(panel, "Remove").click();
  await button(panel, "Remove zone").click();
  await expect(card(panel).getByRole("alert")).toContainText("This zone changed since you opened it");
  await button(panel, "Remove zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_removed" });
  expect(await requests(page)).toEqual(Array(2).fill({ method: "DELETE", path: "/api/matic_robot/zones/synthetic-entry/7-0-1-abc", body: null }));
});

test("an edit that ends after another card opened leaves that card alone", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  await page.evaluate(() => { window.__zoneGate = new Promise((resolve) => { window.__openZoneGate = resolve; }); });
  await button(panel, "Add zone").click();
  await expect(card(panel).getByRole("status")).not.toBeEmpty();
  await tap(page, panel, 1.5, 0.45);
  await expect(card(panel).getByRole("heading", { name: "Stairs" })).toBeVisible();
  await page.evaluate(() => window.__openZoneGate());
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_no_go_added" });
  await expect(card(panel).getByRole("heading", { name: "Stairs" })).toBeVisible();
});

for (const [name, leave, left] of [
  ["replaced", (page, panel) => tap(page, panel, 1.5, 0.45), 1],
  ["closed", (page, panel) => button(panel, "Close details").click(), 0],
]) {
  test(`a refusal after its card was ${name} is a notice and leaves the view alone @safety`, async ({ page }) => {
    const panel = await mount(page, [{ status: 409, error: "zone_near_dock" }]);
    await openForm(page, panel);
    await page.evaluate(() => { window.__zoneGate = new Promise((resolve) => { window.__openZoneGate = resolve; }); });
    await button(panel, "Add zone").click();
    await expect(card(panel).getByRole("status")).not.toBeEmpty();
    await leave(page, panel);
    await expect(card(panel).getByRole("heading", { name: "Add a zone" })).toHaveCount(0);
    await page.evaluate(() => window.__openZoneGate());
    await expect.poll(() => notice(panel)).toEqual({ tone: "error", key: "v4_zone_refused" });
    await expect(panel.getByLabel("Notifications")).toContainText("Your last zone edit didn’t go through. This is too close to the dock.");
    await expect(card(panel)).toHaveCount(left);
    await expect(card(panel).getByRole("heading", { name: "Add a zone" })).toHaveCount(0);
  });
}

test("a card closed while the form loads stays closed", async ({ page }) => {
  const panel = await mount(page);
  let load;
  const asked = new Promise((resolve) => page.route("**/map_studio_v4/chunks/zone-editor-*.js", (route) => { load = () => route.continue(); resolve(); }));
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Add a zone").click();
  await asked;
  await button(panel, "Close details").click();
  await expect(card(panel)).toHaveCount(0);
  const loaded = page.waitForEvent("requestfinished", (request) => request.url().includes("zone-editor"));
  await load();
  await loaded;
  await panel.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
  await expect(card(panel)).toHaveCount(0);
  await openForm(page, panel);
});

test("a carpet zone is added off the dock, and its room's card leads to its removal @safety", async ({ page }) => {
  const carpet = { ...zone("carpet", 0.2, "floor-7-2-9-abc"), outline: [[0.2, 0.2], [1, 0.2], [1, 1.3], [0.2, 1.3]] };
  const panel = await mount(page, undefined, { initialRobotStates: robot("idle"), initialAreasCatalog: { ...AREAS, zones: [...AREAS.zones, carpet] } });
  await openForm(page, panel);
  await expect(card(panel).getByRole("alert")).toContainText("on its dock");
  await card(panel).getByRole("radio", { name: /Hard-floor zone/ }).check();
  await expect(card(panel).getByRole("alert")).toHaveCount(0);
  await button(panel, "Add zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_hard_floor_added" });
  expect((await requests(page))[0].body.kind).toBe("hard_floor");

  // The room can still be cleaned from its card, though the zone fills the spot.
  await tap(page, panel, 0.5, 0.9);
  await expect(button(panel, "Clean")).toBeVisible();
  await button(panel, "Carpet zone").click();
  await expect(card(panel).getByText("The robot treats this floor as carpet.")).toBeVisible();
  await button(panel, "Remove").click();
  await expect(card(panel).getByText("The robot will decide for itself what the floor is here.")).toBeVisible();
  await button(panel, "Remove zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_removed" });
  expect((await requests(page))[1]).toMatchObject({ method: "DELETE", path: "/api/matic_robot/zones/synthetic-entry/floor-7-2-9-abc" });
});

test("a robot off its dock can't be given a zone", async ({ page }) => {
  const panel = await mount(page, undefined, { initialRobotStates: robot("idle") });
  await openForm(page, panel);
  await expect(card(panel).getByRole("alert")).toHaveText("The robot has to be on its dock to add a zone.");
  await expect(button(panel, "Add zone")).toBeDisabled();
});

test("a robot with a problem stops an open form, and its room's card still leads to a carpet zone", async ({ page }) => {
  const carpet = { ...zone("carpet", 0.2, "floor-7-2-9-abc"), outline: [[0.2, 0.2], [1, 0.2], [1, 1.3], [0.2, 1.3]] };
  const panel = await mount(page, undefined, { initialAreasCatalog: { ...AREAS, zones: [carpet] } });
  await openForm(page, panel);
  await panel.evaluate((element, states) => { element.hass = { ...element.hass, states: { ...element.hass.states, ...states } }; }, robot("error"));
  await expect(card(panel).getByRole("alert")).toHaveText("Check the robot before sending another command.");
  await expect(button(panel, "Add zone")).toBeDisabled();
  await button(panel, "Cancel").click();
  await expect(button(panel, "Clean")).toHaveCount(0);
  await button(panel, "Carpet zone").click();
  await expect(card(panel).getByText("The robot treats this floor as carpet.")).toBeVisible();
  // It can be removed here once the robot is well again, so nothing points to the app.
  await expect(button(panel, "Remove")).toHaveCount(0);
  await expect(card(panel).getByText("Edit this zone in the Matic app.")).toHaveCount(0);
});

test("the form fits a phone without hiding its buttons @mobile", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  await button(panel, "Add zone").scrollIntoViewIfNeeded();
  await expect(button(panel, "Add zone")).toBeInViewport({ ratio: 1 });
  await expect(button(panel, "Cancel")).toBeInViewport({ ratio: 1 });
  const slider = await card(panel).getByRole("slider").boundingBox();
  expect(slider.height).toBeGreaterThanOrEqual(44);
});
