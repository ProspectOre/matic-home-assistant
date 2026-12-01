import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export { selectNowActions } from "./now-bar"; export { statusCopy } from "./shell-presentation"; export { createGalleryState } from "../map-studio-v4-review/gallery-state";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { selectNowActions, statusCopy, createGalleryState } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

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

test("a button the robot cannot take now stays in place, disabled", () => {
  // Smart Stop checking or docking: Stop waits and the detail says why.
  for (const phase of ["verifying_completion", "returning_to_dock"]) {
    assert.deepEqual(offered({ ...ready, activity: "cleaning", smartStop: { runId: "run-1", target: null, kind: "room", phase } }), ["stop-now (disabled)"], phase);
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
  assert.equal(statusCopy(ended).detail, "1 of 3 rooms confirmed");
  assert.deepEqual(offered(ended), ["stop"]);
  // A pause the panel never saw inside a plan run keeps Resume.
  assert.deepEqual(offered({ ...ended, heldRunId: null }), ["resume", "stop"]);
});
