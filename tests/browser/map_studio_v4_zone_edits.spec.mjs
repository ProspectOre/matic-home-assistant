import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A tap on a room opens the area drawing screen to draw a zone, and a tap on a
// zone can remove it after a question. The robot is only ever sent what the
// screen shows, once.

// The fixture's scene: 1.5 cm cells from (0.15 m, 0.15 m).
const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { id: "room-b", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const PLANS = { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" }, rooms: ROOMS.map(({ id, name }) => ({ room_id: id, name })), plans: [], selected_plan: null };
const zone = (kind, left, region) => ({ kind, region, holes: [], room_ids: ["room-b"], area_ids: [],
  outline: [[left, 0.3], [left + 0.2, 0.3], [left + 0.2, 0.6], [left, 0.6]] });
const AREAS = {
  scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null, floor_token: "f".repeat(64),
  zones: [zone("no_go", 1.1, "7-0-1-abc"), zone("stairs", 1.4, null)],
};

const robot = (state) => ({ "vacuum.synthetic": { state, attributes: { matic_entry_id: "synthetic-entry" } } });

/** Opens the map with the zone endpoints answered by `answers`, in order; the last one repeats. */
const mount = async (page, answers = [{ status: 200 }], options = {}) => {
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
      const { status, error, asDrawn } = replies.length > 1 ? replies.shift() : replies[0];
      return new Response(status === 204 ? null : JSON.stringify(error ? { error } : { as_drawn: asDrawn ?? true }), { status });
    };
    document.body.append(panel);
  }, answers);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  const mapKey = panel.locator(".map-key");
  const narrow = (page.viewportSize()?.width ?? 0) <= 600;
  if (narrow && await mapKey.evaluate((element) => element.open)) await mapKey.locator("summary").click();
  const mapHeight = () => panel.locator("matic-map-canvas-v4 .scene-canvas").evaluate((element) => element.clientHeight);
  const settled = await mapHeight();
  await selectMapView(panel, "2D photo");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  // On a phone the sheet drops while Map options is open and comes back once it
  // closes, which moves the map under a tap aimed before then.
  await expect(panel.locator("details.map-control[open]")).toHaveCount(0);
  await expect.poll(mapHeight).toBe(settled);
  await showRooms(panel);
  return panel;
};
// The fixture's photo is a few cells wide, so its own fit is far closer than the rooms.
const showRooms = (panel) => panel.locator("matic-map-canvas-v4").evaluate((element) => element.rendererController.setCamera({
  ...element.rendererController.camera, targetX: 0, targetZ: 0, distance: 1.2 }));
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
const kinds = (panel) => panel.getByRole("group", { name: "Kind of zone" });
const kind = (panel, name) => kinds(panel).getByRole("button", { name, exact: true });
const tool = (panel, name) => panel.locator(`[data-tool="${name}"]`);
const add = (panel) => panel.getByRole("button", { name: "Add zone", exact: true });
const heading = (panel) => panel.getByRole("heading", { name: "Add a zone" });
const drawn = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().draw.circles);
const gate = (page) => page.evaluate(() => { window.__zoneGate = new Promise((resolve) => { window.__openZoneGate = resolve; }); });
const openGate = (page) => page.evaluate(() => window.__openZoneGate());
const openDrawing = async (page, panel) => {
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Add a zone").click();
  await expect(heading(panel)).toBeVisible();
  await expect(card(panel)).toHaveCount(0);
  await expect(tool(panel, "outline")).toBeEnabled();
  await showRooms(panel);
};
const L_SHAPE = [[0.25, 0.3], [0.9, 0.3], [0.9, 0.6], [0.55, 0.6], [0.55, 1], [0.25, 1]];
const drawPoints = async (page, panel, points = L_SHAPE) => {
  for (const [count, [x, y]] of points.entries()) {
    await tap(page, panel, x, y);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().draw.outline?.points.length)).toBe(count + 1);
  }
  await expect(add(panel)).toBeEnabled();
};
const covers = (circles, x, y) => circles.some((circle) => Math.hypot(circle.x - x, circle.y - y) <= circle.radius);

test("a zone is drawn like a custom area and sent in the shape drawn @safety", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await expect(kind(panel, "No-go")).toHaveAttribute("aria-pressed", "true");
  for (const name of ["Points", "Paint", "Erase", "Move map", "Undo", "Redo", "Clear"]) {
    await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(add(panel)).toBeDisabled();
  await drawPoints(page, panel);
  await kind(panel, "Pass-through").click();
  await expect(panel.getByText("The robot drives through without cleaning.")).toBeVisible();
  // Drawing and choosing send nothing.
  expect(await requests(page)).toEqual([]);
  const circles = await drawn(panel);

  await gate(page);
  await add(panel).click();
  await expect(add(panel)).toBeDisabled();
  await expect(panel.getByText("Waiting for the robot's map to show it…").first()).toBeVisible();
  for (const name of ["outline", "paint", "erase"]) await expect(tool(panel, name)).toBeDisabled();
  await expect(kind(panel, "Carpet")).toBeDisabled();
  await openGate(page);
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_pass_through_added" });
  await expect(heading(panel)).toHaveCount(0);

  const key = await panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  const [request, ...more] = await requests(page);
  expect(more).toEqual([]);
  expect(request).toEqual({ method: "POST", path: "/api/matic_robot/zones/synthetic-entry",
    body: { kind: "pass_through", map_session_key: key, circles: circles.map(({ x, y, radius }) => ({ x, y, radius })) } });
  // The L's two arms, and not the corner it leaves out.
  expect(covers(request.body.circles, 0.8, 0.45)).toBe(true);
  expect(covers(request.body.circles, 0.4, 0.9)).toBe(true);
  expect(covers(request.body.circles, 0.8, 0.9)).toBe(false);
});

test("a zone can be painted, and Undo takes a stroke back", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await tool(panel, "paint").click();
  await tap(page, panel, 0.5, 0.7);
  await expect.poll(async () => (await drawn(panel)).length).toBeGreaterThan(0);
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => drawn(panel)).toEqual([]);
  await expect(add(panel)).toBeDisabled();
  await tap(page, panel, 0.5, 0.7);
  await add(panel).click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_no_go_added" });
  expect(covers((await requests(page))[0].body.circles, 0.5, 0.7)).toBe(true);
});

test("a drawing in separate parts says so and can't be sent", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await tool(panel, "paint").click();
  await tap(page, panel, 0.5, 0.35);
  await expect(add(panel)).toBeEnabled();
  await tap(page, panel, 0.5, 1.15);
  await expect(add(panel)).toBeDisabled();
  await expect(panel.getByText("Draw the zone in one piece.").first()).toBeVisible();
  // Joined up, it is one zone.
  await tap(page, panel, 0.5, 0.75);
  await expect(add(panel)).toBeEnabled();
  expect(await requests(page)).toEqual([]);
});

test("the map draws the zone in its kind's colour", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  const painted = () => panel.locator("matic-map-canvas-v4").evaluate((element) => {
    const overlay = element.renderRoot.querySelector(".overlay-canvas"), at = element.rendererController.mapToScreen({ x: 0.4, y: 0.8 });
    const [red, , blue] = overlay.getContext("2d").getImageData(Math.round(at.x * overlay.width / overlay.clientWidth), Math.round(at.y * overlay.height / overlay.clientHeight), 1, 1).data;
    return red - blue;
  });
  await expect.poll(painted).toBeGreaterThan(50);
  await kind(panel, "Hard floor").click();
  await expect.poll(painted).toBeLessThan(0);
});

test("a refused zone keeps its drawing and says why until something changes", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_near_dock" }, { status: 200 }]);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  const circles = await drawn(panel);
  await add(panel).click();
  const alert = panel.getByRole("complementary").getByRole("alert");
  await expect(alert).toContainText("too close to the dock");
  expect(await drawn(panel)).toEqual(circles);
  await expect(tool(panel, "outline")).toHaveAttribute("aria-pressed", "true");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  await kind(panel, "Carpet").click();
  await expect(alert).toHaveCount(0);
  await add(panel).click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_carpet_added" });
  expect(await requests(page)).toHaveLength(2);
});

test("a zone the robot saved in another shape is not called added as drawn", async ({ page }) => {
  const panel = await mount(page, [{ status: 200, asDrawn: false }]);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await add(panel).click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key: "v4_zone_shape_differs" });
  await expect(heading(panel)).toHaveCount(0);
});

test("leaving a drawing asks first, and discarding it sends nothing", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await panel.getByRole("button", { name: /^Back to/ }).click();
  await expect(panel.getByRole("dialog")).toContainText("No zone is added.");
  await panel.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(add(panel)).toBeEnabled();
  await panel.getByRole("button", { name: /^Back to/ }).click();
  await panel.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(heading(panel)).toHaveCount(0);
  expect(await drawn(panel)).toEqual([]);
  expect(await requests(page)).toEqual([]);
  // Nothing of it is offered back as a custom area.
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /draft/iu.test(key)))).toEqual([]);
});

test("a zone being sent can't be edited from the keyboard or the map", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_near_dock" }]);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  const circles = await drawn(panel);
  await gate(page);
  await add(panel).click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  await panel.getByRole("region", { name: "Interactive map", exact: true }).focus();
  for (const key of ["d", "e", "Control+z"]) {
    await page.keyboard.press(key);
    await tap(page, panel, 0.6, 1.1);
    expect(await drawn(panel)).toEqual(circles);
    await expect(tool(panel, "pan")).toHaveAttribute("aria-pressed", "true");
  }
  await openGate(page);
  await expect(panel.getByRole("complementary").getByRole("alert")).toContainText("too close to the dock");
  expect(await drawn(panel)).toEqual(circles);
});

test("a map that changes stops the zone", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  const { zone: task } = await panel.evaluate((element) => element.getWorkspaceSnapshot().areaDraft);
  await panel.locator("matic-map-canvas-v4").evaluate((canvas, patch) => canvas.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { bubbles: true, composed: true, detail: { type: "patch-area-draft", patch } })), { zone: { ...task, mapKey: "another-map" } });
  await expect(add(panel)).toBeDisabled();
  await expect(panel.getByText("Go back, tap the room and draw the zone again.").first()).toBeVisible();
});

test("a floor that changes shape stops the zone", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await page.evaluate(() => {
    window.__panelFixture.setAreasCatalog({ ...window.__panelFixture.getAreasCatalog(), floor_token: "e".repeat(64) });
    window.__panelFixture.announce("areas");
  });
  await expect(add(panel)).toBeDisabled();
  await expect(panel.getByText("Go back, tap the room and draw the zone again.").first()).toBeVisible();
  expect(await requests(page)).toEqual([]);
});

for (const [name, answer, expected] of [
  ["added", { status: 200 }, { tone: "success", key: "v4_zone_no_go_added" }],
  ["refused", { status: 409, error: "zone_near_dock" }, { tone: "error", key: "v4_zone_refused" }],
]) {
  test(`a zone ${name} while another tab is open doesn't leave its drawing waiting`, async ({ page }) => {
    const panel = await mount(page, [answer]);
    await openDrawing(page, panel);
    await drawPoints(page, panel);
    const circles = await drawn(panel);
    await gate(page);
    await add(panel).click();
    await expect.poll(() => requests(page)).toHaveLength(1);
    await goTo(panel, "Activity");
    await expect(heading(panel)).toHaveCount(0);
    await openGate(page);
    await expect.poll(() => notice(panel)).toEqual(expected);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("runs");
    await goTo(panel, "Home");
    if (name === "refused") {
      // The drawing is back with its reason, and can be sent again.
      await expect(panel.getByRole("complementary").getByRole("alert")).toContainText("too close to the dock");
      expect(await drawn(panel)).toEqual(circles);
      await expect(add(panel)).toBeEnabled();
      return;
    }
    await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
    await expect(heading(panel)).toHaveCount(0);
    expect(await drawn(panel)).toEqual([]);
  });
}

test("an edit the robot takes long to confirm is waited for", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "zone_other_areas_changed" }]);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await gate(page);
  await page.clock.install();
  await add(panel).click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  await page.clock.fastForward(60_000);
  await openGate(page);
  await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key: "v4_zone_others_changed" });
});

for (const [name, answer, key] of [
  ["not confirmed", { status: 409, error: "zone_unconfirmed" }, "v4_zone_unconfirmed"],
  ["answered by a broken gateway", { status: 502 }, "v4_zone_unconfirmed"],
  ["followed by another zone's change", { status: 409, error: "zone_other_areas_changed" }, "v4_zone_others_changed"],
]) {
  test(`an edit ${name} asks for a look at the map and is sent once`, async ({ page }) => {
    const panel = await mount(page, [answer]);
    await openDrawing(page, panel);
    await drawPoints(page, panel);
    await add(panel).click();
    await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key });
    await expect(heading(panel)).toHaveCount(0);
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

for (const [name, answer, expected] of [
  ["success", { status: 200 }, { tone: "success", key: "v4_zone_no_go_added" }],
  ["refusal", { status: 409, error: "zone_near_dock" }, { tone: "error", key: "v4_zone_refused" }],
]) {
  test(`a ${name} after the drawing was left is a notice and leaves the view alone @safety`, async ({ page }) => {
    const panel = await mount(page, [answer]);
    await openDrawing(page, panel);
    await drawPoints(page, panel);
    await gate(page);
    await add(panel).click();
    await expect.poll(() => requests(page)).toHaveLength(1);
    // It was sent, so leaving has nothing to lose and asks nothing.
    await panel.getByRole("button", { name: /^Back to/ }).click();
    await expect(heading(panel)).toHaveCount(0);
    await showRooms(panel);
    await tap(page, panel, 1.5, 0.45);
    await expect(card(panel).getByRole("heading", { name: "Stairs" })).toBeVisible();
    await openGate(page);
    await expect.poll(() => notice(panel)).toEqual(expected);
    await expect(card(panel).getByRole("heading", { name: "Stairs" })).toBeVisible();
    await expect(heading(panel)).toHaveCount(0);
  });
}

test("a zone sent earlier doesn't close the next one's drawing", async ({ page }) => {
  const panel = await mount(page);
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await gate(page);
  await add(panel).click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  await panel.getByRole("button", { name: /^Back to/ }).click();
  await expect(heading(panel)).toHaveCount(0);
  await showRooms(panel);
  await openDrawing(page, panel);
  await drawPoints(page, panel, L_SHAPE.slice(0, 3));
  const circles = await drawn(panel);
  await openGate(page);
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_no_go_added" });
  await expect(heading(panel)).toBeVisible();
  expect(await drawn(panel)).toEqual(circles);
});

const goTo = (panel, label) => panel.getByRole("tablist", { name: "Spaces" }).getByRole("tab", { name: label, exact: true }).click();

for (const sent of [false, true]) {
  test(`a zone left ${sent ? "while it is sent" : "before it is drawn"} doesn't turn a new custom area into a zone`, async ({ page }) => {
    const panel = await mount(page);
    await openDrawing(page, panel);
    if (sent) {
      await drawPoints(page, panel);
      await gate(page);
      await add(panel).click();
      await expect.poll(() => requests(page)).toHaveLength(1);
    }
    await panel.getByRole("button", { name: /^Back to/ }).click();
    await expect(heading(panel)).toHaveCount(0);
    await goTo(panel, "Plans");
    await panel.getByRole("button", { name: /Custom areas/ }).first().click();
    await panel.locator("[data-area-new]").first().click();
    await expect(panel.getByRole("heading", { name: "Draw an area" })).toBeVisible();
    await expect(kinds(panel)).toHaveCount(0);
    expect(await drawn(panel)).toEqual([]);
    await expect(tool(panel, "outline")).toBeEnabled();
    if (sent) {
      await openGate(page);
      await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_no_go_added" });
      await expect(panel.getByRole("heading", { name: "Draw an area" })).toBeVisible();
    }
  });
}

test("a card closed while the drawing screen loads stays closed", async ({ page }) => {
  const panel = await mount(page);
  let load;
  const asked = new Promise((resolve) => page.route("**/map_studio_v4/chunks/plans-space-*.js", (route) => { load = () => route.continue(); resolve(); }));
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Add a zone").click();
  await asked;
  await button(panel, "Close details").click();
  await expect(card(panel)).toHaveCount(0);
  const loaded = page.waitForEvent("requestfinished", (request) => request.url().includes("plans-space"));
  await load();
  await loaded;
  await panel.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
  await expect(card(panel)).toHaveCount(0);
  await expect(heading(panel)).toHaveCount(0);
  await openDrawing(page, panel);
});

test("a drawing screen that can't load says so and keeps the room's card", async ({ page }) => {
  const panel = await mount(page);
  await page.route("**/map_studio_v4/chunks/plans-space-*.js", (route) => route.abort());
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Add a zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "error", key: "v4_zone_form_failed" });
  await expect(button(panel, "Add a zone")).toBeVisible();
  await expect(heading(panel)).toHaveCount(0);
});

const CARPET = { ...zone("carpet", 0.2, "floor-7-2-9-abc"), outline: [[0.2, 0.2], [1, 0.2], [1, 1.3], [0.2, 1.3]] };

test("a floor zone is added off the dock, where a no-go zone can't be @safety", async ({ page }) => {
  const panel = await mount(page, undefined, { initialRobotStates: robot("idle") });
  await openDrawing(page, panel);
  await expect(panel.getByText("The robot has to be on its dock to add a zone.").first()).toBeVisible();
  await kind(panel, "Hard floor").click();
  await expect(panel.getByText("The robot has to be on its dock to add a zone.")).toHaveCount(0);
  await drawPoints(page, panel);
  await kind(panel, "No-go").click();
  await expect(add(panel)).toBeDisabled();
  await kind(panel, "Hard floor").click();
  await add(panel).click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_hard_floor_added" });
  expect((await requests(page))[0].body.kind).toBe("hard_floor");
});

test("a room's card leads to the removal of the carpet zone that fills it", async ({ page }) => {
  const panel = await mount(page, [{ status: 204 }], { initialAreasCatalog: { ...AREAS, zones: [...AREAS.zones, CARPET] } });
  await tap(page, panel, 0.5, 0.9);
  await expect(button(panel, "Clean")).toBeVisible();
  await button(panel, "Carpet zone").click();
  await expect(card(panel).getByText("The robot treats this floor as carpet.")).toBeVisible();
  await button(panel, "Remove").click();
  await expect(card(panel).getByText("The robot will decide for itself what the floor is here.")).toBeVisible();
  await button(panel, "Remove zone").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_zone_removed" });
  expect(await requests(page)).toMatchObject([{ method: "DELETE", path: "/api/matic_robot/zones/synthetic-entry/floor-7-2-9-abc" }]);
});

test("a robot with a problem stops a drawing, and its room's card still leads to a carpet zone", async ({ page }) => {
  const panel = await mount(page, undefined, { initialAreasCatalog: { ...AREAS, zones: [CARPET] } });
  await openDrawing(page, panel);
  await drawPoints(page, panel);
  await panel.evaluate((element, states) => { element.hass = { ...element.hass, states: { ...element.hass.states, ...states } }; }, robot("error"));
  // The robot's own problem takes the place of "Add zone".
  await expect(add(panel)).toHaveCount(0);
  await panel.getByRole("button", { name: /^Back to/ }).click();
  await panel.getByRole("button", { name: "Discard", exact: true }).click();
  await showRooms(panel);
  await tap(page, panel, 0.5, 0.9);
  await expect(button(panel, "Clean")).toHaveCount(0);
  await button(panel, "Carpet zone").click();
  await expect(card(panel).getByText("The robot treats this floor as carpet.")).toBeVisible();
  // It can be removed here once the robot is well again, so nothing points to the app.
  await expect(button(panel, "Remove")).toHaveCount(0);
  await expect(card(panel).getByText("Edit this zone in the Matic app.")).toHaveCount(0);
});

for (const [name, width, height] of [["a small phone", 320, 568], ["a phone", 390, 844], ["a phone on its side", 740, 360]]) {
  test(`the drawing screen fits ${name} @mobile`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const panel = await mount(page);
    await openDrawing(page, panel);
    await add(panel).scrollIntoViewIfNeeded();
    await expect(add(panel)).toBeInViewport({ ratio: 1 });
    for (const choice of await kinds(panel).getByRole("button").all()) {
      await choice.scrollIntoViewIfNeeded();
      await expect(choice).toBeInViewport({ ratio: 1 });
      expect((await choice.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await choice.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    }
    await tool(panel, "outline").scrollIntoViewIfNeeded();
    await expect(tool(panel, "outline")).toBeInViewport({ ratio: 1 });
  });
}
