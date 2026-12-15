import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      import { notice } from "./contracts";
      import { entryFloorKey, entryMissionKey } from "./backend-contracts";
      import { admittedManualRoomPreview, manualRoomPreviewKey } from "./manual-preview-key";
      import { canStartMotion } from "./state";
      import { resource, isAbort, problemCode } from "./resource-state";
      export { cleanAdmittedSelection } from "./room-clean-admission";
      export const previewHelpers = { notice, entryFloorKey, entryMissionKey, admittedManualRoomPreview, manualRoomPreviewKey, canStartMotion, resource, isAbort, problemCode };
      export { RoomPreviewController } from "./room-preview-controller";
      export { WorkspaceStore } from "./state";
      export { ResourceRequests } from "./resource-requests";
    `,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "es2022",
});
const { cleanAdmittedSelection, RoomPreviewController, WorkspaceStore, ResourceRequests, previewHelpers } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
};
const entryFor = (overrides = {}) => ({
  entryId: "robot-a", sceneUrl: "/scene", historyUrl: "/history",
  areasUrl: "/areas", plansUrl: "/plans", wifiHeatmapUrl: null, floorTypesUrl: null,
  mapRevision: 10, mapSceneEpoch: "epoch-a", mapFloorCoherent: true,
  mapSessionVerified: true, mapSessionKey: "session-a", selectedFloorOrdinal: 1,
  mapFloorOrdinal: 1, mapComplete: true, mapTruncated: false, historyFloorCount: 1,
  health: "ready", ...overrides,
});
const fixture = () => {
  const store = new WorkspaceStore();
  const requests = new ResourceRequests();
  const entry = entryFor();
  const host = { connected: true, administrator: true, robotConnected: true, robotCount: 1 };
  store.replace({ ...store.value,
    generation: 1,
    host: { ...store.value.host, ...host },
    coherence: "current",
    selection: { ...store.value.selection, entryId: entry.entryId },
    map: { available: true, complete: true, floorCoherent: true, sessionVerified: true, exactPose: false },
    resources: { ...store.value.resources, entry },
  });
  const callbacks = { disposed: () => false, pageActive: () => true, projection: () => ({ entryKey: entry.entryId, host }) };
  return { store, requests, entry, callbacks };
};
const areaReviewState = (f) => {
  const state = f.store.value;
  f.store.replace({ ...state,
    workflow: "areaReview", activity: "idle", areaDraftFloorToken: "f".repeat(64),
    map: { available: true, complete: true, floorCoherent: true, sessionVerified: true, exactPose: false },
    selection: { ...state.selection, entryId: f.entry.entryId },
    draw: { ...state.draw, circles: [{ x: 1, y: 2, radius: 0.35 }] },
    areaDraft: { ...state.areaDraft, name: "Desk" },
    host: { connected: true, administrator: true, robotConnected: true, robotCount: 1 },
    resources: { ...state.resources, entry: f.entry,
      areas: { status: "ready", value: { floorToken: "f".repeat(64) }, problem: null },
    },
    coherence: "current",
  });
};
test("redrawing an unsaved Plans area after a map change clears its previous geometry", () => {
  const f = fixture();
  areaReviewState(f);
  const state = f.store.value;
  assert.equal(state.areaOrigin, "plans");
  const areas = state.resources.areas;
  f.store.replace({ ...state, resources: { ...state.resources,
    areas: { ...areas, value: { ...areas.value, floorToken: "e".repeat(64) } },
  } });
  f.store.dispatch({ type: "open-workflow", workflow: "draw" });
  const redrawn = f.store.value;
  assert.equal(redrawn.areaOrigin, "plans");
  assert.equal(redrawn.areaDraft.name, "Desk");
  assert.equal(redrawn.areaDraftFloorToken, null);
  assert.deepEqual(redrawn.draw.circles, []);
  assert.equal(redrawn.draw.outline ?? null, null);
});

const roomPreviewOwner = (f, reviewTransientArea) => new RoomPreviewController(f.store, {
  reviewTransientArea,
  previewRoomSequence: async () => { assert.fail("retired review must not preview"); },
}, f.requests, {
  ...f.callbacks,
  projection: () => ({ ...f.callbacks.projection(), vacuumEntityId: "vacuum.robot" }),
  dispatchMotion: async () => { assert.fail("retired review must not clean"); },
}, previewHelpers);

test("the area start uses the preview's scheduling settings and Smart Stop", async () => {
  const f = fixture();
  areaReviewState(f);
  f.store.replace({ ...f.store.value, areaDraft: { ...f.store.value.areaDraft, smartStop: true } });
  const observed = {};
  const areaRef = "synthetic-area-reference";
  const previewToken = "a".repeat(64);
  const owner = new RoomPreviewController(f.store, {
    reviewTransientArea: async () => ({ areaRef, name: "Desk" }),
    previewRoomSequence: async (_entityId, entries, overrideRoomSchedule, _signal, options) => {
      observed.preview = { entries, useRoomSchedule: options?.useRoomSchedule, overrideRoomSchedule };
      return { entries, previewToken, blocker: null };
    },
  }, f.requests, {
    ...f.callbacks,
    projection: () => ({ ...f.callbacks.projection(), vacuumEntityId: "vacuum.robot" }),
    dispatchMotion: async (domain, service, data) => { observed.start = { domain, service, data }; },
  }, previewHelpers);

  await owner.cleanAreaOnce();

  assert.equal(observed.preview.useRoomSchedule, false);
  assert.equal(observed.preview.overrideRoomSchedule, false);
  assert.equal(observed.preview.entries[0].smart_stop, true);
  assert.deepEqual(observed.start, { domain: "matic_robot", service: "clean_room_sequence", data: {
    entries: observed.preview.entries, use_room_schedule: false, override_room_schedule: false,
    return_to_base: true, preview_token: previewToken,
  } });
});

test("leaving area review cancels only its transient clean lease", async () => {
  const f = fixture();
  areaReviewState(f);
  const unrelated = f.requests.begin("unrelated-read");
  const read = deferred();
  let reviewSignal;
  const owner = roomPreviewOwner(f, (_url, _draft, signal) => {
    reviewSignal = signal;
    return read.promise;
  });

  const cleaning = owner.cleanAreaOnce();
  assert.ok(reviewSignal);
  assert.equal(f.requests.current("area-review").signal, reviewSignal);
  f.store.replace({ ...f.store.value, workflow: "none" });
  owner.reconcile();

  assert.equal(reviewSignal.aborted, true);
  assert.equal(f.requests.has("area-review"), false);
  assert.equal(unrelated.signal.aborted, false);
  read.resolve({ areaRef: "synthetic-area-reference", name: "Desk" });
  await cleaning;
});

test("area review leases expire when their draft or map mission changes", async () => {
  const f = fixture();
  areaReviewState(f);
  const reads = [];
  const owner = roomPreviewOwner(f, () => {
    const read = deferred();
    reads.push({ ...read, signal: f.requests.current("area-review")?.signal });
    return read.promise;
  });

  const draftReview = owner.cleanAreaOnce();
  assert.equal(reads[0].signal?.aborted, false);
  f.store.replace({ ...f.store.value, areaDraft: { ...f.store.value.areaDraft, name: "Changed" } });
  owner.reconcile();
  assert.equal(reads[0].signal?.aborted, true);
  reads[0].resolve({ areaRef: "synthetic-area-reference", name: "Desk" });
  await draftReview;

  const mapReview = owner.cleanAreaOnce();
  f.store.replace({ ...f.store.value, resources: {
    ...f.store.value.resources,
    entry: { ...f.entry, mapSessionKey: "session-b", mapSceneEpoch: "epoch-b" },
  } });
  owner.reconcile();
  assert.equal(reads[1].signal?.aborted, true);
  reads[1].resolve({ areaRef: "synthetic-area-reference", name: "Changed" });
  await mapReview;
});

test("one-time clean click is revoked when its outline changes and returns", async () => {
  const f = fixture();
  areaReviewState(f);
  const originalDraft = f.store.value.areaDraft;
  const originalDraw = f.store.value.draw;
  const load = deferred();
  let cleaned = false;
  const action = cleanAdmittedSelection("clean-area-once", f.store, {
    disposed: () => false,
    vacuumEntityId: () => "vacuum.robot",
    loadPreview: () => load.promise,
  });
  f.store.replace({ ...f.store.value, areaDraft: { ...originalDraft, name: "Changed" } });
  f.store.replace({ ...f.store.value, areaDraft: originalDraft, draw: originalDraw });
  load.resolve({ cleanAreaOnce: async () => { cleaned = true; } });
  await action;
  assert.equal(cleaned, false);
});

test("one-time clean click is revoked when its robot changes before loading", async () => {
  const f = fixture();
  areaReviewState(f);
  const load = deferred();
  let entityId = "vacuum.robot";
  let cleaned = false;
  const action = cleanAdmittedSelection("clean-area-once", f.store, {
    disposed: () => false,
    vacuumEntityId: () => entityId,
    loadPreview: () => load.promise,
  });
  entityId = "vacuum.replacement";
  load.resolve({ cleanAreaOnce: async () => { cleaned = true; } });
  await action;
  assert.equal(cleaned, false);
});

test("an area clean action stays revoked during its transient review", async () => {
  const f = fixture();
  areaReviewState(f);
  const read = deferred();
  const owner = roomPreviewOwner(f, () => read.promise);
  let current = true;
  const clean = owner.cleanAreaOnce(() => current);
  current = false;
  read.resolve({ areaRef: "synthetic-area-reference", name: "Desk" });
  await clean;
});

test("a revoked area clean action does not start a review", async () => {
  const f = fixture();
  areaReviewState(f);
  let reviews = 0;
  const owner = roomPreviewOwner(f, async () => {
    reviews += 1;
    return { areaRef: "synthetic-area-reference", name: "Desk" };
  });

  await owner.cleanAreaOnce(() => false);

  assert.equal(reviews, 0);
});
