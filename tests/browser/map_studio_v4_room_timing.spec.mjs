import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { installPanelFixture, reportCurrentVacuum } from "./map_studio_v4_panel_fixture.mjs";

const history = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));
// The same run with its first room confirmed.
const oneRoomDone = { ...history, run: { ...history.run, completed_room_count: 1 } };
const timing = JSON.parse(readFileSync(new URL("./fixtures/matic_current_room_timing.json", import.meta.url), "utf8"));
// The Current room sensor.
const currentRoom = (state) => ({ state, attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } });

for (const [viewport, fontSize] of [
  [{ width: 320, height: 700 }, 16],
  [{ width: 402, height: 874 }, 16],
  [{ width: 402, height: 874 }, 20],
  [{ width: 844, height: 390 }, 16],
  [{ width: 844, height: 390 }, 20],
]) {
  test(`active room status stays readable at ${viewport.width}x${viewport.height} with ${fontSize}px font @mobile`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const room = { id: "room-bedroom", name: "Master Bedroom", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] };
    const activeHistory = structuredClone(history);
    activeHistory.run.target.id = room.id;
    const activeTiming = structuredClone(timing);
    activeTiming.attributes.room_id = room.id;
    activeTiming.attributes.room = room.name;
    const fixture = await installPanelFixture(page, { sceneRooms: [room], initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
      "sensor.synthetic_current_room": currentRoom("The Master Bedroom"),
      "sensor.synthetic_history": { state: "ready", attributes: activeHistory },
      "sensor.synthetic_progress": activeTiming,
    } });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}px`;
      document.body.append(window.__panelFixture.createPanel());
    }, fontSize);
    const shell = page.locator(fixture.panelTag).locator("matic-map-shell-v4");
    const status = shell.locator(".now-bar .now-copy");
    await expect(status).toContainText("Cleaning Master Bedroom");
    await expect(status.locator(".now-detail")).toContainText("About 35% of this room");
    const layout = await status.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const panel = element.closest(".inspector").getBoundingClientRect();
      const controls = [...element.parentElement.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
      const estimate = element.querySelector(".now-detail");
      return {
        textFits: element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1,
        estimateFits: estimate.scrollWidth <= estimate.clientWidth + 1 && estimate.scrollHeight <= estimate.clientHeight + 1,
        withinPanel: rect.top >= panel.top && rect.bottom <= panel.bottom,
        overlapsControl: controls.some((control) => rect.left < control.right && rect.right > control.left && rect.top < control.bottom && rect.bottom > control.top),
      };
    });
    expect(layout).toEqual({ textFits: true, estimateFits: true, withinPanel: true, overlapsControl: false });
    const stop = shell.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeVisible();
    const box = await stop.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    if (viewport.width === 402 && fontSize === 16) await page.screenshot({ path: test.info().outputPath("active-room-status.png") });

    const sheet = shell.getByRole("complementary", { name: "Cleaning panel" });
    const collapse = sheet.getByRole("button", { name: "Collapse panel", exact: true });
    // On its side the phone has the panel beside the map, and nothing to collapse.
    if (viewport.width > viewport.height) await expect(collapse).toHaveCount(0);
    else {
      if (await collapse.isVisible()) await collapse.press("Enter");
      await expect(sheet).toHaveAttribute("data-detent", "peek");
    }
    await expect(status).toContainText("Cleaning Master Bedroom");
    await expect(status.locator(".now-detail")).toContainText("About 35% of this room");
    expect(await status.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    await expect(stop).toBeVisible();
    const collapsedStop = await stop.boundingBox();
    expect(collapsedStop.y).toBeGreaterThanOrEqual(0);
    expect(collapsedStop.y + collapsedStop.height).toBeLessThanOrEqual(viewport.height);

    await shell.getByRole("button", { name: "Full map", exact: true }).click();
    const hud = shell.locator(".now-pill");
    const hudEstimate = hud.locator(".now-detail");
    await expect(hudEstimate).toContainText("About 35% of this room");
    const hudTextFits = await hudEstimate.evaluate((element) =>
      element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1);
    expect(hudTextFits).toBe(true);
    const hudStop = hud.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(hudStop).toBeVisible();
    const hudStopBox = await hudStop.boundingBox();
    expect(hudStopBox.x).toBeGreaterThanOrEqual(0);
    expect(hudStopBox.y).toBeGreaterThanOrEqual(0);
    expect(hudStopBox.x + hudStopBox.width).toBeLessThanOrEqual(viewport.width);
    expect(hudStopBox.y + hudStopBox.height).toBeLessThanOrEqual(viewport.height);
    if (viewport.width === 402 && fontSize === 16) await page.screenshot({ path: test.info().outputPath("active-room-status-full-map.png") });
  });
}

test("map options remain usable when the robot starts cleaning @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 });
  const room = { id: "room-bedroom", name: "Master Bedroom", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] };
  const activeHistory = structuredClone(history);
  activeHistory.run.target.id = room.id;
  const fixture = await installPanelFixture(page, { sceneRooms: [room], initialRobotStates: {
    "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
    "sensor.synthetic_current_room": currentRoom("Master Bedroom"),
    "sensor.synthetic_history": { state: "ready", attributes: activeHistory },
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().coherence)).toBe("current");
  await shell.locator(".robot-name").click();
  await shell.getByRole("button", { name: "Map display", exact: true }).click();
  const menu = shell.getByRole("menu", { name: "Map display" });
  await expect(menu).toBeVisible();
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);
    states["vacuum.synthetic"].state = "cleaning";
    element.hass = { ...element.hass, states };
  });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().activity)).toBe("cleaning");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Map zoom", exact: true }).click();
  await expect(shell.getByRole("dialog", { name: "Map zoom", exact: true })).toBeVisible();
});

test("timing projection reads the canonical entity and rejects ambiguous or stale ownership", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/room-timing-test.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async ({ history, timing }) => {
    const { HassAdapter } = await import("/room-timing-test.js");
    const adapter = new HassAdapter();
    const states = {
      "vacuum.robot": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.history": { state: "ready", attributes: history },
      "sensor.progress": timing,
    };
    const hass = { connected: true, user: { is_admin: true }, states };
    const read = () => adapter.project(hass, undefined, "synthetic-entry");
    const first = read();
    const same = read();
    const values = [];
    for (const value of ["0", "100", "unknown", "unavailable", "", "101", "-1", "1.5", "NaN", "Infinity"]) {
      states["sensor.progress"] = { ...timing, state: value };
      values.push(read().lastRun?.estimate?.percent ?? null);
    }
    const invalid = [];
    for (const fields of [{ matic_entry_id: "other" }, { run_id: "old" }, { room_id: "other" }, { room: "" }, { status: "suspended" }]) {
      states["sensor.progress"] = { ...timing, attributes: { ...timing.attributes, ...fields } };
      invalid.push(read().lastRun?.estimate ?? null);
    }
    states["sensor.progress"] = timing;
    states["sensor.duplicate"] = timing;
    const duplicate = read().lastRun?.estimate ?? null;
    delete states["sensor.duplicate"];
    states["sensor.progress"] = { ...timing, state: "36" };
    const changed = read();
    return { first: first.lastRun.estimate, same: first === same, values, invalid, duplicate,
      changed: changed !== first, percent: changed.lastRun.estimate.percent };
  }, { history, timing });
  expect(result).toEqual({ first: { roomId: "room-kitchen", room: "Kitchen", percent: 35 }, same: true,
    values: [0, 100, null, null, null, null, null, null, null, null], invalid: [null, null, null, null, null],
    duplicate: null, changed: true, percent: 36 });
});

test("an already-open Home Assistant page with old translations shows the new estimate and confirmed count", async ({ page }) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: [
    { id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  ], initialRobotStates: {
    "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
    "sensor.synthetic_current_room": currentRoom("Kitchen"),
    "sensor.synthetic_history": { state: "ready", attributes: oneRoomDone },
    "sensor.synthetic_progress": timing,
  } });
  await page.evaluate(() => {
    const panel = window.__panelFixture.createPanel();
    panel.hass = { ...panel.hass, localize: (key, values) => {
      if (key.endsWith(".v4_last_run_rooms")) return `${values.completed} of ${values.total} rooms completed`;
      if (key.endsWith(".v4_room_estimated_progress")) {
        if (!values?.room) return 'Translation [formats Error: MISSING_VALUE] The intl string context variable "room" was not provided';
        return `Estimated ${values.percent}% · ${values.room}`;
      }
      return key;
    } };
    document.body.append(panel);
  });
  const panel = page.locator(fixture.panelTag);
  await expect(panel.locator("matic-map-shell-v4 .now-detail")).toContainText("About 35% of this room");
  await expect(panel.locator("matic-map-shell-v4 .now-detail")).toContainText("1 of 3 rooms done");
});

for (const viewport of [{ width: 320, height: 700 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
  test(`Smart Stop explains its state and keeps the immediate override reachable at ${viewport.width}x${viewport.height} @mobile`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const activeHistory = structuredClone(history);
    Object.assign(activeHistory.run, { target: { kind: "room", id: "bedroom", name: "Master Bedroom" }, smart_stop_phase: "finishing_room" });
    const activeTiming = structuredClone(timing);
    Object.assign(activeTiming.attributes, { room_id: "bedroom", room: "Master Bedroom" });
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: [
      { id: "bedroom", name: "Master Bedroom", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] },
    ], initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
      "sensor.synthetic_current_room": currentRoom("Master Bedroom"),
      "sensor.synthetic_history": { state: "ready", attributes: activeHistory },
      "sensor.synthetic_progress": activeTiming,
    } });
    await page.evaluate((largeText) => {
      if (largeText) document.documentElement.style.fontSize = "20px";
      document.body.append(window.__panelFixture.createPanel());
    }, viewport.width === 320);
    const panel = page.locator(fixture.panelTag);
    const shell = panel.locator("matic-map-shell-v4");
    const status = shell.locator(".now-bar .now-copy");
    await expect(status.locator(".now-detail")).toContainText("Smart Stop · Docking next");
    if (viewport.width === 390) await shell.locator(".now-bar").screenshot({ path: test.info().outputPath("active-stop.png"), scale: "css", animations: "disabled" });
    await expect(status).toContainText("Master Bedroom");
    // The Now bar leads: it says what Smart Stop does, and Home why cleaning waits.
    await expect(status).toContainText("Finishing Master Bedroom");
    await expect(shell.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
    await expect(status.locator(".now-detail")).toContainText("About 35% of this room");
    expect(await status.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    const stop = shell.getByRole("button", { name: "Stop now and dock", exact: true });
    await expect(stop).toBeEnabled();
    const box = await stop.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    const sheet = shell.getByRole("complementary", { name: "Cleaning panel" });
    const collapse = sheet.getByRole("button", { name: "Collapse panel", exact: true });
    // On its side the phone has the panel beside the map, and nothing to collapse.
    if (viewport.width > viewport.height) await expect(collapse).toHaveCount(0);
    else {
      if (await collapse.isVisible()) await collapse.press("Enter");
      await expect(sheet).toHaveAttribute("data-detent", "peek");
    }
    await expect(status).toContainText("Finishing Master Bedroom");
    await expect(stop).toBeVisible();
    const collapsedStop = await stop.boundingBox();
    expect(collapsedStop.y).toBeGreaterThanOrEqual(0);
    expect(collapsedStop.y + collapsedStop.height).toBeLessThanOrEqual(viewport.height);
    await stop.click();
    const calls = await page.evaluate(() => window.__panelFixture.serviceCalls);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ domain: "matic_robot", service: "stop_intelligent_cleaning", data: { stop_now: true, expected_run_id: "partial-1" } });
  });
}

test("Smart Stop projection is bound to the active run and its phase", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/smart-stop-projection.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async (history) => {
    const { HassAdapter } = await import("/smart-stop-projection.js");
    const adapter = new HassAdapter();
    const run = { ...history.run, smart_stop_phase: "finishing_area", target: { kind: "area", id: "area-1", name: "Master Bathroom" } };
    const states = {
      "vacuum.robot": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.history": { state: "ready", attributes: { ...history, run } },
    };
    const hass = { connected: true, user: { is_admin: true }, states };
    const read = (fields) => {
      states["sensor.history"] = { state: "ready", attributes: { ...history, run: { ...run, ...fields } } };
      return adapter.project(hass, undefined, "synthetic-entry").smartStop;
    };
    return {
      area: read({}),
      ended: read({ outcome: "cancelled" }),
      verifying: read({ smart_stop_phase: "verifying_completion" }),
      verifyingRoom: read({ smart_stop_phase: "verifying_completion", target: history.run.target }),
      returning: read({ smart_stop_phase: "returning_to_dock", target: null }),
      unnamedArea: read({ target: null }),
      unsafeName: read({ smart_stop_phase: "finishing_room", target: { ...history.run.target, name: "Kitchen\u0007" } }),
      unknown: read({ smart_stop_phase: "unrecognized" }),
    };
  }, history);
  expect(result).toEqual({
    area: { runId: "partial-1", target: "Master Bathroom", kind: "area", phase: "finishing_area" },
    ended: null,
    verifying: { runId: "partial-1", target: "Master Bathroom", kind: "area", phase: "verifying_completion" },
    verifyingRoom: { runId: "partial-1", target: "Kitchen", kind: "room", phase: "verifying_completion" },
    returning: { runId: "partial-1", target: null, kind: "room", phase: "returning_to_dock" },
    unnamedArea: { runId: "partial-1", target: null, kind: "area", phase: "finishing_area" },
    unsafeName: { runId: "partial-1", target: null, kind: "room", phase: "finishing_room" },
    unknown: null,
  });
});

for (const smartStopEnabled of [false, true]) {
  test(`an active custom area stops according to stored policy and readback (${smartStopEnabled ? "on" : "off"})`, async ({ page }) => {
    await page.clock.install();
    const activeHistory = structuredClone(history);
    Object.assign(activeHistory.run, {
      target: { kind: "area", id: "entry-rug", name: "Entry rug" },
      smart_stop_enabled: smartStopEnabled,
    });
    const fixture = await installPanelFixture(page, { initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
      "sensor.synthetic_current_room": currentRoom("Entry rug"),
      "sensor.synthetic_history": { state: "ready", attributes: activeHistory },
    } });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    const shell = panel.locator("matic-map-shell-v4");
    await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
    const stop = smartStopEnabled
      ? shell.getByRole("button", { name: "Finish after this area", exact: true })
      : shell.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeEnabled();
    await expect(shell.locator(".now-copy")).not.toContainText("%");
    await stop.click();
    const calls = await page.evaluate(() => window.__panelFixture.serviceCalls);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      domain: "matic_robot",
      service: "stop_intelligent_cleaning",
      data: { include_unmanaged: true },
    });

    if (smartStopEnabled) {
      await panel.evaluate((element) => {
        const states = structuredClone(element.hass.states);
        states["sensor.synthetic_history"].attributes.run.smart_stop_phase = "finishing_area";
        element.hass = { ...element.hass, states };
      });
      await expect(shell.locator(".now-copy")).toContainText("Finishing Entry rug");
      await expect(shell.locator(".now-copy")).not.toContainText("%");
      await panel.evaluate((element) => {
        const states = structuredClone(element.hass.states);
        states["vacuum.synthetic"].state = "returning";
        Object.assign(states["sensor.synthetic_history"].attributes.run, {
          smart_stop_phase: "returning_to_dock",
          target: null,
        });
        element.hass = { ...element.hass, states };
      });
      await expect(shell.locator(".now-copy")).toContainText("Returning to the dock");
    }

    await panel.evaluate((element) => {
      const states = structuredClone(element.hass.states);
      states["vacuum.synthetic"].state = "docked";
      Object.assign(states["sensor.synthetic_history"].attributes.run, {
        outcome: "stopped_docked",
        smart_stop_phase: null,
        target: null,
      });
      element.hass = { ...element.hass, states };
    });
    await page.clock.fastForward(21_000);
    if (!smartStopEnabled) {
      // A cached docked frame lacks a report time. Require current readback.
      await expect(shell.locator(".now-title")).toHaveText("Command unconfirmed");
      await reportCurrentVacuum(panel);
      await shell.getByRole("button", { name: "Check robot status" }).click();
    }
    // The plan's own phase settled the other one, so it holds nothing.
    await expect(shell.locator(".now-title")).toHaveText("Docked");
    await expect(shell.locator(".now-copy")).not.toContainText("Finishing Entry rug");
  });
}

for (const mobile of [false, true]) test(`Smart Stop shows paused and return phases without hiding connection problems${mobile ? " @mobile" : ""}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const activeHistory = structuredClone(history);
  Object.assign(activeHistory.run, { target: { ...activeHistory.run.target, name: "Master Bedroom" }, smart_stop_phase: "finishing_room" });
  const fixture = await installPanelFixture(page, { initialRobotStates: {
    "vacuum.synthetic": { state: "paused", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
    "sensor.synthetic_history": { state: "ready", attributes: activeHistory },
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  await expect(shell.locator(".now-copy")).toContainText("Resume to finish, then dock.");
  await expect(shell.locator(".now-title")).toHaveText("Paused in Master Bedroom");
  await expect(shell.locator(".now-bar").getByRole("button", { name: "Resume" })).toBeEnabled();
  if (mobile) await shell.locator(".now-bar").screenshot({ path: test.info().outputPath("paused-stop.png"), scale: "css", animations: "disabled" });
  await expect(shell.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
  await expect(shell.getByRole("button", { name: "Stop now and dock", exact: true })).toBeEnabled();
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);
    // The vacuum can still report paused after the managed run advances.
    states["sensor.synthetic_history"].attributes.run.smart_stop_phase = "verifying_completion";
    element.hass = { ...element.hass, states };
  });
  await expect(shell.locator(".now-copy")).toContainText("Checking the result before docking");
  await expect(shell.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
  await expect(shell.getByRole("button", { name: "Stop now and dock", exact: true })).toHaveCount(0);
  await expect(shell.locator(".now-bar").getByRole("button", { name: "Resume" })).toHaveCount(0);
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);

    Object.assign(states["sensor.synthetic_history"].attributes.run, { smart_stop_phase: "returning_to_dock", target: null });
    element.hass = { ...element.hass, states };
  });
  await expect(shell.locator(".now-copy")).toContainText("Returning to the dock");
  if (mobile) await shell.locator(".now-bar").screenshot({ path: test.info().outputPath("returning-stop.png"), scale: "css", animations: "disabled" });
  await expect(shell.locator('[data-launcher="rooms"]')).toHaveCount(0);
  await expect(shell.getByRole("button", { name: "Stop now and dock", exact: true })).toHaveCount(0);
  await expect(shell.locator(".now-bar").getByRole("button", { name: "Resume" })).toHaveCount(0);
  await panel.evaluate((element) => { element.hass = { ...element.hass, connected: false }; });
  await expect(shell.locator(".now-copy")).toContainText("Reconnecting to Home Assistant");
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);
    states["vacuum.synthetic"].state = "returning";
    element.hass = { ...element.hass, connected: true, states };
  });
  await expect(shell.locator(".now-title")).toHaveText("Returning to the dock");
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);
    states["vacuum.synthetic"].state = "docked";
    Object.assign(states["sensor.synthetic_history"].attributes.run, { outcome: "stopped_docked", smart_stop_phase: null });
    element.hass = { ...element.hass, states };
  });
  await expect(shell.locator(".now-title")).toHaveText("Docked");
  if (mobile) await shell.locator(".now-bar").screenshot({ path: test.info().outputPath("recovered.png"), scale: "css", animations: "disabled" });
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
  for (const fontSize of [16, 20]) {
    test(`canonical room estimate and Stop fit ${viewport.width}x${viewport.height} with ${fontSize}px host font`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: [
        { id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] },
      ], initialRobotStates: {
        "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
        "sensor.synthetic_current_room": currentRoom("The Kitchen"),
        "sensor.synthetic_history": { state: "ready", attributes: oneRoomDone },
        "sensor.synthetic_progress": timing,
      } });
      await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}px`; document.body.append(window.__panelFixture.createPanel()); }, fontSize);
      const panel = page.locator(fixture.panelTag);
      const shell = panel.locator("matic-map-shell-v4");
      await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
      // The estimate is part of the Now bar's detail line.
      const estimate = shell.locator(".now-detail", { hasText: "About " });
      await expect(estimate).toContainText("About 35% of this room");
      expect(await estimate.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      const stop = shell.getByRole("button", { name: "Stop cleaning", exact: true });
      await expect(stop).toBeVisible();
      const box = await stop.boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      const estimateBox = await estimate.boundingBox();
      expect(estimateBox.height).toBeGreaterThan(0);
      expect(estimateBox.y + estimateBox.height).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: testInfo.outputPath("current-room-estimate.png") });
      const update = (fields) => panel.evaluate((element, fields) => {
        const states = structuredClone(element.hass.states);
        if (fields.percent !== undefined) states["sensor.synthetic_progress"].state = fields.percent;
        if (fields.room !== undefined) states["sensor.synthetic_current_room"].state = fields.room;
        if (fields.activity) states["vacuum.synthetic"].state = fields.activity;
        if (fields.target !== undefined) states["sensor.synthetic_history"].attributes.run.target = fields.target;
        element.hass = { ...element.hass, states };
      }, fields);
      await update({ percent: "100" });
      await expect(estimate).toHaveCount(0);
      await expect(shell.locator(".now-copy")).toContainText("1 of 3 rooms done");
      await expect(stop).toBeVisible();
      await shell.getByRole("button", { name: "Full map", exact: true }).click();
      await expect(shell.locator(".now-pill .now-detail")).not.toContainText("100%");
      await expect(stop).toBeVisible();
      await shell.getByRole("button", { name: "Exit full map", exact: true }).click();
      await update({ room: "Study" });
      await expect(estimate).toHaveCount(0);
      await update({ room: "Kitchen", percent: "unknown" });
      await expect(estimate).toHaveCount(0);
      await update({ percent: "35", target: null });
      await expect(estimate).toHaveCount(0);
      await update({ target: history.run.target, activity: "paused" });
      await expect(estimate).toHaveCount(0);
    });
  }
}

test("packaged cleaning status stays on overall progress across room boundaries and map checks @safety", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0,0],[1,0],[1,1],[0,1]] }],
    initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.synthetic_current_room": currentRoom("Kitchen"),
      "sensor.synthetic_history": { state: "ready", attributes: { ...history, run: {
        ...history.run, room_count: 8, completed_room_count: 2,
      } } },
      "sensor.synthetic_progress": timing,
      ...Object.fromEntries([["run_progress", "55", "%"], ["time_remaining", "44", "min"], ["cleaning_phase", "edges"]]
        .map(([metric, state, unit]) => ["sensor.synthetic_" + metric, { state, attributes: {
          matic_entry_id: "synthetic-entry", matic_metric: metric, unit_of_measurement: unit,
        } }])),
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  const detail = shell.locator(".now-bar .now-detail");
  const title = shell.locator(".now-bar .now-title");
  await expect(title).toHaveText("Cleaning Kitchen");
  await expect(detail).toHaveText("2 of 8 rooms done · Edges · 55% overall · about 44 min left");
  for (const area of ["Hallway", "Kitchen"]) {
    await panel.evaluate((el, area) => {
      const states = structuredClone(el.hass.states);
      states["sensor.synthetic_current_room"].state = area;
      const estimate = states["sensor.synthetic_progress"];
      estimate.state = "100";
      estimate.attributes.estimated_percent = 100;
      el.hass = { ...el.hass, states };
    }, area);
    // Off the mapped rooms, the pass under way is the title.
    await expect(title).toHaveText(area === "Kitchen" ? "Cleaning Kitchen" : "Cleaning edges");
    await expect(detail).toHaveText(`2 of 8 rooms done${area === "Kitchen" ? " · Edges" : ""} · 55% overall · about 44 min left`);
  }
  // Hold the map check in a second packaged shell so a fixture poll cannot
  // replace it with a fresh map between assertions.
  await shell.evaluate(el => {
    const verifying = document.createElement(el.localName);
    verifying.id = "checking-map";
    verifying.state = { ...el.state, coherence: "verifying" };
    document.body.append(verifying);
  });
  const checking = page.locator("#checking-map .now-bar");
  await expect(checking.locator(".now-title")).toHaveText("Cleaning edges");
  await expect(checking.locator(".now-detail")).toHaveText("2 of 8 rooms done · 55% overall · about 44 min left");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("packaged status drops stale or partial estimates and recovers on a fresh reading @safety", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0,0],[1,0],[1,1],[0,1]] }],
    initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.synthetic_current_room": currentRoom("Kitchen"),
      "sensor.synthetic_history": { state: "ready", attributes: oneRoomDone },
      "sensor.synthetic_progress": timing,
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const detail = panel.locator(".now-bar .now-detail");
  const meter = panel.getByRole("progressbar", { name: "Run progress" });
  const base = "1 of 3 rooms done";
  await expect(detail).toHaveText(base + " · About 35% of this room");
  const update = (percent, minutes, age, clock = "last_updated") => panel.evaluate((el, params) => {
    const [percent, minutes, age, clock] = params;
    const states = structuredClone(el.hass.states);
    states["sensor.synthetic_progress"].last_updated = new Date(Date.now() - 120000).toISOString();
    for (const [key, state, unit] of [["run_progress", percent, "%"], ["time_remaining", minutes, "min"]]) {
      states["sensor." + key] = { state, attributes: { matic_entry_id: "synthetic-entry", matic_metric: key, unit_of_measurement: unit },
        last_updated: new Date(Date.now() - 120000).toISOString(), [clock]: new Date(Date.now() - age).toISOString() };
    }
    el.hass = { ...el.hass, states };
  }, [percent, minutes, age, clock]);
  await update("55", "44", 120000);
  await expect(detail).toHaveText(base);
  for (const [percent, minutes, age] of [["", "44", 0], ["55", "", 0], ["100", "44", 0], ["55", "0", 0], ["55", "44", -60000]]) {
    await update("55", "44", 0, "last_reported");
    await expect(detail).toHaveText(base + " · 55% overall · about 44 min left");
    await expect(meter).toHaveAttribute("value", "55");
    await update(percent, minutes, age);
    await expect(detail).toHaveText(base);
    await expect(meter).toHaveCount(0);
  }
  await update("56", "43", 0);
  await expect(detail).toHaveText(base + " · 56% overall · about 43 min left");
});
