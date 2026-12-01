import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const frontend = fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url));
const { outputFiles } = await build({
  stdin: {
    contents: 'export { WorkflowEntry } from "./workflow-loads"; export { WorkspaceStore } from "./state"; export { createGalleryState } from "../map-studio-v4-review/gallery-state"; export { resource } from "./shared-primitives"; export { RunHistoryResources } from "./run-history-resources"; export { ResourceRequests } from "./resource-requests";',
    resolveDir: frontend, loader: "ts",
  }, bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { WorkflowEntry, WorkspaceStore, createGalleryState, resource, RunHistoryResources, ResourceRequests } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A store watched by WorkflowEntry, whose reads only count; `returnLive` is
// the live reload a saved map's leave starts, and `effects` loads a space's
// effects chunk.
const watched = (state, returnLive = async () => {}, effects = async () => {}) => {
  const store = new WorkspaceStore(state);
  const reads = [];
  const read = (name) => async () => { reads.push(name); };
  const entry = new WorkflowEntry(store, {
    writes: () => undefined, effects, history: read("history"), runs: read("runs"), plans: read("plans"), areas: read("areas"),
  }, returnLive);
  store.subscribe((value) => entry.observe(value));
  entry.observe(store.value);
  return { store, reads, entry };
};

test("entering a screen retries a read that failed, and only on entering", async () => {
  const ready = createGalleryState("ready");
  const { store, reads } = watched({ ...ready, resources: { ...ready.resources, runs: resource("error", null, "runs-unavailable") } });
  store.dispatch({ type: "open-space", space: "activity" });
  await settle();
  assert.deepEqual(reads, ["runs"]);
  // Still failing while shown: nothing reads it again until it is entered again.
  store.dispatch({ type: "result", resources: { runs: resource("error", null, "runs-unavailable") } });
  store.dispatch({ type: "set-narrow-hint", value: !store.value.narrowHint });
  await settle();
  assert.deepEqual(reads, ["runs"]);
  store.dispatch({ type: "open-space", space: "home" });
  store.dispatch({ type: "open-space", space: "activity" });
  await settle();
  assert.deepEqual(reads, ["runs", "runs"]);
});

test("entering a screen leaves a read that is loading or ready alone", async () => {
  const ready = createGalleryState("ready");
  for (const runs of [resource("loading", null), resource("ready", ready.resources.runs.value)]) {
    const { store, reads } = watched({ ...ready, resources: { ...ready.resources, runs } });
    store.dispatch({ type: "open-space", space: "activity" });
    await settle();
    assert.deepEqual(reads, [], runs.status);
  }
});

test("a screen entered while a saved map's live reload runs reads after it, whoever started the reload", async () => {
  const history = createGalleryState("history");
  const saved = { ...history, resources: { ...history.resources, runs: resource("idle", null) } };
  for (const enter of ["open-run", "openWorkflow"]) {
    let finish;
    const { store, reads, entry } = watched(saved, () => new Promise((resolve) => { finish = resolve; }));
    store.dispatch({ type: "open-space", space: "home" });
    assert.equal(store.value.dataMode, "live");
    const entered = enter === "open-run" ? store.dispatch({ type: "open-run", runId: "run-1" }) : entry.open("runs");
    await settle();
    assert.deepEqual(reads, [], `${enter}: nothing reads before the reload's catalog admission`);
    finish();
    await entered;
    await settle();
    assert.deepEqual(reads, ["runs"], enter);
  }
});

test("a cleaning history read cut off with none after it leaves the list unread, not loading", async () => {
  const ready = createGalleryState("ready");
  const store = new WorkspaceStore({ ...ready, workflow: "runs", resources: { ...ready.resources, runs: resource("idle", null) } });
  const requests = new ResourceRequests();
  const held = [];
  const backend = { runs: () => new Promise((resolve) => held.push(() => resolve({ entry_id: ready.resources.entry.entryId, robot_history: true, runs: [] }))) };
  const runs = new RunHistoryResources(store, backend, requests, { disposed: () => false, pageActive: () => true });
  // A catalog admission aborts every read it does not keep (spatial-resources.ts admitCatalog).
  const cut = runs.loadRuns();
  await settle();
  assert.equal(store.value.resources.runs.status, "loading");
  requests.abort(["catalog"]);
  held.shift()();
  await cut;
  assert.equal(store.value.resources.runs.status, "idle");
  // A read replaced by a newer one leaves the newer one's loading alone.
  const first = runs.loadRuns();
  await settle();
  const second = runs.loadRuns();
  await settle();
  held.shift()();
  await first;
  assert.equal(store.value.resources.runs.status, "loading");
  held.shift()();
  await second;
  assert.equal(store.value.resources.runs.status, "ready");
});

test("every way into a space reads only after its effects chunk loads", async () => {
  const ready = createGalleryState("ready");
  const idle = { ...ready, resources: { ...ready.resources, runs: resource("idle", null), plans: resource("idle", null) } };
  for (const [enter, space, read] of [["open-space", "activity", "runs"], ["openWorkflow", "plans", "plans"], ["open-run", "activity", "runs"]]) {
    const chunks = [];
    let release;
    const { store, reads, entry } = watched(idle, async () => {}, (loading) => {
      chunks.push(loading);
      return new Promise((resolve) => { release = resolve; });
    });
    const entered = enter === "open-space" ? store.dispatch({ type: "open-space", space })
      : enter === "open-run" ? store.dispatch({ type: "open-run", runId: "run-1" }) : entry.open("plans");
    await settle();
    assert.deepEqual(chunks, [space], enter);
    assert.deepEqual(reads, [], `${enter}: nothing reads before the chunk`);
    release();
    await entered;
    await settle();
    assert.deepEqual(reads, [read], enter);
  }
});

test("leaving and coming back while a space's effects chunk loads reads once", async () => {
  const ready = createGalleryState("ready");
  const idle = { ...ready, resources: { ...ready.resources, runs: resource("idle", null), history: resource("idle", null) } };
  const routes = {
    // Activity, Home, Activity again.
    spaces: (store) => {
      store.dispatch({ type: "open-space", space: "activity" });
      store.dispatch({ type: "open-space", space: "home" });
      store.dispatch({ type: "open-space", space: "activity" });
    },
    // Map history, Back to cleaning history, twice.
    back: (store) => {
      for (let i = 0; i < 2; i += 1) {
        store.dispatch({ type: "open-workflow", workflow: "history" });
        store.dispatch({ type: "dismiss-top-layer" });
      }
    },
  };
  for (const [name, route] of Object.entries(routes)) {
    let release;
    const chunk = new Promise((resolve) => { release = resolve; });
    const { store, reads } = watched(name === "back" ? { ...idle, workflow: "runs" } : idle, async () => {}, () => chunk);
    route(store);
    assert.equal(store.value.workflow, "runs", name);
    await settle();
    assert.deepEqual(reads, [], `${name}: nothing reads before the chunk`);
    release();
    await settle();
    assert.deepEqual(reads, ["runs"], name);
  }
});

test("a disposed entry reads nothing when its chunk arrives", async () => {
  const ready = createGalleryState("ready");
  let release;
  const chunk = new Promise((resolve) => { release = resolve; });
  const { store, reads, entry } = watched({ ...ready, resources: { ...ready.resources, runs: resource("idle", null) } },
    async () => {}, () => chunk);
  store.dispatch({ type: "open-space", space: "activity" });
  entry.dispose();
  release();
  await settle();
  assert.deepEqual(reads, []);
});
