import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: `export { EffectController } from "./frontend/map-studio-v4/effects";
    export { WorkspaceStore, canEditCoordinates, canStartMotion } from "./frontend/map-studio-v4/state";
    export { MaticBackend } from "./frontend/map-studio-v4/backend";
    export { syntheticEntry, syntheticAreas, syntheticHistory, syntheticPlans, syntheticScene } from "./frontend/map-studio-v4-review/synthetic-fixtures";`, resolveDir: process.cwd() },
  bundle: true, format: "esm", write: false,
});

test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== "chromium", "Workspace fallback contract runs once in Chromium");
});

async function setup(page, failureMode) {
  await page.route("**/workspace-fallback.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  await page.evaluate(async mode => {
    const { EffectController, WorkspaceStore, canEditCoordinates, canStartMotion, MaticBackend,
      syntheticEntry, syntheticAreas, syntheticHistory, syntheticPlans, syntheticScene } = await import("/workspace-fallback.js");
    const originalSetInterval = window.setInterval.bind(window);
    const originalClearInterval = window.clearInterval.bind(window);
    const originalFetch = window.fetch.bind(window);
    const intervals = new Map();
    const clearedIntervals = [];
    let nextInterval = 1;
    window.setInterval = (callback, delay) => {
      const id = nextInterval++;
      intervals.set(id, { callback, delay });
      return id;
    };
    window.clearInterval = id => {
      clearedIntervals.push(id);
      intervals.delete(id);
    };

    const entry = { ...syntheticEntry(), runnerLocked: true, planRunning: true };
    const wireEntry = {
      entry_id: entry.entryId, scene_url: entry.sceneUrl,
      history_url: entry.historyUrl, areas_url: entry.areasUrl, plans_url: entry.plansUrl,
      map_revision: entry.mapRevision, map_floor_coherent: entry.mapFloorCoherent,
      map_session_verified: entry.mapSessionVerified, map_session_key: entry.mapSessionKey,
      map_block_reason: entry.mapBlockReason, runner_locked: true, stop_settle_pending: entry.stopSettlePending,
      plan_running: true, native_reconciliation_pending: entry.nativeReconciliationPending,
      native_session_active: entry.nativeSessionActive, map_complete: entry.mapComplete,
      map_truncated: entry.mapTruncated, selected_floor_ordinal: entry.selectedFloorOrdinal,
      map_floor_ordinal: entry.mapFloorOrdinal, history_count: entry.historyCount,
      history_floor_count: entry.historyFloorCount, map_health: entry.health,
      stream_failures: entry.streamFailures, bootstrap_state: entry.bootstrapState,
      bootstrap_photo_seen: entry.bootstrapPhotoSeen, bootstrap_structure_seen: entry.bootstrapStructureSeen,
      bootstrap_failures: entry.bootstrapFailures,
    };
    let savedPlans = syntheticPlans();
    let poseX = 0;
    let poseObservedAt = 1_800_000_000;
    let poseAge = 0;
    let releasePoseResponse;
    const poseResponses = [];
    const stats = { planCalls: 0, hassFetchWithAuthCalls: 0, rawFetchCalls: 0, snapshotCalls: 0, subscribeCalls: 0,
      activeSubscriptions: 0, unsubscribeCalls: 0, poseResponses };
    window.fetch = (...args) => {
      stats.rawFetchCalls += 1;
      return originalFetch(...args);
    };
    const realBackend = new MaticBackend(() => ({
      fetchWithAuth: async (path, init) => {
        stats.hassFetchWithAuthCalls += 1;
        if (init.credentials !== "same-origin" || init.cache !== "no-store") throw new Error("REST request omitted HA backend options");
        if (path === "/api/matic_robot/slam_pose/synthetic-entry") {
          poseResponses.push({ path, x: poseX, signal: init.signal });
          if (mode === "pose-pending") await new Promise(resolve => { releasePoseResponse = resolve; });
          if (mode === "pose-delayed") await new Promise(resolve => setTimeout(resolve, 6_000));
          if (mode === "pose-403") return new Response("", { status: 403 });
          if (mode === "pose-404") return new Response("", { status: 404 });
          return new Response(JSON.stringify({
            position: [poseX, 0], heading: 0, source: "exact_pose", scene_revision: 7,
            scene_epoch: "synthetic-scene-epoch", map_floor_coherent: true, map_session_key: entry.mapSessionKey,
            pose_age_seconds: poseAge, observed_at: poseObservedAt,
          }), { status: 200 });
        }
        if (path !== "/api/matic_robot/slam_entries") throw new Error(`unexpected REST fallback path: ${path}`);
        return new Response(JSON.stringify({ entries: [wireEntry] }), { status: 200 });
      },
    }));
    // Keep the real authenticated REST catalog path while making unrelated map
    // resources deterministic and synthetic for this transport integration.
    const backend = {
      catalog: signal => realBackend.catalog(signal),
      scene: async () => ({ scene: syntheticScene(), revision: 7, floorCoherent: true, notModified: false }),
      pose: (entryId, signal) => realBackend.pose(entryId, signal),
      history: async () => syntheticHistory(),
      plans: async () => { stats.planCalls += 1; return structuredClone(savedPlans); },
      areas: async () => syntheticAreas(),
      dispose: () => realBackend.dispose(),
    };
    const subscriptions = new Set();
    let allowPush = !["subscription-unsupported", "pose-404", "pose-delayed", "pose-403", "pose-pending"].includes(mode);
    let releaseSubscribe;
    let lateAckRetired = false;
    const connection = {
      sendMessagePromise: async message => {
        if (message.type?.startsWith("frontend/")) throw new Error("no user data in this harness");
        stats.snapshotCalls += 1;
        if (mode === "snapshot-unsupported") throw Object.assign(new Error("unsupported command"), { code: "unknown_command" });
        if (mode === "snapshot-pending") return await new Promise(() => {});
        return {
          schema: 1, capabilities: { snapshot: 1 }, epoch: "synthetic-epoch", sequence: 0,
          coherence_generation: 1, revisions: { workspace: 0, status: 0, scene: 7, plans: 0, areas: 0, history: 0 },
          entry_id: message.entry_id,
          identity: { entry_id: message.entry_id, floor_mission_id: 12, floor_verified: true },
          status: { state: "ready", reason: null, retryable: false },
          payload: { available: true, entry: wireEntry },
        };
      },
      subscribeMessage: async () => {
        stats.subscribeCalls += 1;
        if (mode === "subscription-late-ack" && lateAckRetired) throw Object.assign(new Error("unsupported subscription"), { code: "unknown_command" });
        if (!allowPush) throw Object.assign(new Error("unsupported subscription"), { code: "unknown_command" });
        if (mode === "subscription-pending") return await new Promise(() => {});
        if (mode === "subscription-late-ack") await new Promise(resolve => { releaseSubscribe = resolve; });
        stats.activeSubscriptions += 1;
        const marker = {};
        subscriptions.add(marker);
        return () => {
          if (subscriptions.delete(marker)) {
            stats.activeSubscriptions -= 1;
            stats.unsubscribeCalls += 1;
          }
        };
      },
    };
    const projection = { host: { connected: true, administrator: true, robotConnected: true, robotCount: 1 },
      activity: "idle", batteryPercent: 50, language: "en", userKey: "synthetic-user",
      vacuumEntityId: "vacuum.synthetic", entryKey: entry.entryId, robotLabel: "Matic",
      robots: [{ entryId: entry.entryId, label: "Matic" }] };
    const store = new WorkspaceStore();
    const controller = new EffectController(store, backend, mode === "no-transport" ? null : connection);
    controller.sync(projection);
    window.fallbackHarness = { controller, store, projection, stats, intervals, clearedIntervals,
      updateSavedPlan: (name, cleaningMode) => {
        savedPlans.plans[0].name = name;
        savedPlans.plans[0].nextRunPreview.steps[0].cleaningMode = cleaningMode;
        const mopDue = cleaningMode === "vacuum_and_mop";
        savedPlans.plans[0].rooms[0].cadenceProgress = {
          mopProgress: mopDue ? 1 : 0, coverageProgress: 0, mopDue, coverageDue: false,
          nextMopIn: mopDue ? 1 : 2, nextCoverageIn: null,
          reasons: mopDue ? ["mop_due"] : [],
        };
      },
      invokeCatalogPoll: async () => {
        const interval = [...intervals.values()].find(item => item.delay === 5000);
        if (!interval) throw new Error("catalog polling interval was not registered");
        interval.callback();
        await new Promise(resolve => setTimeout(resolve, 0));
      },
      moveRobot: x => { poseX = x; poseObservedAt += 1; },
      setPoseAge: age => { poseAge = age; },
      releasePoseResponse: () => releasePoseResponse?.(),
      releaseSubscribe: () => { lateAckRetired = true; releaseSubscribe?.(); },
      setFloor: floorId => store.dispatch({ type: "set-floor", floorId }),
      recoverPush: () => {
        allowPush = true;
        controller.sync({ ...projection, host: { ...projection.host, robotConnected: false } });
        controller.sync(projection);
      },
      guards: () => ({ managedLock: store.value.managedLock,
        canEdit: canEditCoordinates(store.value), canStart: canStartMotion(store.value) }),
      loseAdministrator: () => controller.sync({ ...projection,
        host: { ...projection.host, administrator: false } }),
      dispose: () => {
        controller.dispose();
        window.setInterval = originalSetInterval;
        window.clearInterval = originalClearInterval;
        window.fetch = originalFetch;
      } };
  }, failureMode);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.hassFetchWithAuthCalls)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.resources.entry?.entryId)).toBe("synthetic-entry");
}

for (const held of ["snapshot-pending", "subscription-pending"]) {
  test(`${held} leaves authenticated polling active after its deadline`, async ({ page }) => {
    await page.clock.install();
    await setup(page, held);
    const before = await page.evaluate(() => ({ guards: window.fallbackHarness.guards(),
      restCalls: window.fallbackHarness.stats.hassFetchWithAuthCalls }));
    await page.clock.fastForward(10_001);
    await page.clock.fastForward(35_000);
    await page.evaluate(() => {
      const h = window.fallbackHarness;
      const poll = [...h.intervals.values()].find(item => item.delay === 5000);
      poll.callback();
    });
    await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.hassFetchWithAuthCalls)).toBeGreaterThan(before.restCalls);
    const after = await page.evaluate(() => {
      const h = window.fallbackHarness;
      return { guards: h.guards(), intervals: h.intervals.size, rawFetchCalls: h.stats.rawFetchCalls,
        snapshotCalls: h.stats.snapshotCalls, subscribeCalls: h.stats.subscribeCalls };
    });
    expect(after.guards).toEqual(before.guards);
    expect(after.intervals).toBe(1);
    expect(after.rawFetchCalls).toBe(0);
    expect(held === "snapshot-pending" ? after.snapshotCalls : after.subscribeCalls).toBe(1);
    await page.evaluate(() => window.fallbackHarness.dispose());
    expect(await page.evaluate(() => window.fallbackHarness.intervals.size)).toBe(0);
  });
}

test("unsupported pose push polls moving position through authenticated REST and stops on recovery", async ({ page }) => {
  await page.clock.install();
  await setup(page, "subscription-unsupported");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  expect(await page.evaluate(() => window.fallbackHarness.store.value.resources.pose.value.position)).toEqual([0, 0]);
  await page.evaluate(() => window.fallbackHarness.moveRobot(0.25));
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(2);
  expect(await page.evaluate(() => window.fallbackHarness.stats.poseResponses[1].x)).toBe(0.25);
  expect(await page.evaluate(() => window.fallbackHarness.stats.rawFetchCalls)).toBe(0);
  await page.evaluate(() => window.fallbackHarness.dispose());
  await page.clock.fastForward(2_000);
  expect(await page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(2);
});

test("older hosts returning 404 back off pose fallback requests", async ({ page }) => {
  await page.clock.install();
  await setup(page, "pose-404");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.clock.fastForward(10_000);
  expect(await page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("a delayed cache response loses freshness in transit", async ({ page }) => {
  await page.clock.install();
  await setup(page, "pose-delayed");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.clock.fastForward(6_000);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.resources.pose.status)).toBe("ready");
  expect(await page.evaluate(() => window.fallbackHarness.store.value.resources.pose.value.position)).toBeNull();
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("authorization denial stops pose fallback until access recovery", async ({ page }) => {
  await page.clock.install();
  await setup(page, "pose-403");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.clock.fastForward(10_000);
  expect(await page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("fallback stops on a saved floor and resumes on the current floor", async ({ page }) => {
  await page.clock.install();
  await setup(page, "subscription-unsupported");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.resources.pose.status)).toBe("ready");
  await page.evaluate(() => window.fallbackHarness.setFloor("history-floor"));
  await page.clock.fastForward(2_000);
  const away = await page.evaluate(() => ({ floor: window.fallbackHarness.store.value.selection.floorId,
    responses: window.fallbackHarness.stats.poseResponses.map(item => item.signal.aborted) }));
  expect(away, JSON.stringify(away)).toMatchObject({ floor: "history-floor", responses: [false] });
  await page.evaluate(() => window.fallbackHarness.setFloor("current"));
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(2);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("late subscription acknowledgement cannot retire timed-out pose fallback", async ({ page }) => {
  await page.clock.install();
  await setup(page, "subscription-late-ack");
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.subscribeCalls)).toBe(1);
  await page.clock.fastForward(11_100);
  expect(await page.evaluate(() => window.fallbackHarness.stats.subscribeCalls)).toBeGreaterThan(0);
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.evaluate(() => window.fallbackHarness.releaseSubscribe());
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(2);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("pose fallback uses the shared freshness admission for stale samples", async ({ page }) => {
  await page.clock.install();
  await setup(page, "subscription-unsupported");
  await page.evaluate(() => window.fallbackHarness.setPoseAge(6));
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  expect(await page.evaluate(() => window.fallbackHarness.store.value.map.exactPose)).toBe(false);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("healthy pose push recovery retires the REST fallback", async ({ page }) => {
  await page.clock.install();
  await setup(page, "subscription-unsupported");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.evaluate(() => window.fallbackHarness.recoverPush());
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.activeSubscriptions)).toBe(1);
  await page.clock.fastForward(5_000);
  expect(await page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("acknowledged subscription with unsupported snapshots keeps exact pose polling", async ({ page }) => {
  await page.clock.install();
  await setup(page, "snapshot-unsupported");
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.activeSubscriptions)).toBe(1);
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(2);
  expect(await page.evaluate(() => window.fallbackHarness.store.value.resources.pose.value.position)).toEqual([0, 0]);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

test("hosts without a workspace transport use the admitted map pose fallback", async ({ page }) => {
  await page.clock.install();
  await setup(page, "no-transport");
  await page.clock.fastForward(1_100);
  await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.poseResponses.length)).toBe(1);
  expect(await page.evaluate(() => window.fallbackHarness.stats.snapshotCalls + window.fallbackHarness.stats.subscribeCalls)).toBe(0);
  await page.evaluate(() => window.fallbackHarness.dispose());
});

for (const failureMode of ["snapshot-unsupported", "subscription-unsupported"]) {
  test(`${failureMode} keeps authenticated REST polling and command locks intact`, async ({ page }) => {
    await setup(page, failureMode);
    const before = await page.evaluate(() => ({ guards: window.fallbackHarness.guards(),
      restCalls: window.fallbackHarness.stats.hassFetchWithAuthCalls }));
    expect(before.guards).toEqual({ managedLock: true, canEdit: true, canStart: false });

    await page.evaluate(() => window.fallbackHarness.invokeCatalogPoll());
    await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.hassFetchWithAuthCalls)).toBeGreaterThan(before.restCalls);
    const afterPoll = await page.evaluate(() => ({ guards: window.fallbackHarness.guards(),
      restCalls: window.fallbackHarness.stats.hassFetchWithAuthCalls,
      rawFetchCalls: window.fallbackHarness.stats.rawFetchCalls }));
    expect(afterPoll.guards).toEqual(before.guards);
    expect(afterPoll.rawFetchCalls).toBe(0);

    await expect.poll(() => page.evaluate(() => window.fallbackHarness.stats.subscribeCalls
      + window.fallbackHarness.stats.snapshotCalls)).toBeGreaterThan(2);
    const stateBeforeDispose = await page.evaluate(() => ({ ...window.fallbackHarness.stats,
      intervalCount: window.fallbackHarness.intervals.size }));
    expect(stateBeforeDispose.intervalCount).toBe(1);
    await page.evaluate(() => window.fallbackHarness.loseAdministrator());
    const afterAuthorizationLoss = await page.evaluate(() => ({ ...window.fallbackHarness.stats,
      intervalCount: window.fallbackHarness.intervals.size,
      clearedIntervals: window.fallbackHarness.clearedIntervals.length }));
    expect(afterAuthorizationLoss.intervalCount).toBe(0);
    expect(afterAuthorizationLoss.clearedIntervals).toBe(1);
    expect(afterAuthorizationLoss.activeSubscriptions).toBe(0);
    await page.waitForTimeout(650);
    const afterRetryWindow = await page.evaluate(() => ({ ...window.fallbackHarness.stats,
      intervalCount: window.fallbackHarness.intervals.size,
      clearedIntervals: window.fallbackHarness.clearedIntervals.length }));
    expect(afterRetryWindow).toEqual(afterAuthorizationLoss);
    await page.evaluate(() => window.fallbackHarness.dispose());
    await page.evaluate(() => window.fallbackHarness.dispose());
    const disposed = await page.evaluate(() => ({ ...window.fallbackHarness.stats,
      intervalCount: window.fallbackHarness.intervals.size,
      clearedIntervals: window.fallbackHarness.clearedIntervals.length }));
    expect(disposed.intervalCount).toBe(0);
    expect(disposed.clearedIntervals).toBe(1);
    expect(disposed.activeSubscriptions).toBe(0);
    expect(disposed.unsubscribeCalls).toBe(failureMode === "snapshot-unsupported" ? 1 : 0);
  });
}

for (const failureMode of ["snapshot-unsupported", "subscription-unsupported"]) {
  test(`${failureMode} polls saved plan cadence while preserving a dirty editor`, async ({ page }) => {
    await setup(page, failureMode);
    await page.evaluate(() => window.fallbackHarness.controller.openWorkflow("plans"));
    await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.resources.plans.status)).toBe("ready");
    await page.evaluate(() => {
      const h = window.fallbackHarness;
      h.controller.selectPlan("daily");
      h.updateSavedPlan("Daily clean updated", "vacuum_and_mop");
    });
    const before = await page.evaluate(() => window.fallbackHarness.stats.planCalls);
    await page.evaluate(() => window.fallbackHarness.invokeCatalogPoll());
    await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.planDraft.name)).toBe("Daily clean updated");
    expect(await page.evaluate(() => window.fallbackHarness.stats.planCalls)).toBe(before + 1);
    expect(await page.evaluate(() => window.fallbackHarness.store.value.resources.plans.value.plans[0].nextRunPreview.steps[0].cleaningMode)).toBe("vacuum_and_mop");
    expect(await page.evaluate(() => window.fallbackHarness.store.value.planDraft.rooms[0].cadenceProgress))
      .toMatchObject({ mopProgress: 1, mopDue: true, nextMopIn: 1 });
    await page.evaluate(() => {
      const h = window.fallbackHarness;
      h.store.replace({ ...h.store.value, planDraft: { ...h.store.value.planDraft, name: "My unsaved edit", dirty: true } });
      h.updateSavedPlan("Changed elsewhere", "vacuum");
    });
    const draft = await page.evaluate(() => window.fallbackHarness.store.value.planDraft);
    await page.evaluate(() => window.fallbackHarness.invokeCatalogPoll());
    await expect.poll(() => page.evaluate(() => window.fallbackHarness.store.value.resources.plans.value.plans[0].name)).toBe("Changed elsewhere");
    expect(await page.evaluate(() => window.fallbackHarness.store.value.planDraft)).toEqual(draft);
    await page.evaluate(() => window.fallbackHarness.dispose());
  });
}
