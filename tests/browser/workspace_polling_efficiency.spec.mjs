import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: `export { EffectController } from "./frontend/map-studio-v4/effects";
    export { WorkspaceStore } from "./frontend/map-studio-v4/state";
    export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";`, resolveDir: process.cwd() },
  bundle: true, format: "esm", write: false,
});

test.beforeEach(async ({ browserName, page }) => {
  test.skip(browserName !== "chromium", "Workspace polling cadence runs once in Chromium");
  await page.route("**/workspace-polling.js", route => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
});

async function setup(page, { push, robotCount = 1, manifest = true, subscribeMode = "ready" }) {
  await page.evaluate(async ({ push, robotCount, manifest, subscribeMode }) => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/workspace-polling.js");
    const originalSetInterval = window.setInterval.bind(window);
    const originalClearInterval = window.clearInterval.bind(window);
    const intervals = new Map();
    let nextTimer = 1;
    window.setInterval = (callback, delay) => {
      const id = nextTimer++;
      intervals.set(id, { callback, delay });
      return id;
    };
    window.clearInterval = id => intervals.delete(id);

    const readyState = createGalleryState("ready");
    const initial = { ...readyState, workflow: "plans", resources: {
      ...readyState.resources,
      scene: { ...readyState.resources.scene, value: { ...readyState.resources.scene.value,
        ...(manifest ? { manifest: new ArrayBuffer(1) } : {}) } },
    } };
    const entry = initial.resources.entry;
    const stats = { catalog: 0, plans: 0, subscriptions: 0, snapshots: 0, callbacks: [] };
    const backend = {
      catalog: async () => { stats.catalog += 1; return [entry]; },
      scene: async (_url, revision, floorCoherent) => ({
        revision, floorCoherent, scene: { ...initial.resources.scene.value,
          ...(manifest ? { manifest: new ArrayBuffer(1) } : {}) },
      }),
      pose: async () => initial.resources.pose.value,
      history: async () => initial.resources.history.value,
      plans: async () => { stats.plans += 1; return initial.resources.plans.value; },
      areas: async () => initial.resources.areas.value,
      dispose() {},
    };
    const connection = {
      subscribeMessage: async callback => {
        if (subscribeMode === "pending") await new Promise(resolve => { stats.releaseSubscribe = resolve; });
        if (subscribeMode === "reject") throw new Error("synthetic subscription refusal");
        stats.callbacks.push(callback);
        stats.subscriptions += 1;
        return () => {};
      },
      sendMessagePromise: async message => {
        stats.snapshots += 1;
        return {
        schema: 1, capabilities: { snapshot: 1 }, epoch: "polling-test", sequence: 0,
        coherence_generation: 1, revisions: { workspace: 0, status: 0, plans: 0 },
        entry_id: message.entry_id,
        identity: { entry_id: message.entry_id, floor_mission_id: 1, floor_verified: true },
        status: { state: "ready", reason: null, retryable: false },
        payload: { available: true, entry: null },
        };
      },
    };
    const store = new WorkspaceStore({ ...initial, resources: {
      ...initial.resources, catalog: { status: "idle", value: null, problem: null },
    } });
    let projection = {
      host: { ...initial.host, robotCount }, activity: initial.activity,
      batteryPercent: initial.batteryPercent, language: "en", userKey: "polling-user",
      vacuumEntityId: "vacuum.synthetic", entryKey: entry.entryId,
      robotLabel: "Synthetic", robots: initial.robots,
    };
    const controller = new EffectController(store, backend, push ? connection : null);
    controller.sync(projection);
    const settle = async () => {
      for (let index = 0; index < 8; index += 1) await new Promise(resolve => requestAnimationFrame(resolve));
    };
    const ready = async () => {
      for (let index = 0; index < 100
        && (stats.catalog < 1 || (push && subscribeMode === "ready" && stats.subscriptions < 1)
          || (push && subscribeMode !== "ready" && stats.snapshots < 1)); index += 1) await settle();
      if (stats.catalog < 1 || (push && subscribeMode === "ready" && stats.subscriptions < 1)
        || (push && subscribeMode !== "ready" && stats.snapshots < 1)) throw new Error(JSON.stringify({
        stats: { ...stats, callbacks: stats.callbacks.length }, pageActive: store.value.pageActive,
        host: store.value.host, projection, catalog: store.value.resources.catalog.status,
        intervals: [...intervals.values()].map(timer => timer.delay),
      }));
      await settle();
      return { catalog: stats.catalog, plans: stats.plans };
    };
    window.workspacePollingHarness = {
      stats,
      ready,
      settle,
      tick: async (count = 1) => {
        for (let index = 0; index < count; index += 1) {
          for (const timer of intervals.values()) timer.callback();
          await settle();
        }
      },
      setRobotCount: count => {
        projection = { ...projection, host: { ...projection.host, robotCount: count } };
        controller.sync(projection);
      },
      releaseSubscribe: () => stats.releaseSubscribe?.(),
      resync: () => stats.callbacks[0]?.({ type: "resync", reason: "restart" }),
      invalidate: resources => {
        const callback = stats.callbacks[0];
        if (!callback) throw new Error("workspace subscription was not active");
        callback({ type: "invalidate", invalidation: {
          epoch: "polling-test", sequence: 1, coherence_generation: 1,
          revisions: { workspace: 1, status: 1, plans: 1 }, resources,
        } });
      },
      close: () => {
        controller.dispose();
        window.setInterval = originalSetInterval;
        window.clearInterval = originalClearInterval;
      },
    };
  }, { push, robotCount, manifest, subscribeMode });
  return page.evaluate(() => window.workspacePollingHarness.ready());
}

test("healthy single-robot push bounds reconciliation while invalidations remain immediate", async ({ page }) => {
  const initial = await setup(page, { push: true });
  await page.evaluate(() => window.workspacePollingHarness.tick(5));
  const beforeInvalidation = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(beforeInvalidation.catalog).toBe(initial.catalog);
  expect(beforeInvalidation.plans).toBe(initial.plans);

  await page.evaluate(() => window.workspacePollingHarness.invalidate(["status", "plans"]));
  await page.evaluate(() => window.workspacePollingHarness.settle());
  const invalidated = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(invalidated.catalog).toBe(initial.catalog + 1);
  expect(invalidated.plans).toBe(initial.plans + 1);

  await page.evaluate(() => window.workspacePollingHarness.tick(1));
  const reconciled = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(reconciled.catalog).toBe(initial.catalog + 2);
  expect(reconciled.plans).toBe(initial.plans + 2);
  await page.evaluate(() => window.workspacePollingHarness.close());
});

test("a delayed subscription and recovery keep five-second reconciliation until push is ready", async ({ page }) => {
  const initial = await setup(page, { push: true, subscribeMode: "pending" });
  await page.evaluate(() => window.workspacePollingHarness.tick(2));
  expect(await page.evaluate(() => window.workspacePollingHarness.stats.catalog)).toBe(initial.catalog + 2);

  await page.evaluate(() => window.workspacePollingHarness.releaseSubscribe());
  await expect.poll(() => page.evaluate(() => window.workspacePollingHarness.stats.subscriptions)).toBe(1);
  await page.evaluate(() => window.workspacePollingHarness.tick(6));
  const afterReady = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(afterReady.catalog).toBe(initial.catalog + 3);

  await page.evaluate(() => window.workspacePollingHarness.resync());
  await page.evaluate(() => window.workspacePollingHarness.settle());
  const afterRecovery = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  await page.evaluate(() => window.workspacePollingHarness.tick(5));
  expect(await page.evaluate(() => window.workspacePollingHarness.stats.catalog)).toBe(afterRecovery.catalog);
  await page.evaluate(() => window.workspacePollingHarness.tick(1));
  expect(await page.evaluate(() => window.workspacePollingHarness.stats.catalog)).toBe(afterRecovery.catalog + 1);
  await page.evaluate(() => window.workspacePollingHarness.close());
});

test("a refused subscription leaves the five-second catalog fallback active", async ({ page }) => {
  const initial = await setup(page, { push: true, subscribeMode: "reject" });
  await page.evaluate(() => window.workspacePollingHarness.settle());
  const beforePoll = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  await page.evaluate(() => window.workspacePollingHarness.tick(1));
  expect(await page.evaluate(() => window.workspacePollingHarness.stats.catalog)).toBeGreaterThan(beforePoll.catalog);
  expect(beforePoll.catalog).toBeGreaterThanOrEqual(initial.catalog);
  await page.evaluate(() => window.workspacePollingHarness.close());
});

test("polling fallback stays at five seconds when push is unavailable", async ({ page }) => {
  const initial = await setup(page, { push: false });
  await page.evaluate(() => window.workspacePollingHarness.tick(3));
  const result = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(result.catalog).toBe(initial.catalog + 3);
  expect(result.plans).toBe(initial.plans + 3);
  await page.evaluate(() => window.workspacePollingHarness.close());
});

test("push without a manifest keeps the five-second whole-scene fallback", async ({ page }) => {
  const initial = await setup(page, { push: true, manifest: false });
  await page.evaluate(() => window.workspacePollingHarness.tick(2));
  const result = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(result.catalog).toBe(initial.catalog + 2);
  await page.evaluate(() => window.workspacePollingHarness.close());
});

test("multi-robot catalog discovery keeps its five-second freshness during push", async ({ page }) => {
  const initial = await setup(page, { push: true });
  await page.evaluate(() => window.workspacePollingHarness.setRobotCount(2));
  await page.evaluate(() => window.workspacePollingHarness.tick(2));
  const result = await page.evaluate(() => ({ ...window.workspacePollingHarness.stats }));
  expect(result.catalog).toBe(initial.catalog + 2);
  await page.evaluate(() => window.workspacePollingHarness.close());
});
