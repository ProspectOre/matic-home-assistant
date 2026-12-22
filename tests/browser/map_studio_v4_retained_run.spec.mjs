import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const HISTORY_PAYLOAD = JSON.parse(readFileSync(new URL("./fixtures/matic_cleaning_history.json", import.meta.url), "utf8"));
const ACTIVE_HISTORY_PAYLOAD = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));

const HARNESS = "/retained-run-test.js";
const PARTIAL = /Last clean from Home Assistant · Didn't finish · 1 of 3 rooms done/;

test("retained outcomes are entry-scoped, invalidate on outcome-only changes, reject malformed records and keep a running run", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `
    export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";
    export { WorkspaceStore, reduceWorkspace, initialWorkspaceState } from "./frontend/map-studio-v4/state";
  `, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route(`**${HARNESS}`, route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async (url) => {
    const { HassAdapter, WorkspaceStore, initialWorkspaceState } = await import(url);
    const adapter = new HassAdapter();
    const run = (overrides = {}) => ({ run_id: "run-1", outcome: "failed", room_count: 4, completed_room_count: 2,
      target: null, smart_stop_phase: null, ...overrides });
    const states = {
      "vacuum.one": { state: "docked", attributes: { matic_entry_id: "one" } },
      "vacuum.two": { state: "docked", attributes: { matic_entry_id: "two" } },
      "sensor.one_history": { state: "ready", attributes: { matic_entry_id: "one", plans: {}, run: run() } },
      "sensor.two_history": { state: "ready", attributes: { matic_entry_id: "two", plans: {}, run: run({ run_id: "other", outcome: "unverified", completed_room_count: 1 }) } },
    };
    const hass = { connected: true, user: { is_admin: true }, states };
    const first = adapter.project(hass, undefined, "one");
    const second = adapter.project(hass, undefined, "two");
    states["sensor.one_history"].attributes.run = run({ completed_room_count: 3 });
    const updated = adapter.project(hass, undefined, "one");
    const unchanged = adapter.project(hass, undefined, "one");
    states["sensor.one_history"].attributes.run = run({ outcome: "running" });
    const running = adapter.project(hass, undefined, "one");
    states["sensor.one_history"].attributes.run = run({ run_id: "bad/id" });
    const malformed = adapter.project(hass, undefined, "one");
    const invalidCounts = [];
    for (const fields of [{ room_count: -1 }, { room_count: 1.5 }, { completed_room_count: 5 },
      { completed_room_count: "2" }, { room_count: Number.MAX_SAFE_INTEGER + 1 }]) {
      states["sensor.one_history"].attributes.run = run(fields);
      invalidCounts.push(adapter.project(hass, undefined, "one").lastRun);
    }
    const terminalOutcomes = {};
    for (const outcome of ["failed", "stopped_docked", "cancelled", "unverified", "completed", "recharge_suspended", "running"]) {
      states["sensor.one_history"].attributes.run = run({ outcome });
      terminalOutcomes[outcome] = adapter.project(hass, undefined, "one").lastRun?.outcome ?? null;
    }
    states["vacuum.one"].state = "paused";
    states["sensor.one_history"].attributes.run = run({ outcome: "stopped_docked" });
    const stalePause = adapter.project(hass, undefined, "one").lastRun?.outcome;
    states["vacuum.one"].state = "docked";
    const activeResults = [];
    for (const fields of [{ target: false }, { target: [] }, { target: {} }, { target: "run-1" },
      { target: { kind: "dock", id: "kitchen" } }, { target: { kind: "room", id: 7 } },
      { target: { kind: "room", id: "kitchen", name: null } }, { smart_stop_phase: "returning_to_dock" },
      { smart_stop_phase: "unrecognized" }]) {
      states["sensor.one_history"].attributes.run = run({ outcome: "running", ...fields });
      activeResults.push(adapter.project(hass, undefined, "one").lastRun);
    }
    states["sensor.one_history"].attributes.run = run({ outcome: "running", room_count: 0, completed_room_count: 0,
      target: { kind: "area", id: "rug", name: "Rug" } });
    const areaOnly = adapter.project(hass, undefined, "one").lastRun;
    const store = new WorkspaceStore(initialWorkspaceState());
    return { first: first.lastRun, second: second.lastRun, changedIdentity: updated !== first,
      updated: updated.lastRun, unchangedIdentity: unchanged === updated, running: running.lastRun, malformed: malformed.lastRun,
      reduced: store.value.lastRun, invalidCounts, terminalOutcomes, stalePause, activeResults, areaOnly };
  }, HARNESS);
  expect(result).toEqual({
    first: { runId: "run-1", outcome: "partial", completedRoomCount: 2, roomCount: 4 },
    second: { runId: "other", outcome: "unverified", completedRoomCount: 1, roomCount: 4 },
    changedIdentity: true,
    updated: { runId: "run-1", outcome: "partial", completedRoomCount: 3, roomCount: 4 },
    unchangedIdentity: true,
    running: { runId: "run-1", outcome: "running", completedRoomCount: 2, roomCount: 4 },
    malformed: null,
    reduced: null,
    invalidCounts: [null, null, null, null, null],
    stalePause: "partial",
    terminalOutcomes: { failed: "partial", stopped_docked: null, cancelled: "partial", unverified: "unverified", completed: null, recharge_suspended: "partial", running: "running" },
    // A malformed target or phase is dropped; the running run still shows.
    activeResults: Array.from({ length: 9 }, (_, index) => ({
      runId: "run-1", outcome: "running", completedRoomCount: 2, roomCount: 4,
      ...(index === 6 ? { target: { kind: "room", id: "kitchen", name: null } } : {}),
    })),
    areaOnly: null,
  });
});

for (const narrow of [false, true]) {
  test(`verified room counts update only for the selected active run${narrow ? " in a narrow panel" : ""}`, async ({ page }) => {
    if (narrow) await page.setViewportSize({ width: 390, height: 844 });
    const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: [
      { id: "kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] },
    ], initialRobotStates: {
      "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
      "sensor.synthetic_current_room": { state: "unknown", attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
      "sensor.synthetic_cleaning_history": { state: "ready", attributes: ACTIVE_HISTORY_PAYLOAD },
    } });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    const shell = panel.locator("matic-map-shell-v4");
    // The Now bar is the same on a phone and a desk.
    const expectStatus = async (title, detail) => {
      await expect(shell.locator(".now-title")).toHaveText(title);
      if (detail) await expect(shell.locator(".now-detail")).toHaveText(detail);
    };
    // No room is confirmed during the first mission, so there is no count yet.
    await expectStatus("Cleaning");
    await expect(shell.locator(".now-detail")).toHaveCount(0);
    await expect(shell.getByRole("button", { name: "Stop cleaning", exact: true })).toBeVisible();
    const update = (fields) => page.evaluate((fields) => {
      const panel = document.querySelector(window.__panelFixture.panelTag);
      const states = structuredClone(panel.hass.states);
      Object.assign(states["sensor.synthetic_cleaning_history"].attributes.run, fields.run ?? {});
      if (fields.activity) states["vacuum.synthetic"].state = fields.activity;
      if (Object.hasOwn(fields, "currentArea")) states["sensor.synthetic_current_room"].state = fields.currentArea ?? "unknown";
      panel.hass = { ...panel.hass, states };
    }, fields);
    await update({ run: { completed_room_count: 1 } });
    await expectStatus("Cleaning", "1 of 3 rooms done");
    // Between rooms the run has no target and stays shown.
    await update({ run: { target: null } });
    await expectStatus("Cleaning", "1 of 3 rooms done");
    await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().lastRun?.outcome)).toBe("running");
    await update({ run: { run_id: "replacement", completed_room_count: 2, target: ACTIVE_HISTORY_PAYLOAD.run.target } });
    await expectStatus("Cleaning", "2 of 3 rooms done");
    await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
    await update({ currentArea: "Kitchen" });
    await expectStatus("Cleaning", "2 of 3 rooms done · In Kitchen");
    await update({ activity: "docked", currentArea: null });
    await expectStatus("Docked", "70% battery");
    await update({ activity: "cleaning", run: { outcome: "failed", target: null } });
    await expectStatus("Cleaning", "70% battery");
    await update({ activity: "docked", run: { outcome: "completed", completed_room_count: 3 } });
    await expectStatus("Docked", "70% battery");
  });
}

test("selected robot changes its retained outcome without another HA state update @household", async ({ page }) => {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialRobotStates: {
    "vacuum.one": { state: "docked", attributes: { matic_entry_id: "synthetic-entry", friendly_name: "One" } },
    "vacuum.two": { state: "docked", attributes: { matic_entry_id: "other-entry", friendly_name: "Two" } },
    "sensor.one_history": { state: "ready", attributes: { matic_entry_id: "synthetic-entry", plans: {}, run: {
      run_id: "one-run", outcome: "failed", room_count: 3, completed_room_count: 1, target: null, smart_stop_phase: null,
    } } },
    "sensor.two_history": { state: "ready", attributes: { matic_entry_id: "other-entry", plans: {}, run: {
      run_id: "two-run", outcome: "unverified", room_count: 4, completed_room_count: 2, target: null, smart_stop_phase: null,
    } } },
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().lastRun?.runId)).toBe("one-run");
  const changed = await panel.evaluate(element => {
    element.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
      bubbles: true, composed: true, detail: { type: "select-entry", entryId: "other-entry" },
    }));
    const state = element.getWorkspaceSnapshot();
    return { entry: state.selection.entryId, lastRun: state.lastRun };
  });
  expect(changed).toEqual({ entry: "other-entry", lastRun: {
    runId: "two-run", outcome: "unverified", completedRoomCount: 2, roomCount: 4,
  } });
});

test("a retained result preserves current map warning and active-run priority and omits zero-room counts", async ({ page }) => {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
  // The copied state never updates, so copy it only once the map and Home's optional parts have loaded.
  await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().optionalUiReady)).toBe(true);
  await panel.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    // This case checks presentation priority. Retire the live workspace so a
    // delayed catalog update cannot replace the state under assertion.
    element.remove();
    const shell = document.createElement("matic-map-shell-v4");
    shell.id = "retained-result-shell";
    shell.state = { ...state, activity: "docked", coherence: "degraded",
      lastRun: { runId: "area-run", outcome: "unverified", completedRoomCount: 0, roomCount: 0 } };
    document.body.append(shell);
  });
  const shell = page.locator("#retained-result-shell");
  await expect(shell.locator(".now-title")).toHaveText("Map is read-only");
  await shell.evaluate(element => element.state = { ...element.state, coherence: "current" });
  await expect(shell.locator(".now-title")).toHaveText("Docked");
  await expect(shell.locator(".last-clean")).toHaveText(/^\s*Last clean from Home Assistant · Result not reported\s*$/);
  await shell.evaluate(element => {
    const state = element.state;
    element.state = { ...state, resources: { ...state.resources, entry: { ...state.resources.entry, planRunning: true } } };
  });
  await expect(shell.locator(".now-title")).toHaveText("Run in progress");
});

test("comparison keeps active robot status visible in the packaged shell", async ({ page }) => {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
  await panel.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    element.remove();
    const shell = document.createElement("matic-map-shell-v4");
    shell.id = "comparison-status-shell";
    shell.state = { ...state, comparisonActive: true, dataMode: "history", activity: "cleaning",
      lastRun: { runId: "run-1", outcome: "running", completedRoomCount: 1, roomCount: 3 } };
    document.body.append(shell);
  });
  const shell = page.locator("#comparison-status-shell");
  await expect(shell.locator(".now-title")).toHaveText("Cleaning");
  await expect(shell.locator(".now-detail")).toHaveText("1 of 3 rooms done");
  for (const [activity, title] of [["paused", "Paused"], ["returning", "Returning to the dock"], ["recharging", "Charging to resume"]]) {
    await shell.evaluate((element, activity) => element.state = { ...element.state, activity }, activity);
    await expect(shell.locator(".now-title")).toHaveText(title);
  }
  await shell.evaluate(element => element.state = { ...element.state, activity: "idle" });
  await expect(shell.locator(".now-title")).toHaveText("Comparing saved maps");
});

test("Home panel keeps a partial result after dock and refresh, hides it for a new run and successful completion", async ({ page }) => {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialRobotStates: {
    "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } },
    "sensor.synthetic_cleaning_history": { state: "ready", attributes: HISTORY_PAYLOAD },
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  await expect(shell.locator(".now-title")).toHaveText("Docked");
  await expect(shell.locator(".last-clean")).toHaveText(PARTIAL);
  await page.reload();
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const refreshed = page.locator(fixture.panelTag).locator("matic-map-shell-v4");
  await expect(refreshed.locator(".last-clean")).toHaveText(PARTIAL);
  await page.evaluate(() => {
    const panel = document.querySelector(window.__panelFixture.panelTag);
    const states = structuredClone(panel.hass.states);
    states["sensor.synthetic_cleaning_history"].attributes.run = {
      run_id: "partial-2", outcome: "running", room_count: 3, completed_room_count: 0,
      target: { kind: "room", id: "room-kitchen", name: "Kitchen" }, smart_stop_phase: null,
    };
    panel.hass = { ...panel.hass, states };
  });
  await expect(refreshed.locator(".last-clean")).not.toHaveText(PARTIAL);
  await page.evaluate(() => {
    const panel = document.querySelector(window.__panelFixture.panelTag);
    const states = structuredClone(panel.hass.states);
    states["sensor.synthetic_cleaning_history"].attributes.run = {
      run_id: "completed-3", outcome: "completed", room_count: 3, completed_room_count: 3, target: null, smart_stop_phase: null,
    };
    panel.hass = { ...panel.hass, states };
  });
  await expect(refreshed.locator(".last-clean")).toBeVisible();
  await expect(refreshed.locator(".last-clean")).not.toHaveText(PARTIAL);
});

test("low-charge suspension stays visible when settled and yields to live charging or cleaning", async ({ page }) => {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const history = structuredClone(HISTORY_PAYLOAD);
  history.run.outcome = "recharge_suspended";
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialRobotStates: {
    "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } },
    "sensor.synthetic_cleaning_history": { state: "ready", attributes: history },
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const status = page.locator(fixture.panelTag).locator(".now-copy");
  const lastClean = page.locator(fixture.panelTag).locator(".last-clean");
  const updateActivity = (state, recharging = false) => page.evaluate(({ state, recharging }) => {
    const panel = document.querySelector(window.__panelFixture.panelTag);
    const states = structuredClone(panel.hass.states);
    states["vacuum.synthetic"].state = state;
    states["vacuum.synthetic"].attributes.recharge_and_resume = recharging;
    panel.hass = { ...panel.hass, states };
  }, { state, recharging });
  await expect(status.locator(".now-title")).toHaveText("Docked");
  await expect(lastClean).toHaveText(PARTIAL);
  await updateActivity("idle");
  await expect(lastClean).toHaveText(PARTIAL);
  await updateActivity("docked", true);
  await expect(status.locator(".now-title")).toHaveText("Charging to resume");
  await updateActivity("cleaning");
  await expect(lastClean).toHaveCount(0);
  await updateActivity("docked");
  await expect(lastClean).toHaveText(PARTIAL);
});

for (const narrow of [false, true]) {
  test(`a running run between rooms keeps its confirmed count${narrow ? " in a narrow panel" : ""}`, async ({ page }) => {
    if (narrow) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(async (narrow) => {
      await import("/map_studio_v4-review/review.js");
      const gallery = document.createElement("matic-map-studio-gallery-v0-4-0");
      Object.assign(gallery, { controls: false, scenario: "cleaning-between-rooms", narrow });
      document.body.append(gallery);
    }, narrow);
    const shell = page.locator("matic-map-studio-gallery-v0-4-0 matic-map-shell-v4");
    // No room is current; the run's progress still shows.
    await expect(shell.locator(".now-title")).toHaveText("Cleaning");
    await expect(shell.locator(".now-detail")).toHaveText("1 of 3 rooms done");
  });
}
