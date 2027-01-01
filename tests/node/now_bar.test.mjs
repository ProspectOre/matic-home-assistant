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
  // Check the available actions for each state (docs/map.md#now-bar).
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
  assert.equal(statusCopy(ended).title, "In Kitchen");
  assert.equal(statusCopy(ended).detail, "92% battery");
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
  // Photos, on the way or parked for one, are no clean to stop.
  for (const activity of ["idle", "returning"]) {
    const { enabled, reason } = selectPrimaryAction({ ...area, activity, goingTo: "photo" });
    assert.deepEqual({ enabled, reason }, { enabled: false, reason: "Waiting for the robot to finish what it's doing." }, activity);
  }
  // A Stop in flight takes the button away while the robot stops.
  assert.deepEqual(selectPrimaryAction({ ...area, activity: "cleaning", command: "settling" }), { id: "stopping", enabled: false });
});

test("queue prefixes, duplicates and transit rooms never imply completed work", () => {
  const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 8 };
  const step = (id, kind = "room") => ({ kind, id, name: id, position: "waiting", source: "robot", cleaningMode: null, coverageSetting: null });
  const cleaning = (queue) => ({ ...ready, activity: "cleaning", lastRun: run, resources: { ...ready.resources,
    queue: { ...ready.resources.queue, value: queue && { entryId: ready.selection.entryId, runId: "run-1", source: "robot",
      observedAt: 1, currentRoomId: "office", steps: [], areas: [], past: [], ...queue } } } });
  const steps = [step("office"), step("bedroom"), step("bath"), step("bath"), step("rug", "area")];
  for (const source of ["robot", "executor"]) {
    for (const length of [2, 7, 5, 8, 1, 3]) {
      const state = cleaning({ source, steps: Array.from({ length }, (_, i) => step(String(i))) });
      assert.doesNotMatch(statusCopy(state).detail, /rooms/u);
      assert.match(statusCopy({ ...state, lastRun: { ...run, completedRoomCount: 2 } }).detail, /^2 of 8 rooms done/u);
    }
  }
  const dining = { ...cleaning({ steps: Array.from({ length: 8 }, (_, i) => step(String(i))) }),
    currentArea: "Dining Room", lastRun: { ...run, estimate: { room: "Dining Room", roomId: "dining", percent: 100 } } };
  assert.doesNotMatch(statusCopy(dining).detail, /rooms left/u);
  assert.equal(statusCopy(dining).estimate, undefined);
  const kitchen = { ...dining, ...cleaning({ steps }), lastRun: dining.lastRun, currentArea: "Kitchen",
    robotRun: { percent: 17, remainingSeconds: 4800 } };
  assert.doesNotMatch(statusCopy(kitchen).detail, /rooms left/u);
  assert.equal(statusCopy(kitchen).estimate, "17% overall · about 80 min left");
  assert.equal(statusCopy({ ...kitchen, robotRun: { percent: 100, remainingSeconds: 0 } }).estimate, undefined);
  // The robot is in the kitchen, which the queue it reports does not hold: it
  // only crosses it, so the title does not say it is being cleaned.
  assert.equal(statusCopy(kitchen).title, "Cleaning");
  assert.equal(statusCopy(kitchen).detail, "In Kitchen");
  const inKitchen = { ...step("kitchen"), name: "Kitchen", position: "current" };
  assert.equal(statusCopy({ ...kitchen, ...cleaning({ source: "unavailable", steps: [] }), currentArea: "Kitchen" }).title, "Cleaning");
  // With no queue to go by, the room the robot reports is all there is.
  assert.equal(statusCopy({ ...kitchen, ...cleaning(null), currentArea: "Kitchen" }).title, "Cleaning Kitchen");
  const active = { ...kitchen, ...cleaning({ steps: [inKitchen] }), currentArea: "Kitchen", robotRun: { phase: "edges", percent: 55, remainingSeconds: 2640 } };
  for (const coherence of ["current", "verifying", "booting", "current"]) {
    for (const percent of [44, 100]) {
      const status = statusCopy({ ...active, coherence,
        lastRun: { ...run, estimate: { room: "Kitchen", roomId: "kitchen", percent } } });
      // The title names the room only while the map confirms where the robot is.
      assert.equal(status.title, coherence === "current" ? "Cleaning Kitchen" : "Cleaning");
      assert.equal(status.estimate, "55% overall · about 44 min left");
      if (coherence !== "current") assert.doesNotMatch(status.detail, /Kitchen/u);
    }
  }
  for (const queue of [null, { steps }, { steps: [step("rug", "area")] }, { steps, runId: "run-2" }, { steps, entryId: "other" }, { steps, source: "current_room" },
    { steps: [] }, { steps: Array.from({ length: 9 }, (_, index) => step(`room-${index}`)) }]) {
    const state = cleaning(queue);
    assert.doesNotMatch(statusCopy(state).detail, /rooms/u);
    assert.match(statusCopy({ ...state, lastRun: { ...run, completedRoomCount: 2 } }).detail, /^2 of 8 rooms done/u);
  }
});

test("mixed targets, map verification and alarms never manufacture progress", () => {
  const active = {
    ...ready, activity: "cleaning", coherence: "verifying", currentArea: "Kitchen",
    lastRun: { runId: "mixed", outcome: "running", roomCount: 2, completedRoomCount: 2,
      target: { kind: "area", id: "rug", name: "Rug" } },
    robotRun: { phase: null, percent: 100, remainingSeconds: 60 },
  };
  assert.equal(statusCopy(active).title, "Cleaning Rug");
  assert.equal(statusCopy(active).detail, "92% battery");
  assert.equal(statusCopy(active).estimate, undefined);
  for (const lastRun of [null, { ...active.lastRun, roomCount: 0, completedRoomCount: 0 }]) {
    assert.doesNotMatch(statusCopy({ ...active, lastRun }).detail, /rooms|0 of/u);
  }
  for (const [activity, robotAlert, title] of [
    ["problem", null, "Robot needs help"], ["paused", "bag_full", "Bag is full"],
    ["paused", null, "Paused"], ["returning", null, "Returning to the dock"],
    ["recharging", null, "Charging to resume"],
  ]) {
    const status = statusCopy({ ...active, activity, robotAlert });
    assert.equal(status.title, title);
    assert.equal(status.estimate, undefined);
  }
  const docked = { ...active, coherence: "current", activity: "docked", lastRun: null };
  assert.equal(statusCopy(docked).title, "Docked");
  const resources = { ...ready.resources, entry: { ...ready.resources.entry, planRunning: true } };
  const waiting = statusCopy({ ...docked, resources });
  assert.equal(waiting.title, "Run in progress");
  assert.equal(waiting.estimate, undefined);
  assert.match(waiting.detail, /docked/u);
  const room = { ...active, coherence: "current", lastRun: { ...active.lastRun,
    target: { kind: "room", id: "kitchen" }, estimate: { roomId: "kitchen", room: "Kitchen", percent: 75 } } };
  for (const robotRun of [{ percent: 100, remainingSeconds: 60 }, { percent: 55, remainingSeconds: 0 },
    { percent: null, remainingSeconds: 120 }, { percent: 55, remainingSeconds: null }]) {
    assert.equal(statusCopy({ ...room, robotRun }).estimate, undefined);
  }
  assert.equal(statusCopy({ ...room, robotRun: null }).estimate, "About 75% of this room");
});
