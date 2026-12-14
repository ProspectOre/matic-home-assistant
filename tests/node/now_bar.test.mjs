import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export { selectNowActions } from "./now-bar"; export { statusCopy } from "./shell-presentation"; export { createGalleryState } from "../map-studio-v4-review/gallery-state"; export { selectPrimaryAction } from "./workflow-actions";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { selectNowActions, statusCopy, createGalleryState, selectPrimaryAction } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const ready = createGalleryState("ready");
const host = (fields) => ({ ...ready, host: { ...ready.host, ...fields } });
// A disabled button keeps its place; it reads as "id (disabled)" here.
const offered = (state) => selectNowActions(state).map(({ id, enabled }) => (enabled ? id : `${id} (disabled)`));

test("selectNowActions follows the Now bar table", () => {
  // One row per robot state in docs/redesign/structure.md.
  const rows = [
    ["docked, idle", { ...ready, activity: "docked" }, []],
    ["cleaning", { ...ready, activity: "cleaning" }, ["pause", "stop"]],
    ["paused", { ...ready, activity: "paused" }, ["resume", "stop"]],
    ["returning", { ...ready, activity: "returning" }, ["stop"]],
    // The panel has no Repair to open, so a problem offers nothing.
    ["problem", { ...ready, activity: "problem" }, []],
    ["offline", { ...host({ robotConnected: false }), activity: "cleaning" }, []],
    ["Smart Stop pending", { ...ready, activity: "cleaning", smartStop: { runId: "run-1", target: "Kitchen", kind: "room", phase: "finishing_room" } }, ["stop-now"]],
    ["no access", { ...host({ administrator: false }), activity: "cleaning" }, []],
  ];
  for (const [name, state, actions] of rows) assert.deepEqual(offered(state), actions, name);
});

test("pending commands preserve focus and Smart Stop hides actions once ending", () => {
  // Once Smart Stop is checking completion or docking, there is no further stop action.
  for (const phase of ["verifying_completion", "returning_to_dock"]) {
    assert.deepEqual(offered({ ...ready, activity: "cleaning", smartStop: { runId: "run-1", target: null, kind: "room", phase } }), [], phase);
  }
  // Stop stays one tap away while a start is in flight.
  assert.deepEqual(offered({ ...ready, activity: "docked", command: "starting" }), ["stop"]);
  // A Pause or Resume in flight keeps its button, so focus stays on it.
  assert.deepEqual(offered({ ...ready, activity: "cleaning", command: "starting" }), ["pause (disabled)", "stop"]);
  assert.deepEqual(offered({ ...ready, activity: "paused", command: "starting" }), ["resume (disabled)", "stop"]);
  // While a Stop settles, Stop waits and Pause and Resume are gone; once the
  // robot reports stopping, nothing is left to press.
  assert.deepEqual(offered({ ...ready, activity: "cleaning", command: "settling" }), ["stop (disabled)"]);
  assert.deepEqual(offered({ ...ready, activity: "stopping" }), []);
});

test("pausing a plan run keeps the plan, and a run that ended offers no Resume", () => {
  const running = { runId: "run-1", outcome: "running", completedRoomCount: 1, roomCount: 3 };
  const paused = { ...createGalleryState("paused"), currentArea: "Kitchen", lastRun: running, heldRunId: "run-1" };
  assert.equal(statusCopy(paused).title, "Paused in Kitchen");
  assert.deepEqual(offered(paused), ["resume", "stop"]);
  // The hold outlasted the plan's completion timeout: the run is over.
  const ended = { ...paused, lastRun: { ...running, outcome: "partial" } };
  assert.equal(statusCopy(ended).title, "Last run did not finish");
  assert.equal(statusCopy(ended).detail, "1 of 3 rooms done");
  assert.deepEqual(offered(ended), ["stop"]);
  // A pause the panel never saw inside a plan run keeps Resume.
  assert.deepEqual(offered({ ...ended, heldRunId: null }), ["resume", "stop"]);
  // Only the held run's own ending counts: another robot's last run, or no
  // run read yet, leaves Resume in place.
  assert.deepEqual(offered({ ...paused, lastRun: { ...running, runId: "run-2", outcome: "completed" } }), ["resume", "stop"], "robot switch");
  assert.deepEqual(offered({ ...paused, lastRun: null }), ["resume", "stop"], "no last run");
});

test("a catalog write in flight leaves Stop, Pause and Resume free", () => {
  // Plan Save and area Name and save hold the command as pending for up to 20 s.
  assert.deepEqual(offered({ ...ready, activity: "cleaning", command: "pending", pendingAction: "save-plan" }), ["pause", "stop"]);
  assert.deepEqual(offered({ ...ready, activity: "paused", command: "pending", pendingAction: "save-plan" }), ["resume", "stop"]);
});

test("Resume needs no current map, as Pause needs none", () => {
  // vacuum.send_command resume sends the robot its own Resume (vacuum.py).
  for (const scenario of ["history", "full-map-locating", "map-limited"]) {
    const saved = { ...createGalleryState(scenario), activity: "paused" };
    assert.deepEqual(offered(saved), ["resume", "stop"], scenario);
  }
  // A Stop still settling takes Resume away.
  assert.deepEqual(offered({ ...ready, activity: "paused", resources: { ...ready.resources, entry: { ...ready.resources.entry, stopSettlePending: true } } }), ["stop"]);
});

test("a screen held by a clean says to stop it, even while a write is in flight", () => {
  const area = createGalleryState("area-review-saved");
  for (const activity of ["cleaning", "paused"]) {
    for (const command of ["idle", "pending", "starting"]) {
      const action = selectPrimaryAction({ ...area, activity, command });
      assert.equal(action.id, "run-area");
      assert.equal(action.enabled, false);
      assert.equal(action.reason, "Stop the current clean first.", `${activity} ${command}`);
    }
  }
  // A Stop in flight takes the button away while the robot stops.
  assert.deepEqual(selectPrimaryAction({ ...area, activity: "cleaning", command: "settling" }), { id: "stopping", enabled: false });
});

test("a running plan counts the rooms left from the queue until rooms are confirmed", () => {
  const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 8 };
  const step = (id, kind = "room") => ({ kind, id, name: id, position: "waiting", source: "robot", cleaningMode: null, coverageSetting: null });
  const cleaning = (queue) => ({ ...ready, activity: "cleaning", lastRun: run, resources: { ...ready.resources,
    queue: { ...ready.resources.queue, value: queue && { entryId: ready.selection.entryId, runId: "run-1", source: "robot",
      observedAt: 1, currentRoomId: "office", steps: [], areas: [], ...queue } } } });
  const steps = [step("office"), step("bedroom"), step("bath"), step("bath"), step("rug", "area")];
  assert.match(statusCopy(cleaning({ steps })).detail, /^3 of 8 rooms left/u);
  assert.match(statusCopy(cleaning({ steps, source: "executor" })).detail, /^3 of 8 rooms left/u);
  const dining = { ...cleaning({ steps: Array.from({ length: 8 }, (_, i) => step(String(i))) }),
    currentArea: "Dining Room", lastRun: { ...run, estimate: { room: "Dining Room", roomId: "dining", percent: 100 } } };
  assert.match(statusCopy(dining).detail, /8 of 8 rooms left/u);
  assert.equal(statusCopy(dining).estimate, undefined);
  const kitchen = { ...dining, ...cleaning({ steps }), lastRun: dining.lastRun, currentArea: "Kitchen",
    robotRun: { percent: 17, remainingSeconds: 4800 } };
  assert.match(statusCopy(kitchen).detail, /3 of 8 rooms left/u);
  assert.equal(statusCopy(kitchen).estimate, "17% overall · about 80 min left");
  assert.equal(statusCopy({ ...kitchen, robotRun: { percent: 100, remainingSeconds: 0 } }).estimate, undefined);
  // Anything less than this run's own queue falls back to the confirmed
  // count, which says nothing until a room is confirmed.
  for (const queue of [null, { steps, runId: "run-2" }, { steps, entryId: "other" }, { steps, source: "current_room" },
    { steps: [] }, { steps: Array.from({ length: 9 }, (_, index) => step(`room-${index}`)) }]) {
    const state = cleaning(queue);
    assert.doesNotMatch(statusCopy(state).detail, /rooms/u);
    assert.match(statusCopy({ ...state, lastRun: { ...run, completedRoomCount: 2 } }).detail, /^2 of 8 rooms done/u);
  }
});
