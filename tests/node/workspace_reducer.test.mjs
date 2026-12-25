import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const frontend = fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url));
const { outputFiles } = await build({
  stdin: {
    contents: 'export { WorkspaceStore, reduceWorkspace, canSelectRooms, topView } from "./state"; export { selectAllRooms, toggleRoom } from "./room-selection"; export { isWorkspaceIntent } from "./contracts"; export { layerDepth } from "./layer-history"; export { areaTap } from "./area-map"; export { createGalleryState } from "../map-studio-v4-review/gallery-state"; export { roomBlocker } from "./workflow-actions"; export { SPACE_ROOT, spaceOf, parentOf } from "./spaces"; export { GALLERY_SCENARIOS } from "../map-studio-v4-review/gallery-scenarios";',
    resolveDir: frontend, loader: "ts",
  }, bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { WorkspaceStore, reduceWorkspace, canSelectRooms, selectAllRooms, toggleRoom, topView, isWorkspaceIntent, layerDepth, areaTap, createGalleryState, roomBlocker,
  SPACE_ROOT, spaceOf, parentOf, GALLERY_SCENARIOS } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const dispatch = (store, intent) => {
  if (intent.type === "toggle-room" && store.value.workflow === "rooms") toggleRoom(store, intent.roomId);
  else if (intent.type === "select-all-rooms") selectAllRooms(store);
  else store.dispatch(intent);
};

// Dispatches `intents` to a store holding the gallery scenario (with `patch`
// spread over it) and returns the fields the plan rules change.
const run = (scenario, intents, patch = {}) => {
  const store = new WorkspaceStore({ ...createGalleryState(scenario), ...patch });
  const before = store.value;
  for (const intent of intents) dispatch(store, intent);
  const state = store.value;
  return {
    unchanged: state === before,
    workflow: state.workflow,
    planView: state.planView,
    expandedRoom: state.expandedRoom,
    dialog: state.dialog,
    planId: state.selection.planId,
    draft: { id: state.planDraft.id, dirty: state.planDraft.dirty, enabled: state.planDraft.enabled,
      rooms: state.planDraft.rooms.map((room) => room.roomId), parked: state.planDraft.parkedRooms },
    selectedRooms: state.selection.roomIds,
  };
};
const has = (actual, expected) => assert.partialDeepStrictEqual(actual, expected);

test("a result replaces the fields it names and merges the nested objects", () => {
  const before = createGalleryState("ready");
  const pose = { status: "idle", value: null, problem: null };
  const after = reduceWorkspace(before, {
    type: "result", batteryPercent: 41, seen: undefined, resources: { pose }, map: { exactPose: false },
  });
  assert.equal(after.batteryPercent, 41);
  assert.equal(after.seen, undefined);
  assert.equal(after.resources.pose, pose);
  assert.equal(after.resources.scene, before.resources.scene);
  assert.deepEqual(after.map, { ...before.map, exactPose: false });
  // What a result does not name keeps its identity, so nothing redraws for it.
  assert.equal(after.floor, before.floor);
  assert.equal(after.selection, before.selection);
  assert.equal(after.planDraft, before.planDraft);
});

test("leaving Choose rooms for Home discards only its temporary selection", () => {
  const ready = createGalleryState("rooms-ready");
  const selected = {
    ...ready,
    workflow: "rooms",
    selection: {
      ...ready.selection,
      roomIds: ["room-a"],
      roomSettings: [{ roomId: "room-a", cleaningMode: "mop", coverageSetting: "standard" }],
    },
    manualRoomPreview: { ...ready.manualRoomPreview, status: "ready" },
  };
  const defaults = { cleaningMode: selected.selection.cleaningMode, coverageSetting: selected.selection.coverageSetting };
  for (const exit of [
    reduceWorkspace(selected, { type: "open-workflow", workflow: "none" }),
    reduceWorkspace(selected, { type: "dismiss-top-layer" }),
  ]) {
    assert.deepEqual(exit.selection.roomIds, []);
    assert.deepEqual(exit.selection.roomSettings, []);
    assert.equal(exit.manualRoomPreview.status, "idle");
    assert.deepEqual({ cleaningMode: exit.selection.cleaningMode, coverageSetting: exit.selection.coverageSetting }, defaults);
  }
  const plan = reduceWorkspace(selected, { type: "open-workflow", workflow: "plans" });
  assert.deepEqual(plan.selection.roomIds, ["room-a"]);
  assert.deepEqual(plan.selection.roomSettings, selected.selection.roomSettings);

  const replaced = new WorkspaceStore(selected);
  replaced.replace({ ...selected, workflow: "none" });
  assert.deepEqual(replaced.value.selection.roomIds, []);
  assert.deepEqual(replaced.value.selection.roomSettings, []);
});

test("choosing rooms keeps the household's view and lets it change", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "open-workflow", workflow: "rooms" });
  assert.equal(topView(store.value), "three");
  store.dispatch({ type: "set-view", view: "top" });
  store.dispatch({ type: "open-workflow", workflow: "none" });
  assert.equal(topView(store.value), "top");
});

test("drawing an area looks straight down without discarding the household's selected view", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "open-workflow", workflow: "draw" });
  assert.equal(topView(store.value), "top");
  store.dispatch({ type: "set-view", view: "three" });
  assert.equal(store.value.workflow, "draw");
  assert.equal(topView(store.value), "top");
  store.dispatch({ type: "open-workflow", workflow: "none" });
  assert.equal(store.value.view, "three");
  assert.equal(topView(store.value), "three");
});

test("a transition also changes what the user has open", () => {
  const before = createGalleryState("plan-saved-intelligent");
  const after = reduceWorkspace(before, {
    type: "transition", workflow: "plans", precisionOpen: false, selection: { planId: null }, floor: { readOnly: true },
  });
  assert.equal(after.workflow, "plans");
  assert.deepEqual(after.selection, { ...before.selection, planId: null });
  assert.deepEqual(after.floor, { ...before.floor, readOnly: true });
  assert.equal(after.resources, before.resources);
});

test("a result passes the store's commit rules and is not an intent the page can send", () => {
  const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow: "history", followMode: "follow" });
  store.dispatch({ type: "result", dataMode: "history" });
  assert.equal(store.value.followMode, "off");
  assert.equal(isWorkspaceIntent({ type: "result", dataMode: "history" }), false);
  assert.equal(isWorkspaceIntent({ type: "transition", workflow: "plans" }), false);
});

test("only the store commits state", async () => {
  for (const name of await readdir(frontend)) {
    if (!name.endsWith(".ts")) continue;
    const source = await readFile(`${frontend}/${name}`, "utf8");
    assert.doesNotMatch(source, /\.patch\(|store\.replace\(/iu, name);
  }
});

test("dismisses dialog, precision, expanded map, and workflow one layer at a time", () => {
  let state = { ...createGalleryState("draw"), fullMap: true, precisionOpen: true, dialog: "discardDraft" };
  const layers = [];
  for (let index = 0; index < 4; index += 1) {
    state = reduceWorkspace(state, { type: "dismiss-top-layer" });
    layers.push({ dialog: state.dialog, precision: state.precisionOpen, fullMap: state.fullMap, workflow: state.workflow });
  }
  assert.deepEqual(layers, [
    { dialog: null, precision: true, fullMap: true, workflow: "draw" },
    { dialog: null, precision: false, fullMap: true, workflow: "draw" },
    { dialog: null, precision: false, fullMap: false, workflow: "draw" },
    { dialog: "discardDraft", precision: false, fullMap: false, workflow: "draw" },
  ]);
});

test("opens History without hiding the live map, and a saved map opens History", () => {
  const opened = reduceWorkspace(createGalleryState("ready"), { type: "open-workflow", workflow: "history" });
  assert.deepEqual([opened.dataMode, opened.workflow], ["live", "history"]);
  const saved = reduceWorkspace(createGalleryState("ready"), { type: "set-history", historyId: "saved-one" });
  assert.deepEqual([saved.dataMode, saved.workflow, saved.selection.historyId], ["history", "history", "saved-one"]);
  // An effect's report can't leave a saved map outside History.
  const reported = reduceWorkspace(createGalleryState("ready"), { type: "result", dataMode: "history" });
  assert.deepEqual([reported.dataMode, reported.workflow], ["live", "none"]);
});

test("a plan opened from home returns to home, one opened from the picker returns to the picker", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "select-plan", planId: "daily", origin: "home" });
  assert.deepEqual([store.value.planOrigin, store.value.planView, store.value.workflow], ["home", "run", "plan"]);
  store.dispatch({ type: "select-plan", planId: "daily" });
  assert.equal(store.value.planOrigin, "home");
  store.dispatch({ type: "set-plan-view", view: "edit" });
  store.dispatch({ type: "dismiss-top-layer" });
  assert.deepEqual([store.value.planView, store.value.planOrigin], ["run", "home"]);
  store.dispatch({ type: "dismiss-top-layer" });
  assert.deepEqual([store.value.workflow, store.value.planOrigin], ["none", "plans"]);
  store.dispatch({ type: "open-workflow", workflow: "plans" });
  store.dispatch({ type: "select-plan", planId: "daily" });
  assert.equal(store.value.planOrigin, "plans");
  store.dispatch({ type: "dismiss-top-layer" });
  assert.equal(store.value.workflow, "plans");
  store.dispatch({ type: "open-workflow", workflow: "none" });
  store.dispatch({ type: "select-plan", planId: "daily" });
  assert.equal(store.value.planOrigin, "plans");
});

test("a whole-clean change becomes the default and rewrites every selected room", () => {
  const store = new WorkspaceStore(createGalleryState("rooms"));
  store.dispatch({ type: "set-clean-settings", cleaningMode: "vacuum_and_mop" });
  store.dispatch({ type: "set-clean-settings", coverageSetting: "quick" });
  toggleRoom(store, "room-a");
  assert.deepEqual(store.value.selection.roomSettings.find((room) => room.roomId === "room-a"),
    { roomId: "room-a", cleaningMode: "vacuum_and_mop", coverageSetting: "quick", smartStop: false, smartStopThreshold: 50 });
  toggleRoom(store, "room-b");
  store.dispatch({ type: "patch-room-settings", roomId: "room-b", cleaningMode: "mop" });
  store.dispatch({ type: "set-clean-settings", coverageSetting: "heavy_duty" });
  assert.deepEqual(store.value.selection.roomSettings.map((room) => [room.roomId, room.cleaningMode, room.coverageSetting]), [
    ["room-a", "vacuum_and_mop", "heavy_duty"],
    ["room-b", "vacuum_and_mop", "heavy_duty"],
  ]);
  store.dispatch({ type: "clear-selection" });
  const { roomIds, cleaningMode, coverageSetting } = store.value.selection;
  assert.deepEqual([roomIds.length, cleaningMode, coverageSetting], [0, "vacuum_and_mop", "heavy_duty"]);
});

test("Select all appends this floor's remaining rooms with their whole-clean defaults", () => {
  const store = new WorkspaceStore(createGalleryState("rooms"));
  const ids = store.value.resources.plans.value.rooms.map(({ roomId }) => roomId);
  assert.ok(ids.length > 2);
  const first = ids.at(-1);
  store.dispatch({ type: "set-clean-settings", coverageSetting: "quick" });
  toggleRoom(store, first);
  store.dispatch({ type: "patch-room-settings", roomId: first, cleaningMode: "mop" });
  const preserved = store.value.selection.roomSettings[0];
  selectAllRooms(store);
  assert.deepEqual(store.value.selection.roomIds, [first, ...ids.slice(0, -1)]);
  assert.equal(store.value.selection.roomSettings[0], preserved);
  assert.ok(store.value.selection.roomSettings.slice(1).every((room) => room.coverageSetting === "quick"));
  const complete = store.value;
  selectAllRooms(store);
  assert.equal(store.value, complete);
  toggleRoom(store, first);
  assert.deepEqual(store.value.selection.roomIds, ids.slice(0, -1));
});

test("every rooms intent is refused while the selection is locked", () => {
  const base = createGalleryState("rooms");
  const locked = {
    ...base,
    activity: "cleaning",
    selection: {
      ...base.selection,
      roomIds: ["room-a", "room-b"],
      roomSettings: [
        { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" },
        { roomId: "room-b", cleaningMode: "vacuum", coverageSetting: "standard" },
      ],
    },
  };
  assert.equal(canSelectRooms(locked), false);
  const store = new WorkspaceStore(locked);
  for (const intent of [
    { type: "patch-room-settings", roomId: "room-a", cleaningMode: "mop" },
    { type: "set-clean-settings", cleaningMode: "mop", coverageSetting: "quick" },
    { type: "set-use-room-schedule", value: false },
    { type: "clear-selection" },
  ]) {
    store.dispatch(intent);
    assert.deepEqual(store.value.selection, locked.selection, intent.type);
  }
  toggleRoom(store, "room-c");
  toggleRoom(store, "room-a");
  assert.deepEqual(store.value.selection, locked.selection, "toggle-room");
  selectAllRooms(store);
  assert.deepEqual(store.value.selection, locked.selection, "select-all-rooms");
});

test("a refused add at the limit raises the limit notice", () => {
  const store = new WorkspaceStore(createGalleryState("room-limit"));
  toggleRoom(store, "room-extra");
  assert.equal(store.value.selection.roomIds.length, 100);
  has(store.value.notice, { tone: "info", key: "v4_room_limit_reached", placeholders: { limit: 100 } });
});

test("the plan starts in Run with nothing pending and no open row", () => {
  const { planView, pendingAction, expandedRoom, planDraft } = new WorkspaceStore().value;
  assert.deepEqual({ planView, pendingAction, expandedRoom, parked: planDraft.parkedRooms },
    { planView: "run", pendingAction: null, expandedRoom: null, parked: [] });
});

test("select-plan opens Create in Edit and a saved plan in Run", () => {
  has(run("plans", [{ type: "select-plan", planId: null }]), { workflow: "plan", planView: "edit", expandedRoom: null, planId: null });
  has(run("plans", [{ type: "select-plan", planId: "weekend" }]), { workflow: "plan", planView: "run", expandedRoom: null, planId: "weekend" });
  // Entering the plan workflow opens Run even for the plan already selected.
  has(run("plans", [{ type: "select-plan", planId: "daily" }]), { workflow: "plan", planView: "run", planId: "daily" });
  // Another saved plan from an open Edit opens in Run and closes the row.
  has(run("plans", [
    { type: "select-plan", planId: "daily" },
    { type: "set-plan-view", view: "edit", roomId: "room-a" },
    { type: "select-plan", planId: "weekend" },
  ]), { workflow: "plan", planView: "run", expandedRoom: null, planId: "weekend" });
});

test("reselecting the open plan keeps its view and open row", () => {
  has(run("plan-saved-intelligent", [
    { type: "set-plan-view", view: "edit", roomId: "room-b" },
    { type: "select-plan", planId: "daily" },
  ]), { workflow: "plan", planView: "edit", expandedRoom: "room-b", planId: "daily" });
});

test("leaving the plan workflow resets the view, Try again keeps it", () => {
  const edit = { type: "set-plan-view", view: "edit", roomId: "room-a" };
  has(run("plan-saved-intelligent", [edit, { type: "open-workflow", workflow: "rooms" }]), { workflow: "rooms", planView: "run", expandedRoom: null });
  has(run("plan-saved-intelligent", [edit, { type: "open-workflow", workflow: "plan" }]), { workflow: "plan", planView: "edit", expandedRoom: "room-a" });
  has(run("plan-saved-intelligent", [edit, { type: "open-space", space: "home" }]), { workflow: "none", planView: "run", expandedRoom: null });
});

test("set-plan-view edit opens, keeps or closes the room row", () => {
  const open = { type: "set-plan-view", view: "edit", roomId: "room-a" };
  has(run("plan-saved-intelligent", [open]), { planView: "edit", expandedRoom: "room-a" });
  has(run("plan-saved-intelligent", [open, { type: "set-plan-view", view: "edit" }]), { planView: "edit", expandedRoom: "room-a" });
  has(run("plan-saved-intelligent", [open, { type: "set-plan-view", view: "edit", roomId: null }]), { planView: "edit", expandedRoom: null });
  has(run("plans", [open]), { unchanged: true, workflow: "plans" });
});

test("Escape and browser Back close an open room sheet before the editor, without asking to discard", () => {
  const store = new WorkspaceStore(createGalleryState("plan-dirty"));
  const editor = layerDepth(store.value);
  store.dispatch({ type: "set-plan-view", view: "edit", roomId: store.value.planDraft.rooms[0].roomId });
  assert.equal(layerDepth(store.value), editor + 1);
  store.dispatch({ type: "dismiss-top-layer" });
  has(store.value, { workflow: "plan", planView: "edit", expandedRoom: null, dialog: null, planDraft: { dirty: true } });
  assert.equal(layerDepth(store.value), editor);
  store.dispatch({ type: "dismiss-top-layer" });
  assert.equal(store.value.dialog, "discardDraft");
});

test("a room the map no longer has opens no sheet, so it adds no Back step", () => {
  const store = new WorkspaceStore(createGalleryState("plan-run-room-missing"));
  store.dispatch({ type: "set-plan-view", view: "edit" });
  const editor = layerDepth(store.value);
  store.dispatch({ type: "set-plan-view", view: "edit", roomId: "room-gone" });
  assert.equal(store.value.expandedRoom, "room-gone");
  assert.equal(layerDepth(store.value), editor);
  store.dispatch({ type: "dismiss-top-layer" });
  has(store.value, { workflow: "plan", planView: "run" });
});

test("a map tap where custom areas overlap opens the one with the smaller footprint", () => {
  const state = createGalleryState("areas-list");
  const area = (id, circles) => ({ ...state.resources.areas.value.areas[0], id, name: id, outline: null, status: "current", circles });
  // Two stacked unit circles cover less floor than one circle of radius 1.2,
  // though their summed squared radii are larger.
  const stacked = area("stacked", [{ x: 0, y: 0, radius: 1 }, { x: 0, y: 0, radius: 1 }]);
  const single = area("single", [{ x: 0, y: 0, radius: 1.2 }]);
  const areas = { ...state.resources.areas, value: { ...state.resources.areas.value, areas: [single, stacked] } };
  has(areaTap({ ...state, resources: { ...state.resources, areas } }, { x: 0, y: 0 }), { type: "select-area", areaId: "stacked" });
});

test("a map tap on an area in Full map leaves Full map for its review", () => {
  const state = { ...createGalleryState("areas-list"), fullMap: true, precisionOpen: true };
  const area = state.resources.areas.value.areas[0];
  const tap = areaTap(state, area.circles[0] ?? area.outline[0]);
  has(tap, { type: "select-area", areaId: area.id, workflow: "areaReview" });
  has(reduceWorkspace(state, tap), { workflow: "areaReview", fullMap: false, precisionOpen: false });
  // The panel routes the tap as an area selection, then open-workflow.
  const selected = reduceWorkspace(state, { type: "select-area", areaId: area.id });
  has(selected, { fullMap: true });
  has(reduceWorkspace(selected, { type: "open-workflow", workflow: "areaReview" }), { workflow: "areaReview", fullMap: false, precisionOpen: false });
});

test("set-plan-view run needs a saved, clean draft", () => {
  has(run("plan-saved-intelligent", [
    { type: "set-plan-view", view: "edit", roomId: "room-a" },
    { type: "set-plan-view", view: "run" },
  ]), { planView: "run", expandedRoom: null });
  has(run("plan-dirty", [{ type: "set-plan-view", view: "run" }]), { unchanged: true, planView: "edit" });
  has(run("plan-new", [{ type: "set-plan-view", view: "run" }]), { unchanged: true, planView: "edit" });
});

test("set-plan-enabled reflects the Run switch on a saved, clean draft only", () => {
  const off = [{ type: "set-plan-enabled", enabled: false }];
  has(run("plan-saved-intelligent", off), { planView: "run", draft: { id: "daily", enabled: false, dirty: false } });
  for (const scenario of ["plan-dirty", "plan-cadence-shared", "plan-new", "plans"]) has(run(scenario, off), { unchanged: true });
});

test("discarding returns a saved plan to Run and a new plan to the picker", () => {
  has(run("plan-dirty", [
    { type: "set-plan-view", view: "edit", roomId: "room-a" },
    { type: "open-dialog", dialog: "discardDraft" },
    { type: "discard-draft" },
  ]), { workflow: "plan", planView: "run", expandedRoom: null, dialog: null, planId: "daily",
    draft: { id: "daily", dirty: false, rooms: ["room-a", "room-b", "room-c"], parked: [] } });
  has(run("plan-new", [{ type: "toggle-room", roomId: "room-a" }, { type: "discard-draft" }]),
    { workflow: "plans", planView: "run", dialog: null, planId: null, draft: { id: null, dirty: false, rooms: [] } });
  // A saved plan the catalog no longer holds has no Run view to return to.
  const state = createGalleryState("plan-dirty");
  has(run("plan-dirty", [{ type: "discard-draft" }], { resources: { ...state.resources,
    plans: { ...state.resources.plans, value: { ...state.resources.plans.value, plans: [] } } } }),
  { workflow: "plans", planView: "run", planId: null, draft: { id: null, dirty: false } });
});

test("dismissing steps Edit to Run, then Run or a new plan to the picker", () => {
  const dismiss = { type: "dismiss-top-layer" };
  const sheet = { type: "set-plan-view", view: "edit", roomId: "room-a" };
  has(run("plan-saved-intelligent", [sheet, dismiss]), { workflow: "plan", planView: "edit", expandedRoom: null });
  has(run("plan-saved-intelligent", [sheet, dismiss, dismiss]), { workflow: "plan", planView: "run", expandedRoom: null });
  has(run("plan-saved-intelligent", [dismiss]), { workflow: "plans", planView: "run" });
  has(run("plan-new", [dismiss]), { workflow: "plans", planView: "run" });
  has(run("plan-dirty", [dismiss]), { workflow: "plan", planView: "edit", dialog: "discardDraft" });
  // Plans is a space's root: there is nothing to go back to.
  has(run("plans", [dismiss]), { unchanged: true, workflow: "plans" });
});

test("map taps never change the plan in Run", () => {
  has(run("plan-saved-intelligent", [{ type: "toggle-room", roomId: "room-d" }]), { unchanged: true });
});

test("unticking a room in Edit parks its settings until it is ticked again", () => {
  const parked = run("plan-cadence-shared", [{ type: "toggle-room", roomId: "room-a" }]);
  assert.deepEqual(parked.draft.rooms, ["room-b", "room-c"]);
  assert.deepEqual(parked.draft.parked.map((room) => room.roomId), ["room-a"]);
  assert.ok(parked.draft.parked[0].cadence);
  const store = new WorkspaceStore(createGalleryState("plan-cadence-shared"));
  const saved = store.value.planDraft.rooms[0];
  for (const roomId of ["room-b", "room-a", "room-a", "room-d"]) store.dispatch({ type: "toggle-room", roomId });
  const { rooms, parkedRooms, dirty } = store.value.planDraft;
  assert.deepEqual([parkedRooms.map((room) => room.roomId), dirty], [["room-b"], true]);
  assert.deepEqual(rooms[1], saved);
  assert.deepEqual(rooms.map((room) => room.roomId), ["room-c", "room-a", "room-d"]);
  assert.deepEqual(rooms[2], {
    roomId: "room-d", cleaningMode: "vacuum", coverageSetting: "standard", smartStop: false, smartStopThreshold: 50,
  });
});

test("the plan room limit still refuses a new room in Edit", () => {
  has(run("plan-legacy-oversized", [{ type: "toggle-room", roomId: "room-extra" }]), { unchanged: true });
});

test("Rooms selection waits for an editable map with no robot work to stop", () => {
  const toggle = [{ type: "open-workflow", workflow: "rooms" }, { type: "toggle-room", roomId: "room-a" }];
  assert.deepEqual(run("ready", toggle).selectedRooms, ["room-a"]);
  assert.deepEqual(run("ready", toggle, { activity: "cleaning" }).selectedRooms, []);
  assert.deepEqual(run("ready", toggle, { coherence: "degraded" }).selectedRooms, []);
});

test("layerDepth puts Run and a new plan's Edit under a saved plan's Edit", () => {
  assert.deepEqual(["ready", "plans", "plan-saved-intelligent", "plan-new", "plan-dirty", "runs", "history", "draw-saved"]
    .map((scenario) => layerDepth(createGalleryState(scenario))), [0, 0, 1, 1, 2, 0, 1, 3]);
});

test("layerDepth counts the dismiss steps back to the space's root", () => {
  for (const scenario of GALLERY_SCENARIOS) {
    const state = createGalleryState(scenario);
    // Clean drafts, so every step is a dismiss rather than a Discard prompt.
    const store = new WorkspaceStore({ ...state, planDraft: { ...state.planDraft, dirty: false },
      areaDraft: { ...state.areaDraft, dirty: false }, draw: { ...state.draw, dirty: false } });
    const depths = [layerDepth(store.value)];
    for (let before = null; before !== store.value && depths.length < 10;) {
      before = store.value;
      store.dispatch({ type: "dismiss-top-layer" });
      if (store.value !== before) depths.push(layerDepth(store.value));
    }
    assert.deepEqual(depths, depths.map((_, index) => depths[0] - index), scenario);
    assert.equal(depths.at(-1), 0, scenario);
  }
});

const WORKFLOW_SPACES = [
  ["none", "home"], ["rooms", "home"],
  ["plans", "plans"], ["plan", "plans"], ["areas", "plans"], ["draw", "plans"], ["areaReview", "plans"],
  ["runs", "activity"], ["photos", "photos"], ["history", "activity"],
];

test("spaceOf maps every workflow", () => {
  for (const [workflow, space] of WORKFLOW_SPACES) assert.equal(spaceOf(workflow, { robotReturn: "home" }), space, workflow);
  // Robot settings belong to the space they were opened from.
  for (const space of ["home", "plans", "photos", "activity"]) assert.equal(spaceOf("robot", { robotReturn: space }), space);
  assert.deepEqual(SPACE_ROOT, { home: "none", plans: "plans", photos: "photos", activity: "runs" });
});

test("parentOf gives one Back rule", () => {
  const ready = createGalleryState("ready");
  const at = (workflow, patch = {}) => parentOf({ ...ready, workflow, ...patch });
  const rows = [
    [at("rooms"), "none"],
    [at("plan"), "plans"],
    [at("plan", { planOrigin: "home" }), "none"],
    [at("areas"), "plans"],
    // A redraw goes back to its saved area; a new drawing to Your areas, whatever area was selected before.
    [at("draw", { areaDraft: { ...ready.areaDraft, id: "entryway" } }), "areaReview"],
    [at("draw", { selection: { ...ready.selection, areaId: "entryway" }, areaDraft: { ...ready.areaDraft, id: null } }), "areas"],
    // A new area's review goes back to its drawing, a saved one's to the list.
    [at("areaReview"), "draw"],
    [at("areaReview", { areaDraft: { ...ready.areaDraft, id: "entryway" } }), "areas"],
    [at("photos"), null], [at("photos", { photoFromActivity: true }), "runs"],
    [at("history"), "runs"],
    [at("robot", { robotReturn: "home" }), "none"],
    [at("robot", { robotReturn: "plans" }), "plans"],
    [at("robot", { robotReturn: "activity" }), "runs"],
    // Robot settings go back to the place they were opened from, not its root.
    [at("robot", { robotReturn: "home", places: { ...ready.places, home: "rooms" } }), "rooms"],
    [at("robot", { robotReturn: "plans", places: { ...ready.places, plans: "areas" } }), "areas"],
    [at("robot", { robotReturn: "photos" }), "photos"],
    [at("none"), null],
    [at("plans"), null],
    [at("runs"), null],
  ];
  assert.deepEqual(rows.map(([actual]) => actual), rows.map(([, expected]) => expected));
});

test("a new area's review steps back to its drawing without asking; a discard leaves for the list or Home", () => {
  const ready = createGalleryState("ready");
  const drawn = { ...ready.draw, dirty: true, circles: [{ x: 1, y: 1, radius: 0.3 }] };
  const review = (patch = {}) => ({ ...ready, workflow: "areaReview", areaFromList: true, draw: drawn, ...patch });
  const back = reduceWorkspace(review(), { type: "dismiss-top-layer" });
  assert.deepEqual([back.workflow, back.dialog, back.draw.circles], ["draw", null, drawn.circles]);
  assert.equal(reduceWorkspace(back, { type: "dismiss-top-layer" }).dialog, "discardDraft");
  const saved = { areaDraft: { ...ready.areaDraft, id: "entryway", dirty: true } };
  assert.equal(reduceWorkspace(review(saved), { type: "dismiss-top-layer" }).dialog, "discardDraft");
  for (const patch of [{}, saved]) {
    assert.equal(reduceWorkspace(review(patch), { type: "discard-draft" }).workflow, "areas");
    assert.equal(reduceWorkspace(review({ ...patch, areaFromList: false }), { type: "discard-draft" }).workflow, "none");
  }
});

test("open-space keeps each space's place", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "open-workflow", workflow: "plans" });
  store.dispatch({ type: "select-plan", planId: "daily" });
  store.dispatch({ type: "open-space", space: "home" });
  assert.equal(store.value.workflow, "none");
  store.dispatch({ type: "open-space", space: "activity" });
  assert.equal(store.value.workflow, "runs");
  store.dispatch({ type: "open-space", space: "plans" });
  assert.deepEqual([store.value.workflow, store.value.selection.planId], ["plan", "daily"]);
  assert.deepEqual(store.value.places, { home: "none", plans: "plan", photos: "photos", activity: "runs" });
  // A new plan has no Run view to come back to, so its space opens at the picker.
  store.dispatch({ type: "select-plan", planId: null });
  store.dispatch({ type: "open-space", space: "home" });
  store.dispatch({ type: "open-space", space: "plans" });
  assert.equal(store.value.workflow, "plans");
});

test("the Home tab reaches Home after Plans opened the area pages Home was left at", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  const where = () => [store.value.workflow, store.value.areaOrigin];
  store.dispatch({ type: "open-workflow", workflow: "areas" });
  store.dispatch({ type: "open-space", space: "plans" });
  store.dispatch({ type: "open-workflow", workflow: "areas" });
  assert.deepEqual(where(), ["areas", "plans"]);
  store.dispatch({ type: "open-space", space: "home" });
  assert.equal(store.value.workflow, "none");
  // Plans is still where it was left, and still its own.
  store.dispatch({ type: "open-space", space: "plans" });
  assert.deepEqual(where(), ["areas", "plans"]);
  store.dispatch({ type: "dismiss-top-layer" });
  assert.equal(store.value.workflow, "plans");
});

test("the Home tab asks before it leaves an area drawn in Plans, also after Home was left at a drawing", () => {
  for (const page of ["draw", "areaReview"]) {
    const store = new WorkspaceStore(createGalleryState("ready"));
    store.dispatch({ type: "open-workflow", workflow: "draw" });
    store.dispatch({ type: "open-space", space: "plans" });
    store.dispatch({ type: "open-workflow", workflow: "areas" });
    store.dispatch({ type: "open-workflow", workflow: "draw" });
    store.dispatch({ type: "transition", draw: { ...store.value.draw, dirty: true } });
    if (page === "areaReview") store.dispatch({ type: "open-workflow", workflow: page });
    store.dispatch({ type: "open-space", space: "home" });
    assert.deepEqual([store.value.workflow, store.value.areaOrigin, store.value.dialog], [page, "plans", "discardDraft"]);
  }
});

test("Back from a new area's review drops a drawing made on a floor that changed, as the arrow does", () => {
  const ready = createGalleryState("ready");
  const review = { ...ready, workflow: "areaReview", areaDraftFloorToken: "old", draw: { ...ready.draw, dirty: true, circles: [{ x: 1, y: 1, radius: 0.3 }] } };
  assert.equal(review.resources.areas.status, "ready");
  for (const intent of [{ type: "dismiss-top-layer" }, { type: "open-workflow", workflow: "draw" }]) {
    const { workflow, draw, areaDraftFloorToken } = reduceWorkspace(review, intent);
    assert.deepEqual([workflow, draw.circles, areaDraftFloorToken], ["draw", [], null]);
  }
});

test("open-space with a dirty plan draft asks to discard", () => {
  has(run("plan-dirty", [{ type: "open-space", space: "home" }]), { workflow: "plan", planView: "edit", dialog: "discardDraft" });
  has(run("plan-dirty", [{ type: "open-robot-settings" }]), { workflow: "plan", dialog: "discardDraft" });
  has(run("plan-dirty", [{ type: "open-run", runId: "run-1" }]), { workflow: "plan", dialog: "discardDraft" });
  has(run("draw", [{ type: "open-space", space: "activity" }]), { workflow: "draw", dialog: "discardDraft" });
  // Its own tab goes to the space's first page, so it asks too.
  has(run("plan-dirty", [{ type: "open-space", space: "plans" }]), { workflow: "plan", dialog: "discardDraft" });
});

test("leaving a saved map always returns live", () => {
  for (const [leave, workflow] of [
    [{ type: "dismiss-top-layer" }, "runs"],
    [{ type: "open-space", space: "home" }, "none"],
    [{ type: "open-workflow", workflow: "runs" }, "runs"],
  ]) {
    const store = new WorkspaceStore(createGalleryState("ready"));
    store.dispatch({ type: "open-workflow", workflow: "history" });
    store.dispatch({ type: "set-history", historyId: "saved-one" });
    store.dispatch({ type: "transition", comparisonActive: true });
    assert.deepEqual([store.value.dataMode, store.value.workflow], ["history", "history"], leave.type);
    store.dispatch(leave);
    const { dataMode, comparisonActive, selection } = store.value;
    assert.deepEqual([store.value.workflow, dataMode, comparisonActive, selection.floorId, selection.historyId],
      [workflow, "live", false, "current", null], leave.type);
  }
});

test("robot settings return to the space they were opened from", () => {
  for (const [workflow, back] of [["none", "none"], ["plans", "plans"], ["photos", "photos"]]) {
    const store = new WorkspaceStore(createGalleryState("ready"));
    store.dispatch({ type: "open-workflow", workflow });
    store.dispatch({ type: "open-robot-settings" });
    assert.deepEqual([store.value.workflow, store.value.robotReturn], ["robot", spaceOf(workflow, store.value)], workflow);
    store.dispatch({ type: "dismiss-top-layer" });
    assert.equal(store.value.workflow, back, workflow);
    assert.equal(store.value.places[spaceOf(workflow, store.value)], back, workflow);
  }
  // Robot settings are not a place: the space keeps what was open before.
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "open-workflow", workflow: "photos" });
  store.dispatch({ type: "open-robot-settings" });
  store.dispatch({ type: "open-space", space: "home" });
  store.dispatch({ type: "open-space", space: "activity" });
  assert.equal(store.value.workflow, "runs");
  store.dispatch({ type: "open-space", space: "photos" });
  assert.equal(store.value.workflow, "photos");
});

test("opening a place leaves Full map, even the place already open", () => {
  const cases = [
    ["robot", { type: "open-robot-settings" }, "robot"],
    ["plans", { type: "open-space", space: "plans" }, "plans"],
    ["none", { type: "open-robot-settings" }, "robot"],
    ["none", { type: "open-run", runId: "run-1" }, "runs"],
  ];
  for (const [workflow, intent, after] of cases) {
    const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow, fullMap: true, precisionOpen: true });
    store.dispatch(intent);
    assert.deepEqual([store.value.workflow, store.value.fullMap, store.value.precisionOpen], [after, false, false], `${workflow} ${intent.type}`);
  }
  // Outside Full map, the place already open is left as it is.
  const open = { ...createGalleryState("ready"), workflow: "robot" };
  assert.equal(reduceWorkspace(open, { type: "open-robot-settings" }), open);
});

test("a new robot or user starts every space at its root", () => {
  const store = new WorkspaceStore(createGalleryState("ready"));
  store.dispatch({ type: "open-workflow", workflow: "plans" });
  store.dispatch({ type: "open-workflow", workflow: "areas" });
  store.dispatch({ type: "open-robot-settings" });
  store.dispatch({ type: "dismiss-top-layer" });
  store.dispatch({ type: "open-workflow", workflow: "draw" });
  assert.deepEqual([store.value.workflow, store.value.places.plans, store.value.robotReturn], ["draw", "draw", "plans"]);
  // EffectController's context reset: a new generation, Home, and every space at its root.
  store.dispatch({ type: "transition", generation: store.value.generation + 1, workflow: "none", places: SPACE_ROOT, robotReturn: "home" });
  assert.deepEqual([store.value.places, store.value.robotReturn], [SPACE_ROOT, "home"]);
  store.dispatch({ type: "open-space", space: "plans" });
  assert.equal(store.value.workflow, "plans");
});

test("open-run opens Activity on that run", () => {
  const store = new WorkspaceStore(createGalleryState("plans"));
  store.dispatch({ type: "open-run", runId: "run-1" });
  assert.deepEqual([store.value.workflow, store.value.selection.runId], ["runs", "run-1"]);
});

test("a removed plan room moves only in Edit, onto a room the plan lacks", () => {
  const edit = (planView) => ({ ...createGalleryState("plan-run-room-missing"), planView });
  const store = new WorkspaceStore(edit("run"));
  const before = store.value;
  store.dispatch({ type: "relink-room", roomId: "room-gone", toRoomId: "room-new" });
  assert.equal(store.value, before, "Run never changes the plan");

  const editState = edit("edit");
  const kept = editState.planDraft.rooms[0].roomId;
  const editing = new WorkspaceStore({ ...editState, planDraft: { ...editState.planDraft, occupancySensors: {
    [kept]: "binary_sensor.kept", "room-gone": "binary_sensor.moved", "room-new": "binary_sensor.parked",
  } } });
  for (const intent of [
    { type: "relink-room", roomId: "room-absent", toRoomId: "room-new" },
    { type: "relink-room", roomId: "room-gone", toRoomId: kept },
  ]) {
    const unchanged = editing.value;
    editing.dispatch(intent);
    assert.equal(editing.value, unchanged, intent.toRoomId);
  }
  editing.dispatch({ type: "toggle-room", roomId: "room-new" });
  editing.dispatch({ type: "toggle-room", roomId: "room-new" });
  assert.deepEqual(editing.value.planDraft.parkedRooms.map((room) => room.roomId), ["room-new"]);
  editing.dispatch({ type: "relink-room", roomId: "room-gone", toRoomId: "room-new" });
  const { rooms, parkedRooms, occupancySensors, dirty } = editing.value.planDraft;
  // It keeps its settings and saved schedule; the old room's progress stays behind.
  const gone = editState.planDraft.rooms.find((room) => room.roomId === "room-gone");
  assert.deepEqual(rooms.at(-1), { roomId: "room-new", cleaningMode: "vacuum", coverageSetting: "quick", cadence: gone.cadence });
  assert.equal(gone.cadence.coverageEveryN, 3);
  assert.deepEqual([parkedRooms, dirty], [[], true]);
  // The room's sensor moves with it, so Save, which sends only the plan's rooms' sensors, keeps it.
  assert.deepEqual(occupancySensors, { [kept]: "binary_sensor.kept", "room-new": "binary_sensor.moved" });
});

test("a room off the map never names the Run blocker", () => {
  const state = createGalleryState("plan-run-room-missing");
  const plan = state.resources.plans.value.plans.find((candidate) => candidate.id === state.selection.planId);
  const named = plan.rooms[0].roomId;
  const blocked = (roomId) => ({ ...plan, rooms: plan.rooms.map((room) =>
    room.roomId === roomId ? { ...room, cadenceReasons: ["room_not_on_current_map"] } : room) });
  // The removed room comes last; put a blocker on it and on a named room.
  const both = { ...blocked("room-gone"), rooms: blocked("room-gone").rooms.map((room) =>
    room.roomId === named ? { ...room, cadenceReasons: ["identity_changed"] } : room) };
  assert.equal(roomBlocker(state, blocked("room-gone")), null);
  assert.equal(roomBlocker(state, { ...both, rooms: [...both.rooms].reverse() }).jump.roomId, named);
});
