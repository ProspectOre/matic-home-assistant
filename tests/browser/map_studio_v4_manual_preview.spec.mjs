import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: `export { MaticBackend } from "./frontend/map-studio-v4/backend";
      export { QueueActionController } from "./frontend/map-studio-v4/queue-action-controller";
      export { EffectController } from "./frontend/map-studio-v4/effects";
      export { MAX_ROOM_SEQUENCE_SIZE } from "./frontend/map-studio-v4/contracts"; export { toggleRoom } from "./frontend/map-studio-v4/room-selection";
      export { WorkspaceStore, manualRoomPreviewKey, selectGoToRoomAction } from "./frontend/map-studio-v4/state";
      export { notice } from "./frontend/map-studio-v4/contracts";
      export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
      export { syntheticEntry } from "./frontend/map-studio-v4-review/synthetic-fixtures";`,
    resolveDir: process.cwd(),
  },
  bundle: true, format: "esm", write: false,
});

const preview = (entryId = "synthetic-entry", token = "a", mode = "vacuum") => ({
  entryId, floorToken: "f".repeat(64), previewToken: token.repeat(64),
  rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: mode, coverageSetting: "standard", cadenceReasons: [] }],
  blocker: null,
});

async function setupEffects(page, { initialPreview = null, previewProvider } = {}) {
  await page.route("**/manual-preview-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  await page.evaluate(async ({ initialPreview, providerSource }) => {
    const { EffectController, WorkspaceStore, createGalleryState, manualRoomPreviewKey } = await import("/manual-preview-test.js");
    const galleryState = createGalleryState("rooms");
    const base = { ...galleryState, selection: {
      ...galleryState.selection,
      roomIds: ["room-a"],
      roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" }],
    } };
    const state = {
      ...base,
      manualRoomPreview: initialPreview
        ? { status: "ready", value: {
            key: manualRoomPreviewKey(base),
            generation: base.generation, floorKey: "1:1:true",
            missionKey: `1:true:${"a".repeat(64)}`, preview: initialPreview,
          }, problem: null }
        : { status: "idle", value: null, problem: null },
    };
    const store = new WorkspaceStore(state);
    const projection = { host: state.host, activity: state.activity, batteryPercent: 92, robotLabel: "Synthetic",
      robots: state.robots, language: "en", userKey: "manual-preview-test", entryKey: "synthetic-entry",
      vacuumEntityId: "vacuum.synthetic" };
    window.manualPreviewHarness = { state, store, projection, calls: [], previews: [], pending: [], serviceReleases: [],
      previewCountAtService: [], effects: null, accessDenied: null };
    window.manualPreviewHarness.queueScope = (snapshot = store.value) => ({
      ownerUserKey: snapshot.owner?.userKey ?? null,
      ownerEntryKey: snapshot.owner?.entryKey ?? null,
      entryId: snapshot.selection.entryId,
      floorId: snapshot.selection.floorId,
      generation: snapshot.generation,
      catalog: snapshot.resources.plans.status === "ready" ? snapshot.resources.plans.value : null,
      revision: snapshot.queueScopeRevision,
    });
    window.manualPreviewHarness.previewProvider = new Function(`return (${providerSource})`)();
    window.manualPreviewHarness.effectsDependencies = {
      setAccessDeniedHandler: (callback) => { window.manualPreviewHarness.accessDenied = callback; },
      catalog: async () => new Promise(() => {}),
      history: async () => state.resources.history.value,
      plans: async () => state.resources.plans.value,
      areas: async () => state.resources.areas.value,
      scene: async () => ({ scene: state.resources.scene.value, revision: 7, floorCoherent: true }),
      pose: async () => state.resources.pose.value,
      previewRoomSequence: async (...args) => {
        const h = window.manualPreviewHarness;
        h.previews.push(args.slice(0, 3));
        return await h.previewProvider();
      },
      service: async (...args) => {
        const h = window.manualPreviewHarness;
        h.calls.push(args);
        h.previewCountAtService.push(h.previews.length);
        if (h.holdService) await new Promise((resolve, reject) => {
          h.serviceReleases.push({ resolve, reject });
          h.releaseService = () => h.releaseServiceAt(0);
          h.releaseServiceAt = (index = 0) => h.serviceReleases.splice(index, 1)[0]?.resolve();
          h.rejectServiceAt = (index = 0, error = new Error("synthetic service transport failure")) =>
            h.serviceReleases.splice(index, 1)[0]?.reject(error);
        });
        if (h.serviceError) throw h.serviceError;
      },
      dispose() {},
    };
    window.manualPreviewHarness.effects = new EffectController(store, window.manualPreviewHarness.effectsDependencies);
    window.manualPreviewHarness.effects.sync(projection);
    window.manualPreviewHarness.waitQueueController = async () => {
      const harness = window.manualPreviewHarness;
      for (let index = 0; index < 200; index += 1) {
        if (harness.store.value.queueControllerStatus === "ready") return;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      throw new Error("queue controller did not become ready");
    };
  }, { initialPreview, providerSource: previewProvider?.toString() ?? `async () => (${JSON.stringify(preview())})` });
  return page;
}

async function setupPreviewWireHarness(page, moduleName, deadlineDelays) {
  await page.route(`**/${moduleName}`, (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  await page.evaluate(async ({ moduleName, deadlineDelays }) => {
    const { MaticBackend } = await import(`/${moduleName}`);
    const nativeSetTimeout = window.setTimeout.bind(window);
    let deadlineCount = 0;
    window.setTimeout = ((callback, delay, ...args) => {
      if (delay !== 15_000) return nativeSetTimeout(callback, delay, ...args);
      const fastDelay = deadlineDelays[deadlineCount] ?? deadlineDelays.at(-1);
      deadlineCount += 1;
      return nativeSetTimeout(callback, fastDelay, ...args);
    });
    const calls = [];
    const pending = [];
    const response = (token) => ({ context: {}, response: {
      entry_id: "synthetic-entry", floor_token: "f".repeat(64), preview_token: token.repeat(64),
      rooms: [{ room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
      mission_boundaries: [], blocker: null,
    } });
    const connection = { sendMessagePromise: async (message) => {
      calls.push(message);
      return await new Promise(resolve => pending.push(resolve));
    } };
    const args = ["vacuum.synthetic", [{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }], false];
    const waitForCalls = async (count) => {
      for (let i = 0; i < 200 && calls.length < count; i += 1) await new Promise(resolve => nativeSetTimeout(resolve, 1));
    };
    window.previewWireHarness = {
      createBackend: () => new MaticBackend(() => ({ connection })),
      calls, pending, response, args, waitForCalls,
      restore: () => { window.setTimeout = nativeSetTimeout; },
    };
  }, { moduleName, deadlineDelays });
}

test("@safety uses the HA websocket response envelope and sends a read-only scheduled preview", async ({ page }) => {
  await page.route("**/backend-contract-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { MaticBackend } = await import("/backend-contract-test.js");
    let message, boundaries = [];
    const hass = { connection: { sendMessagePromise: async (request) => {
      message = request;
      return { context: {}, response: {
        entry_id: "synthetic-entry", floor_token: "f".repeat(64), preview_token: "a".repeat(64),
        rooms: [{ room_id: "room-a", name: "Kitchen", cleaning_mode: "mop", coverage_setting: "heavy_duty", cadence_reasons: ["mop_due"] },
          { room_id: "room-b", name: "Hall", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }], mission_boundaries: boundaries, blocker: null,
      } };
    } } };
    const backend = new MaticBackend(() => hass);
    const request = [{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }];
    const parsed = await backend.previewRoomSequence("vacuum.synthetic", request, true);
    // Rooms alone run as one mission, so a room sequence has no part break.
    boundaries = [1];
    const partBreak = await backend.previewRoomSequence("vacuum.synthetic", request, true).catch((error) => error.code);
    backend.dispose();
    return { message, parsed, partBreak };
  });
  expect(result.message).toEqual({
    type: "call_service", domain: "matic_robot", service: "preview_room_sequence",
    target: { entity_id: "vacuum.synthetic" },
    service_data: { rooms: [{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }],
      use_room_schedule: true, override_room_schedule: true },
    return_response: true,
  });
  expect(result.parsed.floorToken).toBe("f".repeat(64));
  expect(result.parsed.rooms[0]).toMatchObject({ roomId: "room-a", cleaningMode: "mop", coverageSetting: "heavy_duty", cadenceReasons: ["mop_due"] });
  expect({ boundaries: "missionBoundaries" in result.parsed, partBreak: result.partBreak }).toEqual({ boundaries: false, partBreak: "invalid-room-sequence-preview" });
});

test("@safety accepts 100 rooms and rejects larger preview requests before calling Home Assistant", async ({ page }) => {
  await page.route("**/room-limit-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { MAX_ROOM_SEQUENCE_SIZE, MaticBackend } = await import("/room-limit-test.js");
    const calls = [];
    const rooms = Array.from({ length: MAX_ROOM_SEQUENCE_SIZE }, (_, index) => ({
      room: `room-${index + 1}`, cleaning_mode: "vacuum", coverage_setting: "standard",
    }));
    const response = {
      context: {},
      response: {
        entry_id: "synthetic-entry", floor_token: "f".repeat(64), preview_token: "a".repeat(64),
        rooms: rooms.map((room, index) => ({
          room_id: room.room, name: `Room ${index + 1}`, cleaning_mode: room.cleaning_mode,
          coverage_setting: room.coverage_setting, cadence_reasons: [],
        })),
        mission_boundaries: [], blocker: null,
      },
    };
    const backend = new MaticBackend(() => ({ connection: { sendMessagePromise: async (message) => {
      calls.push(message);
      return response;
    } } }));
    await backend.previewRoomSequence("vacuum.synthetic", rooms, true);
    let errorCode = null;
    try {
      await backend.previewRoomSequence("vacuum.synthetic", [...rooms, {
        room: "room-over-limit", cleaning_mode: "vacuum", coverage_setting: "standard",
      }], true);
    } catch (error) {
      errorCode = error.code;
    }
    backend.dispose();
    return { limit: MAX_ROOM_SEQUENCE_SIZE, validCalls: calls.length, errorCode };
  });
  expect(result).toEqual({ limit: 100, validCalls: 1, errorCode: "invalid-room-sequence-preview-request" });
});

test("@safety keeps manual selection and plan drafts within the service room limit", async ({ page }) => {
  await page.route("**/room-state-limit-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { MAX_ROOM_SEQUENCE_SIZE, WorkspaceStore, createGalleryState, manualRoomPreviewKey, toggleRoom } = await import("/room-state-limit-test.js");
    const room = (roomId) => ({ roomId, cleaningMode: "vacuum", coverageSetting: "standard" });
    const selected = Array.from({ length: MAX_ROOM_SEQUENCE_SIZE - 1 }, (_, index) => room(`room-${index + 1}`));
    const base = createGalleryState("ready");
    const manual = new WorkspaceStore({
      ...base,
      workflow: "rooms",
      selection: { ...base.selection, roomIds: selected.map((candidate) => candidate.roomId), roomSettings: selected },
    });
    toggleRoom(manual, "room-100");
    toggleRoom(manual, "room-101");
    const invalidManual = new WorkspaceStore({
      ...manual.value,
      selection: {
        ...manual.value.selection,
        roomIds: [...manual.value.selection.roomIds, "room-101"],
        roomSettings: [...manual.value.selection.roomSettings, room("room-101")],
      },
    });

    const plan = new WorkspaceStore({
      ...base,
      workflow: "plan",
      planDraft: { ...base.planDraft, rooms: selected },
    });
    plan.dispatch({ type: "toggle-room", roomId: "room-100" });
    plan.dispatch({ type: "toggle-room", roomId: "room-101" });
    plan.dispatch({ type: "patch-plan-draft", patch: {
      rooms: [...plan.value.planDraft.rooms, room("room-101")],
    } });
    return {
      manualCount: manual.value.selection.roomIds.length,
      oversizedPreviewKey: manualRoomPreviewKey(invalidManual.value),
      planCount: plan.value.planDraft.rooms.length,
      limit: MAX_ROOM_SEQUENCE_SIZE,
    };
  });
  expect(result).toEqual({ manualCount: 100, oversizedPreviewKey: null, planCount: 100, limit: 100 });
});

test("@safety allows only a strict subset reduction when patching an oversized saved plan", async ({ page }) => {
  await page.route("**/legacy-draft-limit-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { WorkspaceStore, createGalleryState } = await import("/legacy-draft-limit-test.js");
    const rooms = Array.from({ length: 102 }, (_, index) => ({
      roomId: `legacy-room-${index + 1}`, cleaningMode: "vacuum", coverageSetting: "standard",
    }));
    const savedPlan = {
      id: "legacy-plan", name: "Legacy", enabled: true, runBehavior: "ordered", rooms,
      roomOrder: rooms.map(room => room.roomId), returnToBase: true, finishCurrentRoom: false,
      finishCurrentRoomThreshold: 50,
    };
    const base = createGalleryState("ready");
    const initial = {
      ...base, workflow: "plan",
      resources: { ...base.resources, plans: { status: "ready", value: { ...base.resources.plans.value, plans: [savedPlan] }, problem: null } },
      planDraft: { ...base.planDraft, id: savedPlan.id, name: savedPlan.name, rooms, dirty: false },
    };
    const legacy = new WorkspaceStore(initial);
    legacy.dispatch({ type: "patch-plan-draft", patch: { rooms: rooms.slice(1) } });
    const afterReduction = legacy.value.planDraft.rooms.length;
    legacy.dispatch({ type: "patch-plan-draft", patch: { rooms } });

    const fresh = new WorkspaceStore({ ...initial, planDraft: { ...initial.planDraft, id: null, name: "New plan" } });
    fresh.dispatch({ type: "patch-plan-draft", patch: { rooms: rooms.slice(0, 101) } });
    return {
      reducedCount: afterReduction,
      rejectedReadditionCount: legacy.value.planDraft.rooms.length,
      oversizedNewPlanCount: fresh.value.planDraft.rooms.length,
    };
  });
  expect(result).toEqual({ reducedCount: 101, rejectedReadditionCount: 101, oversizedNewPlanCount: 102 });
});

test("@safety serializes concurrent requests and skips an aborted queued waiter", async ({ page }) => {
  await page.route("**/backend-queue-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { MaticBackend } = await import("/backend-queue-test.js");
    const calls = [];
    const pending = [];
    let active = 0;
    let maximumActive = 0;
    const response = (token) => ({ context: {}, response: {
      entry_id: "synthetic-entry", floor_token: "f".repeat(64), preview_token: token.repeat(64),
      rooms: [{ room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
      mission_boundaries: [], blocker: null,
    } });
    const connection = { sendMessagePromise: async (message) => {
      calls.push(message);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      return await new Promise(resolve => pending.push(value => { active -= 1; resolve(value); }));
    } };
    const backend = new MaticBackend(() => ({ connection }));
    const args = ["vacuum.synthetic", [{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }], false];
    const a = backend.previewRoomSequence(...args);
    const canceled = new AbortController();
    const b = backend.previewRoomSequence(...args, canceled.signal).catch(error => error.name);
    const c = backend.previewRoomSequence(...args);
    await new Promise(resolve => setTimeout(resolve, 0));
    canceled.abort();
    pending[0](response("a"));
    await a;
    for (let i = 0; i < 20 && calls.length < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    pending[1](response("c"));
    await Promise.all([b, c]);
    const afterCanceled = calls.length;

    const d = backend.previewRoomSequence(...args);
    const e = backend.previewRoomSequence(...args);
    const f = backend.previewRoomSequence(...args);
    for (let i = 0; i < 20 && calls.length < 3; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    pending[2](response("d"));
    await d;
    for (let i = 0; i < 20 && calls.length < 4; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    pending[3](response("e"));
    await e;
    for (let i = 0; i < 20 && calls.length < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    pending[4](response("f"));
    await f;
    backend.dispose();
    return { calls: calls.length, afterCanceled, maximumActive };
  });
  expect(result).toEqual({ calls: 5, afterCanceled: 2, maximumActive: 1 });
});

test("@safety a timed-out preview releases its turn without letting its late response release a newer turn", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-preview-timeout-test.js", [30, 300, 300, 30, 300]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const backend = h.createBackend();
    const { args, calls, pending, response, waitForCalls } = h;
    try {
      const first = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      await waitForCalls(1);
      const second = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      const third = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);

      const firstError = await first;
      await waitForCalls(2);
      const callsAfterTimeout = calls.length;
      // Keep the first transport unresolved until the second turn is active.
      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 5));
      const callsAfterLateFirst = calls.length;
      pending[1](response("b"));
      const secondToken = await second;
      await waitForCalls(3);
      pending[2](response("c"));
      const thirdToken = await third;

      const canceled = new AbortController();
      const fourth = backend.previewRoomSequence(...args, canceled.signal).then(() => "resolved", error => error.name);
      await waitForCalls(4);
      const fifth = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      canceled.abort();
      const fourthError = await fourth;
      await waitForCalls(5);
      const callsAfterAbortedDeadline = calls.length;
      pending[3](response("d"));
      await new Promise(resolve => setTimeout(resolve, 5));
      const callsAfterLateAbortedFirst = calls.length;
      pending[4](response("e"));
      const fifthToken = await fifth;
      return { firstError, callsAfterTimeout, callsAfterLateFirst, secondToken, thirdToken, fourthError,
        callsAfterAbortedDeadline, callsAfterLateAbortedFirst, fifthToken, totalCalls: calls.length };
    } finally {
      backend.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "preview-timeout", callsAfterTimeout: 2,
    callsAfterLateFirst: 2, secondToken: "b".repeat(64), thirdToken: "c".repeat(64), fourthError: "AbortError",
    callsAfterAbortedDeadline: 5, callsAfterLateAbortedFirst: 5, fifthToken: "e".repeat(64), totalCalls: 5 });
});

test("@safety aborting an active preview releases its FIFO turn before its wire settles", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-preview-abort-turn-test.js", [1_000]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const backend = h.createBackend();
    const { args, calls, pending, response, waitForCalls } = h;
    try {
      const canceled = new AbortController();
      const first = backend.previewRoomSequence(...args, canceled.signal)
        .then(() => "resolved", error => error.name);
      await waitForCalls(1);
      const second = backend.previewRoomSequence(...args).then(value => value.previewToken);
      const third = backend.previewRoomSequence(...args).then(value => value.previewToken);

      canceled.abort();
      const firstError = await first;
      await waitForCalls(2);
      const callsBeforeLateFirst = calls.length;
      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 5));
      const callsAfterLateFirst = calls.length;
      pending[1](response("b"));
      const secondToken = await second;
      await waitForCalls(3);
      pending[2](response("c"));
      const thirdToken = await third;
      return { firstError, callsBeforeLateFirst, callsAfterLateFirst, secondToken, thirdToken, totalCalls: calls.length };
    } finally {
      backend.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "AbortError", callsBeforeLateFirst: 2, callsAfterLateFirst: 2,
    secondToken: "b".repeat(64), thirdToken: "c".repeat(64), totalCalls: 3 });
});

test("@safety aborted unresolved previews stay charged against the wire cap until each settles", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-preview-abort-wire-cap-test.js", [1_000]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const backend = h.createBackend();
    const { args, calls, pending, response, waitForCalls } = h;
    try {
      const firstAbort = new AbortController();
      const first = backend.previewRoomSequence(...args, firstAbort.signal)
        .then(() => "resolved", error => error.name === "AbortError" ? error.name : error.code ?? error.name);
      await waitForCalls(1);
      const secondAbort = new AbortController();
      const second = backend.previewRoomSequence(...args, secondAbort.signal)
        .then(() => "resolved", error => error.name === "AbortError" ? error.name : error.code ?? error.name);

      firstAbort.abort();
      const firstError = await first;
      await waitForCalls(2);
      secondAbort.abort();
      const secondError = await second;
      const blockedBeforeSettle = await backend.previewRoomSequence(...args)
        .then(() => "resolved", error => error.code ?? error.name);
      const callsAtCap = calls.length;

      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 0));
      const retryAbort = new AbortController();
      const retry = backend.previewRoomSequence(...args, retryAbort.signal)
        .then(() => "resolved", error => error.name === "AbortError" ? error.name : error.code ?? error.name);
      await waitForCalls(3);
      retryAbort.abort();
      const retryError = await retry;
      const blockedWithOneSlotUsed = await backend.previewRoomSequence(...args)
        .then(() => "resolved", error => error.code ?? error.name);
      const callsAfterRetry = calls.length;

      pending[1](response("b"));
      await new Promise(resolve => setTimeout(resolve, 0));
      const retryAfterSecondSettle = backend.previewRoomSequence(...args).then(value => value.previewToken);
      await waitForCalls(4);
      pending[2](response("c"));
      pending[3](response("d"));
      const retryAfterSecondSettleToken = await retryAfterSecondSettle;
      return { firstError, secondError, blockedBeforeSettle, callsAtCap, blockedWithOneSlotUsed,
        callsAfterRetry, retryError, retryAfterSecondSettleToken, totalCalls: calls.length };
    } finally {
      pending.forEach((resolve, index) => resolve(response(String.fromCharCode(97 + index))));
      backend.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "AbortError", secondError: "AbortError", blockedBeforeSettle: "preview-unavailable",
    callsAtCap: 2, blockedWithOneSlotUsed: "preview-unavailable", callsAfterRetry: 3,
    retryError: "AbortError", retryAfterSecondSettleToken: "d".repeat(64), totalCalls: 4 });
});

test("@safety a queued preview deadline expires without breaking the FIFO reservation", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-queued-preview-timeout-test.js", [90, 25, 500, 500]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const backend = h.createBackend();
    const { args, calls, pending, response, waitForCalls } = h;
    try {
      const first = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      await waitForCalls(1);
      const second = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      const third = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      const secondError = await second;
      await new Promise(resolve => setTimeout(resolve, 5));
      const callsBeforeFirstDeadline = calls.length;
      const firstError = await first;
      await waitForCalls(2);
      const fourth = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 5));
      const callsAfterLateFirst = calls.length;
      pending[1](response("c"));
      const thirdToken = await third;
      await waitForCalls(3);
      pending[2](response("d"));
      const fourthToken = await fourth;
      return { firstError, secondError, callsBeforeFirstDeadline, callsAfterLateFirst, thirdToken, fourthToken, totalCalls: calls.length };
    } finally {
      backend.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "preview-timeout", secondError: "preview-timeout",
    callsBeforeFirstDeadline: 1, callsAfterLateFirst: 2, thirdToken: "c".repeat(64),
    fourthToken: "d".repeat(64), totalCalls: 3 });
});

test("@safety unresolved preview wires are capped per connection and a settled orphan frees a slot", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-preview-wire-cap-test.js", [30, 100, 300, 500]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const backend = h.createBackend();
    const { args, calls, pending, response, waitForCalls } = h;
    try {
      const first = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      await waitForCalls(1);
      const second = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      const third = backend.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      const firstError = await first;
      const secondError = await second;
      const thirdError = await third;
      const callsAtWireLimit = calls.length;

      // Both timed-out transports remain outstanding until one settles.
      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 0));
      const fresh = backend.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      await waitForCalls(3);
      pending[2](response("d"));
      const freshToken = await fresh;
      return { firstError, secondError, thirdError, callsAtWireLimit, freshToken, totalCalls: calls.length };
    } finally {
      backend.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "preview-timeout", secondError: "preview-timeout",
    thirdError: "preview-unavailable", callsAtWireLimit: 2, freshToken: "d".repeat(64), totalCalls: 3 });
});

test("@safety preview wire cap survives backend disposal while orphaned RPCs remain unresolved", async ({ page }) => {
  await setupPreviewWireHarness(page, "backend-preview-dispose-cap-test.js", [40, 120, 400, 600]);
  const result = await page.evaluate(async () => {
    const h = window.previewWireHarness;
    const { args, calls, pending, response, waitForCalls } = h;
    const backendA = h.createBackend();
    let backendB;
    try {
      const first = backendA.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      await waitForCalls(1);
      const second = backendA.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      const firstError = await first;
      const secondError = await second;
      backendA.dispose();

      backendB = h.createBackend();
      const blockedError = await backendB.previewRoomSequence(...args).then(() => "resolved", error => error.code ?? error.name);
      const callsAtCap = calls.length;
      pending[0](response("a"));
      await new Promise(resolve => setTimeout(resolve, 0));
      const fresh = backendB.previewRoomSequence(...args).then(value => value.previewToken, error => error.code ?? error.name);
      await waitForCalls(3);
      pending[2](response("d"));
      const freshToken = await fresh;
      return { firstError, secondError, blockedError, callsAtCap, freshToken, totalCalls: calls.length };
    } finally {
      backendA.dispose();
      backendB?.dispose();
      h.restore();
    }
  });
  expect(result).toEqual({ firstError: "preview-timeout", secondError: "preview-timeout",
    blockedError: "preview-unavailable", callsAtCap: 2, freshToken: "d".repeat(64), totalCalls: 3 });
});

test("@safety a generation and selection change discard old responses before admitting the latest preview", async ({ page }) => {
  const completed = await setupEffects(page, { previewProvider: async () => new Promise(resolve => { window.manualPreviewHarness.pending.push(resolve); }) });
  const result = await completed.evaluate(async () => {
    const h = window.manualPreviewHarness;
    // Let the first request attach its resolver before invalidating its generation.
    for (let i = 0; i < 20 && h.pending.length < 1; i++) await new Promise(resolve => setTimeout(resolve, 0));
    const generation = h.store.value.generation;
    h.store.replace({ ...h.store.value, generation: generation + 1 });
    for (let i = 0; i < 20 && h.pending.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 0));
    h.pending[0]({ entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "b".repeat(64), rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] }], blocker: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    const afterGenerationLate = h.store.value.manualRoomPreview.value?.preview.previewToken ?? null;
    h.store.replace({ ...h.store.value, selection: { ...h.store.value.selection,
      roomSettings: [{ roomId: "room-a", cleaningMode: "mop", coverageSetting: "standard" }] } });
    for (let i = 0; i < 20 && h.pending.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 0));
    h.pending[1]({ entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "c".repeat(64), rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] }], blocker: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    const afterSelectionLate = h.store.value.manualRoomPreview.value?.preview.previewToken ?? null;
    h.pending[2]({ entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "d".repeat(64), rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "mop", coverageSetting: "standard", cadenceReasons: [] }], blocker: null });
    for (let i = 0; i < 20 && h.store.value.manualRoomPreview.value?.preview.previewToken !== "d".repeat(64); i++) await new Promise(resolve => setTimeout(resolve, 0));
    const admitted = h.store.value.manualRoomPreview.value;
    h.effects.dispose();
    return { generationCalls: h.previews.length, afterGenerationLate, afterSelectionLate,
      admittedToken: admitted?.preview.previewToken, admittedGeneration: admitted?.generation,
      currentGeneration: h.store.value.generation };
  });
  expect(result).toMatchObject({ generationCalls: 3, afterGenerationLate: null, afterSelectionLate: null,
    admittedToken: "d".repeat(64), admittedGeneration: result.currentGeneration });
});

test("go to room is offered for one room and sends only that room, with no preview", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const { selectGoToRoomAction } = await import("/manual-preview-test.js");
    const h = window.manualPreviewHarness;
    const one = selectGoToRoomAction(h.store.value);
    const two = selectGoToRoomAction({ ...h.store.value,
      selection: { ...h.store.value.selection, roomIds: ["room-a", "room-b"] } });
    const busy = selectGoToRoomAction({ ...h.store.value, activity: "cleaning" });
    const previewsBefore = h.previews.length;
    await h.effects.executeAction("go-to-room");
    const output = { one: one && { id: one.id, enabled: one.enabled, labelKey: one.labelKey },
      two, busy, previews: h.previews.length - previewsBefore,
      calls: h.calls.map(([domain, service, data, entityId]) => [domain, service, data, entityId]) };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({
    one: { id: "go-to-room", enabled: true, labelKey: "v4_action_go_to_room" },
    two: null,
    busy: null,
    previews: 0,
    calls: [["matic_robot", "go_to_room", { room: "room-a" }, "vacuum.synthetic"]],
  });
});

test("a queue change is sent only while the robot cleans, and its notice says what happened", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    const queueScope = () => ({ ownerUserKey: h.store.value.owner?.userKey ?? null,
      ownerEntryKey: h.store.value.owner?.entryKey ?? null, entryId: h.store.value.selection.entryId,
      floorId: h.store.value.selection.floorId, generation: h.store.value.generation,
      catalog: h.store.value.resources.plans.value, revision: h.store.value.queueScopeRevision });
    const initial = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: queueScope() };
    await h.effects.executeAction(initial);
    const idle = h.calls.length;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const skip = { ...initial, scope: queueScope() };
    h.holdService = true;
    const sent = h.effects.executeAction(skip);
    for (let i = 0; i < 20 && !h.releaseService; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const pending = h.store.value.queuePending;
    // A second tap while the first is unconfirmed sends nothing.
    await h.effects.executeAction({ ...skip, change: "clean_room_next" });
    h.releaseService();
    h.holdService = false;
    await sent;
    const done = { notice: h.store.value.notice, pending: h.store.value.queuePending };
    // A clean started from Matic Map stays "starting" until its run ends.
    h.store.replace({ ...h.store.value, command: "starting" });
    await h.effects.executeAction({ ...skip, change: "clean_room_next", scope: queueScope() });
    h.store.replace({ ...h.store.value, command: "idle" });
    h.serviceError = Object.assign(new Error("refused"), { translation_domain: "matic_robot", translation_key: "queue_last_room" });
    await h.effects.executeAction({ ...skip, scope: queueScope() });
    const refused = h.store.value.notice;
    h.serviceError = new Error("timeout");
    await h.effects.executeAction({ ...skip, change: "clean_room_again", scope: queueScope() });
    const unconfirmed = h.store.value.notice;
    h.effects.dispose();
    return { idle, pending, done, refused, unconfirmed,
      calls: h.calls.map(([domain, service, data, entityId]) => [domain, service, data, entityId]) };
  });
  expect(result).toEqual({
    idle: 0,
    pending: true,
    done: { notice: { tone: "success", key: "v4_notice_queue_skipped", fallback: "{room} skipped.", placeholders: { room: "Kitchen" } }, pending: false },
    refused: { tone: "error", key: "v4_notice_queue_last_room", fallback: "That's the only room left. Stop the clean instead." },
    unconfirmed: { tone: "warning", key: "v4_notice_queue_unconfirmed", fallback: "The earlier change may still take effect after you check. Another change could repeat it. Check the queue in the Matic app before continuing." },
    calls: [
      ["matic_robot", "skip_room", { room: "room-a" }, "vacuum.synthetic"],
      ["matic_robot", "clean_room_next", { room: "room-a" }, "vacuum.synthetic"],
      ["matic_robot", "skip_room", { room: "room-a" }, "vacuum.synthetic"],
      ["matic_robot", "clean_room_again", { room: "room-a" }, "vacuum.synthetic"],
    ],
  });
});

test("adding a queue room sends the requested room settings", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const state = h.store.value;
    await h.effects.executeAction({
      id: "change-queue", change: "clean_room_again", roomId: "room-a", room: "Kitchen",
      cleaningMode: "mop", coverageSetting: "quick",
      scope: {
        ownerUserKey: state.owner?.userKey ?? null,
        ownerEntryKey: state.owner?.entryKey ?? null,
        entryId: state.selection.entryId,
        floorId: state.selection.floorId,
        generation: state.generation,
        catalog: state.resources.plans.value,
        revision: state.queueScopeRevision,
      },
    });
    const call = h.calls.at(-1);
    h.effects.dispose();
    return call;
  });

  expect(result).toEqual(["matic_robot", "clean_room_again", {
    room: "room-a", cleaning_mode: "mop", coverage_setting: "quick",
  }, "vacuum.synthetic"]);
});

test("a robot change ends a pending queue change, and its late reply changes nothing @household", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const sent = h.effects.executeAction({ id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen",
      scope: h.queueScope() });
    for (let i = 0; i < 20 && !h.releaseService; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const before = h.store.value.queuePending;
    h.effects.sync({ ...h.projection, entryKey: "other-entry", vacuumEntityId: "vacuum.other" });
    const afterSwitch = h.store.value.queuePending;
    h.releaseService();
    await sent;
    const output = { before, afterSwitch, afterReply: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ before: true, afterSwitch: false, afterReply: false, notice: null });
});

test("a connection drop keeps a sent queue change pending until its reply settles", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const state = h.store.value;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen",
      scope: h.queueScope(state) };
    const sent = h.effects.executeAction(action);
    for (let i = 0; i < 20 && !h.releaseService; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeDrop = h.store.value.queuePending;
    h.store.replace({ ...h.store.value, host: { ...h.store.value.host, connected: false } });
    const afterDrop = h.store.value.queuePending;
    h.releaseService();
    await sent;
    const output = { beforeDrop, afterDrop, afterReply: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ beforeDrop: true, afterDrop: true, afterReply: false, notice: null });
});

test("an uncertain timed out action requires explicit recovery and a late reply cannot clear newer work", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((callback, delay, ...args) => nativeSetTimeout(callback, delay === 50_000 ? 20 : delay, ...args));
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    const first = h.effects.executeAction(action);
    for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => nativeSetTimeout(resolve, 0));
    for (let i = 0; i < 100 && h.store.value.queueUncertainToken === null; i += 1) await new Promise((resolve) => nativeSetTimeout(resolve, 1));
    const token = h.store.value.queueUncertainToken;
    const beforeRecovery = { pending: h.store.value.queuePending, token: Boolean(token), calls: h.calls.length };
    await h.effects.executeAction({ id: "acknowledge-queue-uncertain", token, scope: h.queueScope() });
    const afterRecovery = { pending: h.store.value.queuePending, token: h.store.value.queueUncertainToken };
    const second = h.effects.executeAction({ ...action, change: "clean_room_next", scope: h.queueScope() });
    for (let i = 0; i < 20 && h.calls.length < 2; i += 1) await new Promise((resolve) => nativeSetTimeout(resolve, 0));
    h.releaseServiceAt(0);
    await first;
    const afterOldReply = { pending: h.store.value.queuePending, calls: h.calls.length };
    h.releaseServiceAt(0);
    await second;
    const complete = { pending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return { beforeRecovery, afterRecovery, afterOldReply, complete };
  });
  expect(result).toEqual({
    beforeRecovery: { pending: false, token: true, calls: 1 },
    afterRecovery: { pending: false, token: null },
    afterOldReply: { pending: true, calls: 2 },
    complete: { pending: false, notice: "v4_notice_queue_next" },
  });
});

test("a generic transport rejection remains fenced until the owner explicitly checks the queue", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    const sent = h.effects.executeAction(action);
    for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.rejectServiceAt(0, new Error("websocket closed"));
    await sent;
    const uncertain = { pending: h.store.value.queuePending, token: Boolean(h.store.value.queueUncertainToken),
      tone: h.store.value.notice?.tone ?? null, notice: h.store.value.notice?.key ?? null,
      fallback: h.store.value.notice?.fallback ?? null, calls: h.calls.length };
    await h.effects.executeAction({ ...action, change: "clean_room_next", scope: h.queueScope() });
    const stillFenced = h.calls.length;
    h.holdService = false;
    await h.effects.executeAction("stop");
    const stopService = h.calls.at(-1)?.[1] ?? null;
    await h.effects.executeAction({ id: "acknowledge-queue-uncertain", token: h.store.value.queueUncertainToken,
      scope: h.queueScope() });
    const recovered = { pending: h.store.value.queuePending, token: h.store.value.queueUncertainToken };
    h.effects.dispose();
    return { uncertain, stillFenced, stopService, recovered };
  });
  expect(result).toEqual({
    uncertain: { pending: false, token: true, tone: "warning", notice: "v4_notice_queue_unconfirmed",
      fallback: "The earlier change may still take effect after you check. Another change could repeat it. Check the queue in the Matic app before continuing.", calls: 1 },
    stillFenced: 1,
    stopService: "stop_intelligent_cleaning",
    recovered: { pending: false, token: null },
  });
});

test("a post-send integration readback timeout remains uncertain", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.serviceError = Object.assign(new Error("robot readback timed out"), {
      translation_domain: "matic_robot", translation_key: "queue_change_failed",
    });
    await h.effects.executeAction({ id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() });
    const output = { calls: h.calls.length, uncertain: Boolean(h.store.value.queueUncertainToken),
      notice: h.store.value.notice?.key ?? null, tone: h.store.value.notice?.tone ?? null };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ calls: 1, uncertain: true, notice: "v4_notice_queue_unconfirmed", tone: "warning" });
});

test("a battery-only refresh leaves a retained queue action valid", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    h.projection = { ...h.projection, activity: "cleaning", batteryPercent: 51 };
    h.effects.sync(h.projection);
    const revision = h.store.value.queueScopeRevision;
    const sent = h.effects.executeAction(action);
    const output = { battery: h.store.value.batteryPercent, sameRevision: revision === action.scope.revision, calls: h.calls.length };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ battery: 51, sameRevision: true, calls: 1 });
});

test("a robot switch isolates a held queue action from the new robot's pending state", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const state = h.store.value;
    const firstAction = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    const first = h.effects.executeAction(firstAction);
    for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.effects.sync({ ...h.projection, activity: "cleaning", vacuumEntityId: "vacuum.other" });
    const afterSwitch = h.store.value.queuePending;
    const secondAction = { ...firstAction, change: "clean_room_next", scope: h.queueScope() };
    const second = h.effects.executeAction(secondAction);
    for (let i = 0; i < 20 && h.calls.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.releaseServiceAt(0);
    await first;
    const afterOldReply = h.store.value.queuePending;
    h.releaseServiceAt(0);
    await second;
    const output = { afterSwitch, afterOldReply, pending: h.store.value.queuePending,
      calls: h.calls.map((call) => call[3]) };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ afterSwitch: false, afterOldReply: true, pending: false,
    calls: ["vacuum.synthetic", "vacuum.other"] });
});

test("an old owner's late queue reply cannot clear the current owner's operation", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const state = h.store.value;
    const firstAction = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    const first = h.effects.executeAction(firstAction);
    for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.effects.sync({ ...h.projection, userKey: "another-user", activity: "cleaning" });
    h.store.replace({ ...h.store.value, resources: { ...h.store.value.resources, plans: {
      status: "ready", problem: null, value: state.resources.plans.value,
    } } });
    const afterOwnerSwitch = h.store.value.queuePending;
    const secondAction = { ...firstAction, change: "clean_room_next", scope: h.queueScope() };
    const second = h.effects.executeAction(secondAction);
    for (let i = 0; i < 20 && h.calls.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.releaseServiceAt(0);
    await first;
    const afterOldReply = h.store.value.queuePending;
    h.releaseServiceAt(0);
    await second;
    const output = { afterOwnerSwitch, afterOldReply, pending: h.store.value.queuePending,
      calls: h.calls.length, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ afterOwnerSwitch: false, afterOldReply: true, pending: false,
    calls: 2, notice: "v4_notice_queue_next" });
});

for (const transition of ["owner", "robot"]) {
  test(`a sent queue result stays silent after ${transition} identity changes A to B to A`, async ({ page }) => {
    await setupEffects(page);
    const result = await page.evaluate(async (kind) => {
      const h = window.manualPreviewHarness;
      h.store.replace({ ...h.store.value, activity: "cleaning" });
      await h.waitQueueController();
      h.holdService = true;
      const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
      const sent = h.effects.executeAction(action);
      for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      if (kind === "owner") {
        const owner = h.store.value.owner;
        h.store.replace({ ...h.store.value, owner: { ...owner, userKey: "other-user" } });
        h.store.replace({ ...h.store.value, owner });
      } else {
        h.effects.sync({ ...h.projection, vacuumEntityId: "vacuum.other" });
        h.effects.sync(h.projection);
      }
      const pendingAfterReturn = h.store.value.queuePending;
      h.releaseServiceAt(0);
      await sent;
      const output = { pendingAfterReturn, pending: h.store.value.queuePending,
        notice: h.store.value.notice?.key ?? null, calls: h.calls.length };
      h.effects.dispose();
      return output;
    }, transition);
    expect(result).toEqual({ pendingAfterReturn: true, pending: false, notice: null, calls: 1 });
  });
}

for (const transition of ["owner", "access", "floor", "catalog"]) {
  test(`a retained queue action is rejected after ${transition} scope change`, async ({ page }) => {
    await setupEffects(page);
    const result = await page.evaluate(async (transition) => {
      const h = window.manualPreviewHarness;
      h.store.replace({ ...h.store.value, activity: "cleaning" });
      await h.waitQueueController();
      const state = h.store.value;
      const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen",
        scope: h.queueScope(state) };
      if (transition === "owner") {
        h.store.replace({ ...h.store.value, owner: { ...state.owner, userKey: "another-user" } });
        h.store.replace({ ...h.store.value, owner: state.owner });
      }
      else if (transition === "access") h.accessDenied();
      else if (transition === "floor") {
        h.store.replace({ ...h.store.value, selection: { ...state.selection, floorId: "another-floor" } });
        h.store.replace({ ...h.store.value, selection: state.selection });
      } else {
        h.store.replace({ ...h.store.value, resources: { ...state.resources, plans: {
          status: "ready", problem: null, value: structuredClone(state.resources.plans.value),
        } } });
        h.store.replace({ ...h.store.value, resources: state.resources });
      }
      await h.effects.executeAction(action);
      const output = { calls: h.calls.length, queuePending: h.store.value.queuePending,
        notice: h.store.value.notice?.key ?? null };
      h.effects.dispose();
      return output;
    }, transition);
    expect(result.calls).toBe(0);
    expect(result.queuePending).toBe(false);
  });
}

test("a duplicate queue click cannot retire the matching pending service", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const state = h.store.value;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen",
      scope: h.queueScope(state) };
    const sent = h.effects.executeAction(action);
    for (let i = 0; i < 20 && !h.releaseService; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const duplicate = h.effects.executeAction(action);
    await duplicate;
    const whilePending = { queuePending: h.store.value.queuePending, calls: h.calls.length };
    h.releaseService();
    await sent;
    const complete = { queuePending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return { whilePending, complete };
  });
  expect(result).toEqual({ whilePending: { queuePending: true, calls: 1 },
    complete: { queuePending: false, notice: "v4_notice_queue_skipped" } });
});

test("a held queue reply survives controller disposal and reconnects to the remounted controller", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    const { QueueActionController, notice } = await import("/manual-preview-test.js");
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen", scope: h.queueScope() };
    const sent = h.effects.executeAction(action);
    for (let i = 0; i < 20 && h.calls.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const oldEffects = h.effects;
    oldEffects.dispose();
    const detached = { pending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.store.replace({ ...h.store.value, pageActive: true });
    const remountedController = new QueueActionController({ store: h.store, backend: { service: async () => undefined },
      helpers: { notice }, projection: () => ({ entityId: h.projection.vacuumEntityId,
        entryKey: h.projection.entryKey }), allowed: () => true, disposed: () => false });
    const remounted = { pending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    h.releaseServiceAt(0);
    await sent;
    for (let i = 0; i < 20 && h.store.value.queuePending; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    const settled = { pending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null };
    remountedController.dispose();
    h.effects.dispose();
    return { detached, remounted, settled };
  });
  expect(result).toEqual({
    detached: { pending: true, notice: null },
    remounted: { pending: true, notice: null },
    settled: { pending: false, notice: "v4_notice_queue_skipped" },
  });
});

test("a queue action without captured scope is inert", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.effects.executeAction({ id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen" });
    const output = { calls: h.calls.length, pending: h.store.value.queuePending };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ calls: 0, pending: false });
});

test("a floor switch during a queue service clears only its pending state and suppresses its old notice", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    h.holdService = true;
    const state = h.store.value;
    const action = { id: "change-queue", change: "skip_room", roomId: "room-a", room: "Kitchen",
      scope: h.queueScope(state) };
    const sent = h.effects.executeAction(action);
    for (let i = 0; i < 20 && !h.releaseService; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    h.store.replace({ ...h.store.value, selection: { ...h.store.value.selection, floorId: "another-floor" } });
    const stillPending = h.store.value.queuePending;
    h.releaseService();
    await sent;
    const output = { stillPending, queuePending: h.store.value.queuePending, notice: h.store.value.notice?.key ?? null, calls: h.calls.length };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ stillPending: true, queuePending: false, notice: null, calls: 1 });
});

test("@safety preflight dispatches once with a fresh token when the effective preview is unchanged", async ({ page }) => {
  await setupEffects(page, { initialPreview: preview("synthetic-entry", "a"),
    previewProvider: async () => new Promise(resolve => { window.manualPreviewHarness.pending.push(resolve); }) });
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    const first = h.effects.executeAction("clean-rooms");
    for (let i = 0; i < 20 && h.pending.length < 1; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const second = h.effects.executeAction("clean-rooms");
    h.pending[0]({ entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "b".repeat(64), rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] }], blocker: null });
    await Promise.all([first, second]);
    const output = { previewCalls: h.previews.length, previewCountAtService: h.previewCountAtService[0], serviceCalls: h.calls.length,
      service: h.calls[0]?.[1], token: h.calls[0]?.[2]?.preview_token };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ previewCalls: 2, previewCountAtService: 1, serviceCalls: 1, service: "clean_room_sequence", token: "b".repeat(64) });
});

test("@safety changed server preview is shown and blocks motion", async ({ page }) => {
  await setupEffects(page, { initialPreview: preview("synthetic-entry", "a"),
    previewProvider: `async () => (${JSON.stringify(preview("synthetic-entry", "b", "mop"))})` });
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    await h.effects.executeAction("clean-rooms");
    const output = { serviceCalls: h.calls.length, notice: h.store.value.notice?.key,
      mode: h.store.value.manualRoomPreview.value?.preview.rooms[0]?.cleaningMode };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ serviceCalls: 0, notice: "v4_notice_room_preview_changed", mode: "mop" });
});

test("@safety administrator loss discards a late preview without state or notices", async ({ page }) => {
  await setupEffects(page, { previewProvider: async () => new Promise(resolve => { window.manualPreviewHarness.pending.push(resolve); }) });
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    for (let i = 0; i < 20 && h.pending.length < 1; i++) await new Promise(resolve => setTimeout(resolve, 0));
    h.effects.sync({ ...h.projection, host: { ...h.projection.host, administrator: false } });
    h.pending[0]({ entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "c".repeat(64), rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] }], blocker: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    const output = { status: h.store.value.manualRoomPreview.status,
      value: h.store.value.manualRoomPreview.value, notice: h.store.value.notice,
      calls: h.calls.length };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ status: "idle", value: null, notice: null, calls: 0 });
});

test("@safety retrying a failed preview admits a fresh response without exposing the raw error", async ({ page }) => {
  await setupEffects(page, { previewProvider: async () => {
    const h = window.manualPreviewHarness;
    h.attempts = (h.attempts ?? 0) + 1;
    if (h.attempts === 1) throw new Error("synthetic backend rejection detail");
    return { entryId: "synthetic-entry", floorToken: "f".repeat(64), previewToken: "d".repeat(64),
      rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] }],
      blocker: null };
  } });
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    for (let i = 0; i < 20 && h.store.value.manualRoomPreview.status !== "error"; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const before = h.store.value.manualRoomPreview;
    h.store.dispatch({ type: "retry-room-preview" });
    for (let i = 0; i < 20 && h.store.value.manualRoomPreview.status !== "ready"; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const after = h.store.value.manualRoomPreview;
    const output = { before: before.status, attempts: h.attempts, after: after.status,
      token: after.value?.preview.previewToken, notice: h.store.value.notice?.key ?? null };
    h.effects.dispose();
    return output;
  });
  expect(result).toEqual({ before: "error", attempts: 2, after: "ready", token: "d".repeat(64), notice: null });
});

test("@safety saved-plan dispatch carries the refreshed authoritative preview token", async ({ page }) => {
  await page.route("**/saved-plan-token-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/saved-plan-token-test.js");
    const base = createGalleryState("ready");
    const token = "e".repeat(64);
    const catalog = {
      ...base.resources.plans.value,
      plans: base.resources.plans.value.plans.map((plan) => ({
        ...plan, nextRunPreview: { ...plan.nextRunPreview, previewToken: token },
      })),
    };
    const initial = { ...base, workflow: "plan", resources: {
      ...base.resources, plans: { status: "ready", value: catalog, problem: null },
    } };
    const store = new WorkspaceStore(initial);
    const calls = [];
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry],
      plans: async () => catalog,
      history: async () => initial.resources.history.value,
      scene: async () => { throw new DOMException("Aborted", "AbortError"); },
      pose: async () => { throw new DOMException("Aborted", "AbortError"); },
      service: async (...args) => calls.push(args),
      dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92,
      robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
      entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    try {
      await effects.refreshCatalog(true);
      await effects.executeAction("run-plan");
      return { calls, notice: store.value.notice?.key ?? null };
    } finally { effects.dispose(); }
  });
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0][1]).toBe("run_selected_plan");
  expect(result.calls[0][2]).toMatchObject({ plan: "daily", preview_token: "e".repeat(64) });
  expect(result.notice).toBeNull();
});

test("@safety a changed saved-plan preview token updates the preview without starting motion", async ({ page }) => {
  await page.route("**/saved-plan-token-change-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/saved-plan-token-change-test.js");
    const base = createGalleryState("ready");
    const withToken = (token) => ({ ...base.resources.plans.value, plans: base.resources.plans.value.plans.map((plan) => ({
      ...plan, nextRunPreview: { ...plan.nextRunPreview, previewToken: token },
    })) });
    const initialPlans = withToken("a".repeat(64));
    const refreshedPlans = withToken("b".repeat(64));
    const initial = { ...base, workflow: "plan", resources: {
      ...base.resources, plans: { status: "ready", value: initialPlans, problem: null },
    } };
    const store = new WorkspaceStore(initial);
    const calls = [];
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry], plans: async () => refreshedPlans,
      history: async () => initial.resources.history.value,
      scene: async () => { throw new DOMException("Aborted", "AbortError"); },
      pose: async () => { throw new DOMException("Aborted", "AbortError"); },
      service: async (...args) => calls.push(args), dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92,
      robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
      entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    try {
      await effects.refreshCatalog(true);
      await effects.executeAction("run-plan");
      return { calls, notice: store.value.notice?.key,
        token: store.value.resources.plans.value?.plans[0]?.nextRunPreview?.previewToken };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ calls: [],
    notice: "v4_notice_plan_preview_changed",
    token: "b".repeat(64) });
});

test("@safety a saved-plan preview without an authoritative token cannot start", async ({ page }) => {
  await page.route("**/saved-plan-token-missing-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/saved-plan-token-missing-test.js");
    const base = createGalleryState("ready");
    const plans = { ...base.resources.plans.value, plans: base.resources.plans.value.plans.map((plan) => {
      const { previewToken, ...nextRunPreview } = plan.nextRunPreview;
      return { ...plan, nextRunPreview };
    }) };
    const initial = { ...base, workflow: "plan", resources: {
      ...base.resources, plans: { status: "ready", value: plans, problem: null },
    } };
    const store = new WorkspaceStore(initial);
    let calls = 0;
    const effects = new EffectController(store, { service: async () => { calls += 1; }, dispose() {} });
    try {
      await effects.executeAction("run-plan");
      return { calls, notice: store.value.notice?.key };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ calls: 0,
    notice: "v4_notice_plan_preview_missing" });
});
