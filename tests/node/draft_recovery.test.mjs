import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { trackDraft, recovery } from "./frontend/map-studio-v4/draft-recovery"; export { togglePlanRoom } from "./frontend/map-studio-v4/plan-draft-rooms";',
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { trackDraft, recovery, togglePlanRoom } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64")
);

test("plan recovery preserves sensor choices and temporarily excluded targets", t => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const room = { roomId: "kitchen", cleaningMode: "mop", coverageSetting: "standard", smartStop: true, smartStopThreshold: 75 };
  const area = { areaId: "rug", name: "Rug", cleaningMode: "vacuum", coverageSetting: "standard", smartStop: false, slot: 1 };
  const occupancySensors = { kitchen: "binary_sensor.motion" };
  const state = {
    workflow: "plan", planView: "edit", host: { administrator: true, connected: true },
    owner: { userKey: "owner", entryKey: "robot" }, selection: { entryId: "robot", historyId: null },
    resources: {
      entry: { entryId: "robot", mapSessionVerified: true, mapSessionKey: "session", mapFloorCoherent: true, mapFloorOrdinal: 1 },
      plans: { status: "ready", value: { plans: [], rooms: [room], floorToken: "floor",
        occupancyChoices: [{ entityId: occupancySensors.kitchen }] } },
      areas: { status: "ready", value: { areas: [{ id: "rug" }] } },
    },
    planDraft: { id: "daily", name: "Daily", enabled: true, runBehavior: "ordered", returnToBase: true,
      occupancyAware: true, occupancySensors: {}, rooms: [], areas: [], parkedRooms: [], dirty: false },
  };
  const saved = { ...state.planDraft, rooms: [room], occupancySensors: { kitchen: "binary_sensor.old" } };
  state.resources.plans.value.plans.push(saved);
  state.planDraft = { ...saved };
  trackDraft({ state: { ...state, planDraft: { ...state.planDraft, dirty: true, rooms: [], parkedRooms: [room], parkedAreas: [area], occupancySensors } } });
  const result = recovery(state);
  const { patch } = result.intents[0];
  assert.deepEqual(patch.occupancySensors, occupancySensors);
  assert.deepEqual(patch.parkedAreas, [area]);
  assert.deepEqual(togglePlanRoom({ ...state, planDraft: patch }, "kitchen").planDraft.rooms, [room]);
  // The draft was kept before the photo setting existed.
  saved.beforeAfterPhotos = false;
  assert.equal(recovery(state).intents[0].patch.beforeAfterPhotos, false);
  saved.beforeAfterPhotos = true;
  assert.equal(recovery(state), null);
  saved.beforeAfterPhotos = false;
  saved.occupancySensors = { kitchen: "binary_sensor.changed" };
  assert.equal(recovery(state), null);
  saved.occupancySensors = state.planDraft.occupancySensors;
  state.resources.plans.value.occupancyChoices = [];
  assert.equal(recovery(state), null);
  result.discard();
  assert.equal(storage.size, 0);
});
