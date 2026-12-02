import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

import { entryFor, flush, sceneResponse } from "./workspace-test-environment.mjs";

const sourceDir = fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url));
const moduleSources = new Map();
let gateSequence = 0;
const dataUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

async function holdModule(name, failModule) {
  const compile = (contents, plugins = []) => build({
    stdin: { contents, resolveDir: sourceDir, loader: "ts" },
    bundle: true, write: false, platform: "node", format: "esm", target: "es2022", plugins,
  });
  if (!moduleSources.has(name)) {
    const module = await compile(`export * from "./${name}";`);
    moduleSources.set(name, dataUrl(module.outputFiles[0].text));
  }
  const gate = Promise.withResolvers();
  const gateKey = `__maticModuleGate${++gateSequence}`;
  globalThis[gateKey] = gate.promise;
  const body = failModule ? 'throw new Error("simulated module failure");'
    : `export * from ${JSON.stringify(moduleSources.get(name))};`;
  const stub = dataUrl(`await globalThis[${JSON.stringify(gateKey)}];\n${body}`);
  const compiled = await compile(`
    export { EffectController } from "./effects";
    export { WorkspaceStore as Store } from "./state";
    export { createGalleryState, withGalleryRoomPreview } from "../map-studio-v4-review/gallery-state";`, [
    { name: "held-effects-module", setup(compiler) {
      compiler.onResolve({ filter: /^\.\// }, (args) => args.path === `./${name}` ? { path: stub, external: true } : null);
    } },
  ]);
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  globalThis.window = {
    addEventListener() {}, removeEventListener() {}, setTimeout: () => 1, clearTimeout() {},
    setInterval: () => 1, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} },
  };
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const restore = () => {
    gate.resolve();
    globalThis.window = savedWindow;
    globalThis.document = savedDocument;
    delete globalThis[gateKey];
  };
  return { ...await import(dataUrl(compiled.outputFiles[0].text)), gate, restore };
}

// Mock timers only for the case that exercises the chunk timeout.
const heldPlanController = async (t, failModule = false, { stallPlans = false } = {}) => {
  const { EffectController, Store, gate, restore } = await holdModule("plans-effects", failModule);
  const store = new Store();
  const entry = entryFor();
  const plan = { ...store.value.planDraft, id: "saved-plan", name: "Saved", enabled: true, roomOrder: [], nextRunPreview: { previewToken: "a".repeat(64), blocker: null, steps: [], missionBoundaries: [] } };
  const plans = { selectedPlan: plan.id, plans: [plan] };
  const service = Promise.withResolvers();
  const calls = [];
  let planReads = 0;
  const effects = new EffectController(store, {
    catalog: async () => [entry], history: async () => ({ entryId: entry.entryId, floors: [] }),
    scene: async () => sceneResponse("live"), pose: () => new Promise(() => {}),
    plans: async () => { planReads += 1; return plans; },
    service: (_domain, name) => { calls.push(name); return name === "run_selected_plan" ? service.promise : Promise.resolve(); },
    dispose() {},
  });
  t.after(() => {
    service.resolve(); effects.dispose(); restore();
  });
  effects.sync({
    userKey: "owner", entryKey: entry.entryId, vacuumEntityId: "vacuum.robot", activity: "idle",
    host: { ...store.value.host, connected: true, administrator: true, robotConnected: true, robotCount: 1 },
    robots: [], language: "en",
  });
  await flush();
  if (stallPlans) t.mock.timers.enable({ apis: ["setTimeout"] });
  store.replace({ ...store.value,
    workflow: "plan", activity: "idle", command: "idle",
    selection: { ...store.value.selection, planId: plan.id },
    planDraft: { ...store.value.planDraft, id: plan.id, enabled: true },
    resources: { ...store.value.resources, plans: { status: "ready", value: plans, problem: null } },
  });
  // Entering the plan loads the Plans effects chunk, as on a panel.
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  planReads = 0;
  return { effects, store, gate, service, calls, planReads: () => planReads };
};
const waitFor = async (predicate) => {
  for (let i = 0; i < 40 && !predicate(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(predicate(), "expected asynchronous module continuation");
};

test("a held plan module claims pending immediately and coalesces duplicate Run clicks", async (t) => {
  const f = await heldPlanController(t);
  const first = f.effects.executeAction("run-plan");
  assert.equal(f.store.value.command, "pending");
  assert.equal(f.store.value.pendingAction, "run-plan");
  await f.effects.executeAction("run-plan");
  assert.equal(f.planReads(), 0);
  assert.deepEqual(f.calls, []);
  f.gate.resolve();
  await waitFor(() => f.calls.includes("run_selected_plan"));
  assert.equal(f.planReads(), 1);
  assert.deepEqual(f.calls, ["run_selected_plan"]);
  f.service.resolve();
  await first;
});

test("a held plan module cannot start after its workflow, draft, generation or owner is retired", async (t) => {
  for (const retire of ["leave", "draft", "undo draft", "return to plan", "generation", "dispose"]) await t.test(retire, async (subtest) => {
    const f = await heldPlanController(subtest);
    const action = f.effects.executeAction("run-plan");
    const original = f.store.value;
    if (retire === "leave" || retire === "return to plan") f.store.replace({ ...f.store.value, workflow: "none" });
    if (retire === "draft" || retire === "undo draft") f.store.replace({ ...f.store.value, planDraft: { ...f.store.value.planDraft, name: "Changed" } });
    if (retire === "undo draft" || retire === "return to plan") {
      f.store.replace({ ...f.store.value, workflow: original.workflow, planDraft: original.planDraft });
    }
    if (retire === "generation") f.store.replace({ ...f.store.value, generation: f.store.value.generation + 1, command: "idle" });
    if (retire === "dispose") f.effects.dispose();
    f.service.resolve();
    f.gate.resolve();
    await action;
    assert.equal(f.planReads(), 0);
    assert.deepEqual(f.calls, []);
  });
});

test("editing a plan frees Run immediately and its cancelled check cannot clear a fresh click", async (t) => {
  const f = await heldPlanController(t);
  const original = f.store.value.planDraft;
  const old = f.effects.executeAction("run-plan");
  f.store.replace({ ...f.store.value, planDraft: { ...original, name: "Edited" } });
  assert.equal(f.store.value.command, "idle");
  f.store.replace({ ...f.store.value, planDraft: original });
  const next = f.effects.executeAction("run-plan");
  f.gate.resolve();
  f.service.resolve();
  await Promise.all([old, next]);
  assert.equal(f.planReads(), 1);
  assert.deepEqual(f.calls, ["run_selected_plan"]);
});

test("a Plans effects chunk still loading after 20 seconds fails the plans read with Try again's reload", async (t) => {
  const f = await heldPlanController(t, false, { stallPlans: true });
  const read = f.effects.loadPlans();
  t.mock.timers.tick(19_999);
  await flush();
  assert.equal(f.store.value.resources.plans.status, "ready");
  t.mock.timers.tick(1);
  assert.equal(await read, null);
  assert.deepEqual([f.store.value.resources.plans.status, f.store.value.resources.plans.problem], ["error", "plan-module-unavailable"]);
  assert.equal(f.planReads(), 0);
});

test("plan-module failure reports only to the captured workflow", async (t) => {
  for (const leave of [false, true]) await t.test(leave ? "left" : "current", async (subtest) => {
    const f = await heldPlanController(subtest, true);
    const action = f.effects.executeAction("run-plan");
    if (leave) f.store.replace({ ...f.store.value, workflow: "none" });
    f.gate.resolve();
    await action;
    assert.equal(f.store.value.command, "idle");
    assert.equal(f.store.value.notice?.key ?? null, leave ? null : "v4_notice_plan_preview_refresh_failed");
    assert.deepEqual(f.calls, []);
  });
});

test("settling an old managed start cannot release a newer pending write", async (t) => {
  const f = await heldPlanController(t);
  const action = f.effects.executeAction("run-plan");
  f.gate.resolve();
  await waitFor(() => f.calls.includes("run_selected_plan"));
  await f.effects.executeAction("stop");
  f.store.replace({ ...f.store.value, command: "pending", pendingAction: "save-plan" });
  f.service.resolve();
  await action;
  assert.equal(f.store.value.command, "pending");
  assert.equal(f.store.value.pendingAction, "save-plan");
});

const heldRoomController = async (t, failModule = false, areaReview = false) => {
  const { EffectController, Store, createGalleryState, withGalleryRoomPreview, gate, restore } =
    await holdModule("room-preview-controller", failModule);
  const base = createGalleryState("ready");
  const initial = areaReview ? {
    ...base,
    workflow: "areaReview",
    areaDraft: { ...base.areaDraft, id: null, name: "Desk" },
    draw: { ...base.draw, dirty: true, circles: [{ x: 1, y: 2, radius: 0.3 }] },
  } : withGalleryRoomPreview({ ...base, workflow: "rooms", selection: {
    ...base.selection, roomIds: ["room-a"],
    roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" }],
  } });
  const store = new Store(initial);
  const service = Promise.withResolvers();
  const calls = [];
  let previews = 0;
  let reviewedAreas = 0;
  const effects = new EffectController(store, {
    catalog: () => new Promise(() => {}),
    previewRoomSequence: async (_entityId, entries) => {
      previews += 1;
      const previewRooms = entries.map((entry) => ({ roomId: entry.room,
        name: entry.room === "room-a" ? "Kitchen" : entry.room,
        cleaningMode: entry.cleaning_mode, coverageSetting: entry.coverage_setting,
        cadenceReasons: [] }));
      return {
        entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
        rooms: previewRooms,
        entries: previewRooms,
        blocker: null,
      };
    },
    reviewTransientArea: async () => { reviewedAreas += 1; return { areaRef: "synthetic", name: "Desk" }; },
    service: (_domain, name, data, entityId) => { calls.push({ name, data, entityId }); return service.promise; },
    dispose() {},
  });
  const projection = {
    userKey: "owner", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.robot", activity: "idle",
    host: initial.host, robots: initial.robots, language: "en", batteryPercent: 92, robotLabel: "Synthetic",
  };
  effects.sync(projection);
  t.after(() => {
    service.resolve(); effects.dispose(); restore();
  });
  return { effects, store, gate, service, calls, projection, previews: () => previews,
    reviewedAreas: () => reviewedAreas };
};

test("a one-time area click is retired by outline and robot changes during module load", async (t) => {
  for (const retire of ["outline-aba", "robot-aba"]) await t.test(retire, async (subtest) => {
    const f = await heldRoomController(subtest, false, true);
    const before = f.store.value;
    const action = f.effects.executeAction("clean-area-once");
    if (retire === "outline-aba") {
      f.store.replace({ ...before, draw: { ...before.draw, circles: [] } });
      f.store.replace({ ...f.store.value, draw: before.draw });
    } else {
      f.effects.sync({ ...f.projection, vacuumEntityId: "vacuum.replacement" });
      f.effects.sync(f.projection);
    }
    f.gate.resolve();
    await action;
    assert.equal(f.reviewedAreas(), 0, "the click cannot review a later outline or robot");
    assert.deepEqual(f.calls, []);
  });
});

test("an admitted room click waits for its module and duplicate clicks start only once", async (t) => {
  const f = await heldRoomController(t);
  const first = f.effects.executeAction("clean-rooms");
  const duplicate = f.effects.executeAction("clean-rooms");
  assert.equal(f.previews(), 0);
  assert.deepEqual(f.calls, []);
  f.gate.resolve();
  await waitFor(() => f.calls.length > 0);
  assert.equal(f.previews(), 1, "the click must still perform a fresh server preflight");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0], { name: "clean_room_sequence", entityId: "vacuum.robot", data: {
    entries: [{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "quick",
      smart_stop: false, smart_stop_threshold: 50 }],
    use_room_schedule: true, override_room_schedule: false, return_to_base: true, preview_token: "b".repeat(64),
  } });
  f.service.resolve();
  await Promise.all([first, duplicate]);
});

test("a room click waiting for its module is retired by changed admission boundaries", async (t) => {
  for (const retire of ["workflow-aba", "selection-aba", "owner-aba", "entity-aba", "generation", "retry", "dispose"]) {
    await t.test(retire, async (subtest) => {
      const f = await heldRoomController(subtest);
      const before = f.store.value;
      const action = f.effects.executeAction("clean-rooms");
      if (retire === "workflow-aba") {
        f.store.dispatch({ type: "open-workflow", workflow: "plan" });
        f.store.dispatch({ type: "open-workflow", workflow: "rooms" });
      }
      if (retire === "selection-aba") {
        f.store.replace({ ...f.store.value, selection: { ...before.selection, roomIds: ["room-b"] } });
        f.store.replace({ ...f.store.value, selection: before.selection });
      }
      if (retire === "owner-aba") {
        f.store.replace({ ...f.store.value, owner: { ...before.owner, userKey: "another-owner" } });
        f.store.replace({ ...f.store.value, owner: before.owner });
      }
      if (retire === "entity-aba") {
        f.effects.sync({ ...f.projection, vacuumEntityId: "vacuum.replacement" });
        f.effects.sync(f.projection);
      }
      if (retire === "generation") f.store.replace({ ...f.store.value, generation: before.generation + 1 });
      if (retire === "retry") f.store.dispatch({ type: "retry-room-preview" });
      if (retire === "dispose") f.effects.dispose();
      f.service.resolve();
      f.gate.resolve();
      await action;
      assert.deepEqual(f.calls, [], "the retired click cannot dispatch after loading");
    });
  }
});

test("a room click reports a failed controller import without dispatching", async (t) => {
  const f = await heldRoomController(t, true);
  const action = f.effects.executeAction("clean-rooms");
  f.gate.resolve();
  await action;
  assert.equal(f.previews(), 0);
  assert.deepEqual(f.calls, []);
  assert.equal(f.store.value.manualRoomPreview.status, "error");
});

test("blocked and empty room admissions never preflight or dispatch after the module loads", async (t) => {
  for (const denied of ["blocked", "empty"]) await t.test(denied, async (subtest) => {
    const f = await heldRoomController(subtest);
    const resource = f.store.value.manualRoomPreview;
    f.store.replace({ ...f.store.value, manualRoomPreview: { ...resource, value: { ...resource.value, preview: {
      ...resource.value.preview,
      ...(denied === "blocked" ? { blocker: "unavailable-room" } : { rooms: [] }),
    } } } });
    const action = f.effects.executeAction("clean-rooms");
    f.gate.resolve();
    await action;
    assert.equal(f.previews(), 0);
    assert.deepEqual(f.calls, []);
  });
});

test("loaded room actions still coalesce duplicates and retire a click on navigation", async (t) => {
  const f = await heldRoomController(t);
  const warmup = f.effects.executeAction("clean-rooms");
  f.gate.resolve();
  f.service.resolve();
  await warmup;
  await waitFor(() => f.store.value.manualRoomPreview.status === "ready");
  f.calls.length = 0;
  const first = f.effects.executeAction("clean-rooms");
  const duplicate = f.effects.executeAction("clean-rooms");
  await Promise.all([first, duplicate]);
  assert.equal(f.calls.length, 1);
  await waitFor(() => f.store.value.manualRoomPreview.status === "ready");
  const retired = f.effects.executeAction("clean-rooms");
  f.store.dispatch({ type: "open-workflow", workflow: "plan" });
  f.store.dispatch({ type: "open-workflow", workflow: "rooms" });
  await retired;
  assert.equal(f.calls.length, 1, "returning to Rooms cannot restore the old click");
});
