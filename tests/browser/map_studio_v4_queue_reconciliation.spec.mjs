import { expect, test } from "@playwright/test";
import { setupEffects } from "./manual_preview_harness.mjs";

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
    await sent;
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
