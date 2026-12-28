import { expect, test } from "@playwright/test";

import { answerRobotReads, installPanelFixture, loadsSettled } from "./map_studio_v4_panel_fixture.mjs";
import { selectMapViewToTap } from "./map_studio_v4_gallery.mjs";

// A tap on the live map opens a details card for the robot, a trail point, a
// robot zone or a room, with the actions the panel already offers. Enter on
// the focused map does the same for the middle of the view.

// The fixture's scene: 1.5 cm cells from (0.15 m, 0.15 m). Kitchen spans 0.15
// to 1.05 m across, Office 1.05 to 1.65 m; both 0.15 to 1.35 m deep.
const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { id: "room-b", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const PLANS = { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" }, rooms: ROOMS.map(({ id, name }) => ({ room_id: id, name })), plans: [] };
const AREAS = {
  scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [],
  zones: [{ kind: "no_go", outline: [[1.2, 0.3], [1.5, 0.3], [1.5, 0.6], [1.2, 0.6]], holes: [], room_ids: ["room-b"], area_ids: [] }],
};
const CLEANING = { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } };

const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS,
    initialPlanCatalog: PLANS, initialAreasCatalog: AREAS, posePosition: [1.35, 1.1], ...options });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  const mapKey = panel.locator(".map-key");
  const narrow = (page.viewportSize()?.width ?? 0) <= 600;
  if (narrow && await mapKey.evaluate((element) => element.open)) await mapKey.locator("summary").click();
  await selectMapViewToTap(panel, "2D photo");
  if (narrow && !(await mapKey.evaluate((element) => element.open))) await mapKey.locator("summary").click();
  // The fixture's scene has one point, so set a stable frame for the whole floor.
  const canvas = panel.locator("matic-map-canvas-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await canvas.evaluate((element) => element.rendererController.setCamera({ ...element.rendererController.camera,
    targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const snapshot = (panel) => panel.evaluate((element) => {
  const { workflow, selection, trail, followMode } = element.getWorkspaceSnapshot();
  return { workflow, roomIds: selection.roomIds, trail: trail?.segments.flat() ?? null, followMode };
});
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
const card = (panel) => panel.locator(".inspect");
const rows = (panel) => card(panel).locator("dt, dd").allInnerTexts();

test("a room card cleans or visits that room, while zones and the robot show what fits", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.9);
  await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
  // 0.9 m by 1.2 m.
  await expect(card(panel).locator("header")).toContainText("1.1 m²");
  expect(await rows(panel)).toEqual([]);

  await tap(page, panel, 1.35, 0.45);
  await expect(card(panel).getByRole("heading", { name: "No-go zone" })).toBeVisible();
  expect(await rows(panel)).toEqual(["What it does", "The robot never goes in.", "Size", "0.1 m²", "Rooms", "Office"]);
  await expect(card(panel).getByText("Edit this zone in the Matic app.")).toBeVisible();
  await expect(card(panel).getByRole("button")).toHaveCount(1);

  await tap(page, panel, 1.35, 1.1);
  await expect(card(panel).getByRole("heading", { name: "Robot" })).toBeVisible();
  await card(panel).getByRole("button", { name: "Ride along" }).click();
  await expect.poll(async () => (await snapshot(panel)).followMode).toBe("follow");

  await tap(page, panel, 0.5, 0.9);
  await expect(card(panel).locator(".inspect-actions button")).toHaveText(["Clean", "Go to this spot", "Clean a stain", "Add a zone", "Edit room", "Map from here"]);
  await card(panel).getByRole("button", { name: "Close details" }).click();
});

test("the room card's Clean sends the catalog ID for the tapped room", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.9);
  await card(panel).getByRole("button", { name: "Clean", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service))).toEqual(["clean_room_sequence"]);
  const { data, previews } = await page.evaluate(() => ({
    data: window.__panelFixture.serviceCalls[0].data, previews: window.__panelFixture.roomPreviews,
  }));
  const rooms = [{ room: "room-a", cleaning_mode: "mop", coverage_setting: "quick" }];
  expect(previews).toHaveLength(1);
  expect(previews[0].entries).toEqual(rooms.map((room) => ({ ...room, smart_stop: false, smart_stop_threshold: 50 })));
  expect(data).toMatchObject({ rooms, use_room_schedule: true });
});

test("Home draws the robot's zones without a saved area among its shortcuts", async ({ page }) => {
  const panel = await mount(page, { userData: {
    "matic_robot_home_shortcuts.synthetic-entry": { version: 2, pins: [], excluded: [] },
  } });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.value?.zones.length)).toBe(1);
  await tap(page, panel, 1.35, 0.45);
  await expect(card(panel).getByRole("heading", { name: "No-go zone" })).toBeVisible();
});

test("a room card on a Home that shows no plan reads the rooms it needs, and again after a failure", async ({ page }) => {
  const panel = await mount(page, { userData: {
    "matic_robot_home_shortcuts.synthetic-entry": { version: 2, pins: [{ kind: "area", id: "none" }], excluded: [] },
  } });
  const plans = () => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().homePins.status)).toBe("ready");
  expect(await plans()).toBe("idle");
  await page.evaluate(() => window.__panelFixture.failNextPlansRead());
  await tap(page, panel, 0.5, 0.9);
  await card(panel).getByRole("button", { name: "Try again" }).click();
  await expect(card(panel).getByRole("button", { name: "Clean", exact: true })).toBeEnabled();
  await expect(card(panel).getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("the room card sends the robot to the exact spot tapped, and rings it", async ({ page }) => {
  const panel = await mount(page);
  const canvas = panel.locator("matic-map-canvas-v4");
  const marked = () => canvas.evaluate((element) => element.rendererController.layers.inspectMarker(
    element.state, { kind: "room", roomId: "room-a", at: { x: 0.5, y: 0.9 }, spot: element.state.resources.entry.mapSessionKey }));
  await tap(page, panel, 0.5, 0.9);
  const go = card(panel).getByRole("button", { name: "Go to this spot" });
  await expect(go).toBeVisible();
  expect(await marked()).toEqual({ x: 0.5, y: 0.9 });
  const spills = await card(panel).locator(".inspect-actions button").evaluateAll((buttons) =>
    buttons.filter((button) => button.scrollWidth > button.clientWidth).map((button) => button.textContent));
  expect(spills).toEqual([]);
  const key = await panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  await go.click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service))).toEqual(["go_to_spot"]);
  const { data } = await page.evaluate(() => window.__panelFixture.serviceCalls[0]);
  expect(data).toMatchObject({ room: "room-a", map_session_key: key });
  expect(data.x).toBeCloseTo(0.5, 1);
  expect(data.y).toBeCloseTo(0.9, 1);
});

test("a room card opened with Enter goes to the ringed middle of the view", async ({ page }) => {
  const panel = await mount(page);
  await panel.locator("matic-map-canvas-v4 .map-root").focus();
  await page.keyboard.press("Enter");
  await expect(card(panel).locator(".inspect-actions button")).toHaveText(["Clean", "Go to this spot", "Clean a stain", "Add a zone", "Edit room", "Map from here"]);
});

test("Map from here sends the tapped spot on the map it was tapped on", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.9);
  const key = await panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  await card(panel).getByRole("button", { name: "Map from here", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  const { service, data } = await page.evaluate(() => window.__panelFixture.serviceCalls[0]);
  expect(service).toBe("start_mapping");
  expect(data).toMatchObject({ room: expect.any(String), map_session_key: key });
  expect(data.x).toBeCloseTo(0.5, 1);
  expect(data.y).toBeCloseTo(0.9, 1);
});

test("a map replaced since the tap leaves only the room to go to", async ({ page }) => {
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.9);
  await expect(card(panel).locator(".inspect-actions button")).toHaveText(["Clean", "Go to this spot", "Clean a stain", "Add a zone", "Edit room", "Map from here"]);
  // Read before the panel hands its own state back to the canvas.
  const actions = await panel.locator("matic-map-canvas-v4").evaluate(async (canvas) => {
    const { resources } = canvas.state;
    canvas.state = { ...canvas.state, resources: { ...resources, entry: { ...resources.entry, mapSessionKey: "c".repeat(64) } } };
    await canvas.updateComplete;
    return [...canvas.renderRoot.querySelectorAll(".inspect-actions button")].map((button) => button.textContent);
  });
  expect(actions).toEqual(["Clean", "Go to room"]);
});

test("Go to this spot is confirmed by the drive, however long, and leaves the panel free @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  const report = (state) => panel.evaluate((element, state) => {
    const h = element.hass, now = new Date().toISOString();
    element.hass = { ...h, states: { ...h.states,
      "vacuum.synthetic": { ...h.states["vacuum.synthetic"], state, last_reported: now } } };
  }, state);
  const outcome = () => panel.evaluate((element) => {
    const { command, activity, unconfirmedStart, notice } = element.getWorkspaceSnapshot();
    return { command, activity, unconfirmedStart, notice: notice?.key ?? null };
  });
  await tap(page, panel, 0.5, 0.9);
  const go = card(panel).getByRole("button", { name: "Go to this spot", exact: true });
  // The first drive is reported before Home Assistant answers, the second after.
  for (const early of [true, false]) {
    await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
    await go.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service }) => service)))
      .toEqual(early ? ["go_to_spot"] : ["go_to_spot", "go_to_spot"]);
    await page.clock.fastForward(1_000);
    if (early) {
      // Only an accepted command makes the trip this one.
      await report("returning");
      await expect.poll(outcome).toMatchObject({ activity: "returning", unconfirmedStart: true });
    }
    await page.evaluate(() => window.__panelFixture.releaseService());
    if (!early) await report("returning");
    await expect.poll(outcome).toEqual({ command: "idle", activity: "returning", unconfirmedStart: false, notice: null });
    await expect(go).toBeDisabled();
    await expect(go).toHaveAccessibleDescription("Waiting for the robot to finish what it's doing.");
    await page.clock.fastForward(40_000);
    await report("idle");
    await expect.poll(outcome).toEqual({ command: "idle", activity: "idle", unconfirmedStart: false, notice: null });
    await expect(go).toBeEnabled();
  }
});

test("a second spot goes straight after a short drive, but not over another tab's command @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  const report = (state) => panel.evaluate((element, state) => {
    const h = element.hass, now = new Date().toISOString();
    element.hass = { ...h, states: { ...h.states,
      "vacuum.synthetic": { ...h.states["vacuum.synthetic"], state, last_reported: now } } };
  }, state);
  const services = () => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service }) => service));
  const command = () => panel.evaluate((element) => element.getWorkspaceSnapshot().command);
  await tap(page, panel, 0.5, 0.9);
  const go = card(panel).getByRole("button", { name: "Go to this spot", exact: true });
  const visit = async (sent) => {
    await go.click();
    await expect.poll(services).toEqual(sent);
    // Three seconds from the tap to the arrival.
    for (const state of ["returning", "idle"]) {
      await page.clock.fastForward(1_500);
      await report(state);
    }
    await expect.poll(command).toBe("idle");
    await expect(go).toBeEnabled();
  };
  await visit(["go_to_spot"]);
  await visit(["go_to_spot", "go_to_spot"]);

  // Another tab sent something after this trip, so its end proves nothing.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("matic.motion", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const claims = open.result.transaction("claims", "readwrite");
      claims.objectStore("claims").put({ at: Date.now(), activity: "idle" }, "synthetic-entry");
      claims.oncomplete = () => { open.result.close(); resolve(); };
    };
  }));
  await page.clock.fastForward(500);
  await go.click();
  await expect.poll(command).toBe("failed");
  expect(await services()).toEqual(["go_to_spot", "go_to_spot"]);
});

test("a robot still idle in the room it was sent to holds a second spot until it drives @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  const report = (state) => panel.evaluate((element, state) => {
    const h = element.hass, last_reported = new Date().toISOString();
    element.hass = { ...h, states: { ...h.states,
      "vacuum.synthetic": { ...h.states["vacuum.synthetic"], state, last_reported },
      "sensor.synthetic_current_room": { state: "Kitchen", last_reported,
        attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } } } };
  }, state);
  const services = () => page.evaluate(() => window.__panelFixture.serviceCalls.length);
  const state = () => panel.evaluate((element) => {
    const { command, unconfirmedStart } = element.getWorkspaceSnapshot();
    return { command, unconfirmedStart };
  });
  await tap(page, panel, 0.5, 0.9);
  const go = card(panel).getByRole("button", { name: "Go to this spot", exact: true });
  await go.click();
  await expect.poll(services).toBe(1);
  await page.clock.fastForward(500);
  await report("idle");
  await expect.poll(state).toEqual({ command: "idle", unconfirmedStart: false });
  await page.clock.fastForward(500);
  await go.click();
  await expect.poll(state).toEqual({ command: "failed", unconfirmedStart: true });
  expect(await services()).toBe(1);
});

test("a robot still idle in the room it was sent to holds a second spot sent in the same millisecond as its claim @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  const report = (state) => panel.evaluate((element, state) => {
    const h = element.hass, last_reported = new Date().toISOString();
    element.hass = { ...h, states: { ...h.states,
      "vacuum.synthetic": { ...h.states["vacuum.synthetic"], state, last_reported },
      "sensor.synthetic_current_room": { state: "Kitchen", last_reported,
        attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } } } };
  }, state);
  const services = () => page.evaluate(() => window.__panelFixture.serviceCalls.length);
  const state = () => panel.evaluate((element) => {
    const { command, unconfirmedStart } = element.getWorkspaceSnapshot();
    return { command, unconfirmedStart };
  });
  await tap(page, panel, 0.5, 0.9);
  await page.clock.pauseAt(new Date(Date.now()+60_000));
  await report("docked");
  const go = card(panel).getByRole("button", { name: "Go to this spot", exact: true });
  await go.click();
  await expect.poll(services).toBe(1);
  await page.clock.fastForward(500);
  await report("idle");
  await expect.poll(state).toEqual({ command: "idle", unconfirmedStart: false });
  await page.clock.fastForward(500);
  await go.click();
  await expect.poll(state).toEqual({ command: "failed", unconfirmedStart: true });
  expect(await services()).toBe(1);
  await panel.evaluate((el) => { el.hass = { ...el.hass, states: { ...el.hass.states } }; });
  await page.clock.fastForward(50);
  expect(await state()).toEqual({ command: "failed", unconfirmedStart: true });
  await expect(go).toBeDisabled();
});

test("a Go to this spot nobody confirmed waits for the robot, not for a clean to stop", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await tap(page, panel, 0.5, 0.9);
  const go = card(panel).getByRole("button", { name: "Go to this spot", exact: true });
  await go.click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await page.clock.fastForward(16_000);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("failed");
  await expect(go).toBeDisabled();
  await expect(go).toHaveAccessibleDescription("Waiting for the robot to answer.");
});

test("a drive whose answer was lost is never said not to have started @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await answerRobotReads(panel, { quiet: true, answered: true, working: null });
  await tap(page, panel, 0.5, 0.9);
  await page.evaluate(() => window.__panelFixture.failNextService("go_to_spot", new Error("Connection lost")));
  await card(panel).getByRole("button", { name: "Go to this spot", exact: true }).click();
  const state = () => panel.evaluate((element) => {
    const { command, unconfirmedStart, notice } = element.getWorkspaceSnapshot();
    return { command, held: !!unconfirmedStart, notice: notice?.key ?? null };
  });
  await expect.poll(state).toMatchObject({ command: "failed", held: true });
  await loadsSettled(page);
  // It may have driven there and stopped before this page heard of it.
  await page.clock.fastForward(21_000);
  await expect.poll(state).toEqual({ command: "idle", held: false, notice: null });
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
});

test("a room card shows its verified completion day and its own mop schedule", async ({ page }) => {
  const attributes = { matic_entry_id: "synthetic-entry", run: null,
    last_completed_by_room: { "room-a": { at: "2026-12-01T12:00:00Z" }, "room-b": { at: "invalid" } } };
  await page.clock.setFixedTime(new Date("2026-12-02T12:00:00Z"));
  const panel = await mount(page, {
    initialRobotStates: {
      "vacuum.synthetic": { state: "idle", attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.room_history": { state: "ready", attributes },
      "sensor.area": { state: "Kitchen", attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
      "sensor.other_robot_history": { state: "ready", attributes: { ...attributes, matic_entry_id: "other",
        last_completed_by_room: { "room-a": { at: "2026-12-02T12:00:00Z" } } } },
    },
    initialPlanCatalog: { ...PLANS, rooms: PLANS.rooms.map((room) => ({ ...room,
      shared_cadence_progress: { mop_due: room.room_id === "room-a" } })) },
  });
  await tap(page, panel, 0.5, 0.9);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().roomsLastCleaned)).toEqual({ "room-a": "2026-12-01T12:00:00Z" });
  await expect(card(panel)).toContainText("Robot is here · Cleaned yesterday · Mop due");
  // One line of facts, and a shadow the card's scroller doesn't cut off.
  expect(await rows(panel)).toEqual([]);
  expect(await card(panel).evaluate((element) => {
    const inner = element.getBoundingClientRect(), outer = element.parentElement.getBoundingClientRect();
    return Math.min(inner.left - outer.left, outer.right - inner.right, inner.top - outer.top, outer.bottom - inner.bottom);
  })).toBeGreaterThanOrEqual(10);
  await tap(page, panel, 1.35, 0.75);
  await expect(card(panel).getByRole("heading", { name: "Office" })).toBeVisible();
  await expect(card(panel)).not.toContainText(/Cleaned|Mop due/u);
});

test("Enter on the focused map inspects its middle, Escape closes the card, and Close returns focus to the map", async ({ page }) => {
  const panel = await mount(page);
  const map = panel.locator(".map-root");
  await expect(map).toHaveAttribute("aria-keyshortcuts", "Enter");
  // The passive map key is independent of the open inspection card.
  const key = panel.locator(".map-key");
  if (!await key.evaluate((element) => element.open)) await key.locator("summary").click();
  await map.focus();
  await page.keyboard.press("Enter");
  await expect(card(panel)).toBeVisible();
  await expect(card(panel)).toHaveAccessibleName(/Kitchen|Office/u);
  await page.keyboard.press("Escape");
  await expect(card(panel)).toHaveCount(0);
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
  await expect(key).toHaveJSProperty("open", true);

  // Escape from inside the card closes it too.
  await page.keyboard.press("Enter");
  await card(panel).getByRole("button", { name: "Close details" }).focus();
  await page.keyboard.press("Escape");
  await expect(card(panel)).toHaveCount(0);
  await expect(map).toBeFocused();

  await page.keyboard.press("Enter");
  await card(panel).getByRole("button", { name: "Close details" }).click();
  await expect(card(panel)).toHaveCount(0);
  await expect(map).toBeFocused();
});

test("a trail point shows the robot's time, steps along the path, and the key names the trail and the ring", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: CLEANING, posePosition: null });
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(panel.locator("[data-layer-control=trail]")).toBeVisible();
  await panel.locator("[data-layer-control=trail]").click();
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await expect.poll(async () => (await snapshot(panel)).trail).toEqual([]);
  const start = 1_800_000_000;
  for (const [index, x] of [0.3, 0.5, 0.7].entries()) {
    await page.evaluate(({ x, at }) => window.__panelFixture.pushPose([x, 0.9], { observed_at: at, heading: null }), { x, at: start + index * 30 });
  }
  await expect.poll(async () => (await snapshot(panel)).trail).toEqual([[0.3, 0.9, start], [0.5, 0.9, start + 30], [0.7, 0.9, start + 60]]);
  const keyHeading = panel.locator(".map-key > summary");
  await keyHeading.press("Enter");
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts()).toEqual(["No-go zone", "Robot trail, earlier to later", "Direction of travel"]);
  await keyHeading.press("Enter");

  await tap(page, panel, 0.51, 0.91);
  await expect(card(panel).getByRole("heading", { name: "Trail point" })).toBeVisible();
  const [timeLabel, time, intoLabel, into, pointLabel, point] = await rows(panel);
  expect([timeLabel, intoLabel, into, pointLabel, point]).toEqual(["Robot here at", "Into the clean", "1 min", "Point", "2 of 3"]);
  // The fixture's Home Assistant names no time zone, so the browser's applies.
  expect(time).toBe(await page.evaluate((at) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" })
    .format(at * 1000), start + 30));
  await expect(card(panel)).toContainText("Times come from the robot.");
  await keyHeading.press("Enter");
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts())
    .toEqual(["No-go zone", "Robot trail, earlier to later", "Direction of travel", "Point you're inspecting"]);
  await keyHeading.press("Enter");

  await card(panel).getByRole("button", { name: "Later point" }).click();
  await expect(card(panel).locator("dd").last()).toHaveText("3 of 3");
  await expect(card(panel).getByRole("button", { name: "Later point" })).toBeDisabled();
  await card(panel).getByRole("button", { name: "Earlier point" }).click();
  await card(panel).getByRole("button", { name: "Earlier point" }).click();
  await expect(card(panel).locator("dd").last()).toHaveText("1 of 3");
  await expect(card(panel).getByRole("button", { name: "Earlier point" })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath("trail-point.png") });
});

test("while the robot cleans, Stop stays in the Now bar, not on its card", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: CLEANING });
  await tap(page, panel, 1.35, 1.1);
  await expect(card(panel).getByRole("heading", { name: "Robot" })).toBeVisible();
  await expect(card(panel).getByRole("button", { name: /Stop/ })).toHaveCount(0);
  await expect(panel.getByRole("region", { name: "Robot status and action" }).getByRole("button", { name: "Stop cleaning", exact: true })).toBeVisible();
  // A room's own starts would only wait, so its card leaves them out during a clean.
  await tap(page, panel, 0.5, 0.9);
  await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
  for (const name of ["Clean", "Go to this spot", "Clean a stain"]) {
    await expect(card(panel).getByRole("button", { name, exact: true })).toHaveCount(0);
  }
});

test("the map key and selected trail point identify a recorded backing maneuver", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: CLEANING, posePosition: null });
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(panel.locator("[data-layer-control=trail]")).toBeVisible();
  await panel.locator("[data-layer-control=trail]").click();
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await expect.poll(async () => (await snapshot(panel)).trail).toEqual([]);
  const seen = Math.floor(Date.now() / 1000) - 3;
  for (const [index, x] of [0.74, 0.51, 0.28].entries()) {
    await page.evaluate(({ x, at }) => window.__panelFixture.pushPose([x, 0.9], { observed_at: at, heading: 0 }),
      { x, at: seen + index });
    await expect.poll(async () => (await snapshot(panel)).trail?.length).toBe(index + 1);
  }
  await expect(panel.locator(".map-key")).toContainText("Backing up");
  await tap(page, panel, 0.51, 0.91);
  await expect(card(panel).getByRole("heading", { name: "Trail point" })).toBeVisible();
  await expect(card(panel)).toContainText("Backing up");
});

test("the card fits a phone and opens from a tap @mobile", async ({ page }) => {
  const panel = await mount(page);
  const at = await onPage(panel, 0.5, 0.9);
  await page.touchscreen.tap(at.x, at.y);
  await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
  const box = await card(panel).boundingBox();
  const viewport = page.viewportSize();
  expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height).toBe(true);
  await page.screenshot({ path: test.info().outputPath("inspect-mobile.png") });
});

test("a room card on a small phone keeps its actions in reach @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const panel = await mount(page);
  const at = await onPage(panel, 0.5, 0.9);
  await page.touchscreen.tap(at.x, at.y);
  for (const name of ["Clean", "Go to this spot", "Clean a stain", "Add a zone", "Edit room", "Map from here"]) {
    const button = card(panel).getByRole("button", { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  await card(panel).getByRole("button", { name: "Close details" }).click();
  await expect(card(panel)).toHaveCount(0);
});
