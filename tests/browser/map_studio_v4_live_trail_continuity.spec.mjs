import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const SCRIPT = "/live-trail-continuity.js";
const bundle = await build({
  stdin: {
    contents: `export { EffectController } from "./frontend/map-studio-v4/effects";
      export { WorkspaceStore } from "./frontend/map-studio-v4/state";
      export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
      export { extendLiveTrail } from "./frontend/map-studio-v4/run-history-data";
      export { workspacePoseConnection } from "./tests/browser/workspace_pose_connection.mjs";
      export { trailVisible } from "./frontend/map-studio-v4/renderer-overlays";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});

test.beforeEach(async ({ page }) => {
  await page.route(`**${SCRIPT}`, (route) => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
});

async function setup(page, trailResponse) {
  await page.evaluate(async (response) => {
    const { EffectController, WorkspaceStore, createGalleryState, workspacePoseConnection, trailVisible } =
      await import("/live-trail-continuity.js");
    const initial = createGalleryState("ready");
    const entry = { ...initial.resources.entry, mapSessionKey: "b".repeat(64),
      mapFloorCoherent: true, mapSessionVerified: true, nativeSessionActive: true };
    const store = new WorkspaceStore({ ...initial, activity: "cleaning",
      resources: { ...initial.resources, entry, catalog: { status: "ready", value: [entry], problem: null } } });
    const connection = workspacePoseConnection();
    const poseEvents = [];
    const stats = { runTrail: [], historyReads: 0 };
    let resolveTrail;
    let trailStarted;
    const trailRequest = new Promise((resolve) => { trailStarted = resolve; });
    const backend = {
      catalog: async () => [entry],
      scene: async (_url, revision, floorCoherent) => ({ revision, floorCoherent,
        scene: { ...initial.resources.scene.value, manifest: new ArrayBuffer(1) } }),
      pose: async () => null,
      history: async () => { stats.historyReads += 1; return initial.resources.history.value; },
      plans: async () => initial.resources.plans.value,
      areas: async () => initial.resources.areas.value,
      runs: async (_entryId, trail, _signal, coverage) => {
        if (coverage) return {};
        stats.runTrail.push(trail);
        if (response.defer === trail || trail === "live" && response.deferLive) {
          trailStarted();
          return await new Promise((resolve) => { resolveTrail = resolve; });
        }
        if (trail === "live" && response.afterGap
          && stats.runTrail.filter((id) => id === "live").length > 1) return response.afterGap;
        return trail === "live" ? response.live : response.archive;
      },
      dispose() {},
    };
    const motion = { push: (pose) => poseEvents.push(pose.observedAt), clear() {} };
    const effects = new EffectController(store, backend, connection, () => motion);
    const projection = { ...initial, host: { ...initial.host, connected: true, administrator: true,
      robotConnected: true, robotCount: 1 }, activity: "cleaning", batteryPercent: 64,
      language: "en", userKey: "trail-user", entryKey: entry.entryId,
      vacuumEntityId: "vacuum.synthetic", robotLabel: "Synthetic", robots: initial.robots };
    effects.sync(projection);
    window.liveTrailHarness = {
      effects, store, connection, poseEvents, stats, trailRequest, trailVisible,
      resolveTrail: (value) => resolveTrail(value),
      dispose: () => effects.dispose(),
    };
    await effects.refreshCatalog(true);
  }, trailResponse);
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.connection.subscribed())).toBe(true);
}

const pose = (x, observedAt) => ({ position: [x, 0], observed_at: observedAt,
  pose_age_seconds: 0, map_floor_coherent: true, map_session_key: "b".repeat(64) });

test("live trail read replays verified poses that arrive after the server snapshot", async ({ page }) => {
  await setup(page, {
    deferLive: true,
    live: { trail: "live", map_session_key: "b".repeat(64), segments: [[[0, 0, 1]]], headings: [[]] },
  });
  const read = page.evaluate(() => window.liveTrailHarness.effects.showTrail("live"));
  await page.evaluate(() => window.liveTrailHarness.trailRequest);
  await page.evaluate(() => {
    const connection = window.liveTrailHarness.connection;
    const pose = (x, observedAt) => ({ position: [x, 0], observed_at: observedAt,
      pose_age_seconds: 0, map_floor_coherent: true, map_session_key: "b".repeat(64) });
    connection.push(pose(1, 2));
    connection.push(pose(0.5, 1));
    connection.push(pose(1.3, 3));
  });
  await page.evaluate(() => window.liveTrailHarness.resolveTrail({
    trail: "live", map_session_key: "b".repeat(64),
    segments: [[[0, 0, 1]]], headings: [[]],
  }));
  await read;
  const result = await page.evaluate(() => ({
    trail: window.liveTrailHarness.store.value.trail,
    poseEvents: window.liveTrailHarness.poseEvents,
  }));
  expect(result.trail.segments).toEqual([[[0, 0, 1], [1, 0, 2], [1.3, 0, 3]]]);
  expect(result.poseEvents).toEqual([2, 3]);
  await page.evaluate(() => window.liveTrailHarness.dispose());
});

test("an archived trail remains readable on another frame and stays unpainted", async ({ page }) => {
  await setup(page, {
    deferLive: false,
    live: { trail: "live", map_session_key: "b".repeat(64), segments: [[]], headings: [[]] },
    archive: { trail: "archive-1", map_session_key: "c".repeat(64), segments: [[[2, 3, 4]]], headings: [[]] },
  });
  await page.evaluate(() => {
    const { store, effects } = window.liveTrailHarness;
    store.replace({ ...store.value, workflow: "runs" });
    return effects.showTrail("archive-1");
  });
  const result = await page.evaluate(() => ({
    requested: window.liveTrailHarness.stats.runTrail,
    trail: window.liveTrailHarness.store.value.trail,
    visible: window.liveTrailHarness.trailVisible(window.liveTrailHarness.store.value),
  }));
  // Opening Activity also reads its list, which names no trail.
  expect(result.requested.filter(Boolean)).toEqual(["archive-1"]);
  expect(result.trail.mapSessionKey).toBe("c".repeat(64));
  expect(result.visible).toBe(false);
  await page.evaluate(() => window.liveTrailHarness.dispose());
});

test("a live trail rereads positions recorded while the browser missed the stream", async ({ page }) => {
  const frame = "b".repeat(64);
  await setup(page, {
    live: { trail: "live", map_session_key: frame, segments: [[[0, 0, 1]]] },
    afterGap: { trail: "live", map_session_key: frame, segments: [[[0, 0, 1], [0.4, 0, 2], [0.8, 0, 7]]] },
  });
  await page.evaluate(() => window.liveTrailHarness.effects.showTrail("live"));
  await page.evaluate((sample) => window.liveTrailHarness.connection.push(sample), pose(0.4, 2));
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.poseEvents.at(-1))).toBe(2);
  await page.evaluate((sample) => window.liveTrailHarness.connection.push(sample), pose(1.2, 14));
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.store.value.trail.segments)).toEqual([
    [[0, 0, 1], [0.4, 0, 2], [0.8, 0, 7], [1.2, 0, 14]],
  ]);
  await page.evaluate(() => window.liveTrailHarness.dispose());
});

test("a gap in the live positions doesn't cut off a past trail being read", async ({ page }) => {
  const frame = "b".repeat(64);
  await setup(page, { live: { trail: "live", map_session_key: frame, segments: [[[0, 0, 1]]] }, defer: "past" });
  await page.evaluate(() => window.liveTrailHarness.effects.showTrail("live"));
  await page.evaluate((sample) => window.liveTrailHarness.connection.push(sample), pose(0.4, 2));
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.poseEvents.at(-1))).toBe(2);
  // Only Activity keeps a past trail.
  await page.evaluate(() => {
    const { store, effects, trailRequest } = window.liveTrailHarness;
    store.dispatch({ type: "open-workflow", workflow: "runs" });
    void effects.showTrail("past");
    return trailRequest;
  });
  await page.evaluate((sample) => window.liveTrailHarness.connection.push(sample), pose(1.2, 14));
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.poseEvents.at(-1))).toBe(14);
  await page.evaluate((map_session_key) => window.liveTrailHarness.resolveTrail(
    { trail: "past", map_session_key, segments: [[[3, 3, 1], [4, 4, 2]]] }), frame);
  await expect.poll(() => page.evaluate(() => window.liveTrailHarness.store.value.trail?.id)).toBe("past");
  await page.evaluate(() => window.liveTrailHarness.dispose());
});

test("live trail recorder drops a pose whose robot time moves backward", async ({ page }) => {
  const segments = await page.evaluate(async () => {
    const { WorkspaceStore, createGalleryState, extendLiveTrail } = await import("/live-trail-continuity.js");
    const ready = createGalleryState("cleaning");
    const key = ready.resources.entry.mapSessionKey;
    const store = new WorkspaceStore({ ...ready, trail: { id: "live", mapSessionKey: key,
      segments: [[[0, 0, 1]]] } });
    const push = (x, observedAt) => extendLiveTrail(store, { ...ready.resources.pose.value,
      mapSessionKey: key, position: [x, 0], observedAt, heading: 0 });
    push(1, 2);
    push(0.5, 1);
    push(1.3, 3);
    return store.value.trail.segments;
  });
  expect(segments).toEqual([[[0, 0, 1], [1, 0, 2, 0], [1.3, 0, 3, 0]]]);
});

test("the floor list reloads once while browsing an off-current archived trail", async ({ page }) => {
  await setup(page, {
    deferLive: false,
    live: { trail: "live", map_session_key: "b".repeat(64), segments: [[]], headings: [[]] },
    archive: { trail: "archive-1", map_session_key: "c".repeat(64), segments: [[[2, 3, 4]]], headings: [[]] },
  });
  // The two-floor fixture already reads history on initial live-map admission.
  await expect.poll(() => page.evaluate(() => {
    const { stats, store } = window.liveTrailHarness;
    return [stats.historyReads, store.value.resources.history.status];
  })).toEqual([1, "ready"]);
  const readsBefore = await page.evaluate(() => {
    const { store, stats } = window.liveTrailHarness;
    const count = stats.historyReads;
    const state = store.value;
    store.replace({ ...state, workflow: "runs", dataMode: "live",
      floor: { ...state.floor, readOnly: true },
      selection: { ...state.selection, floorId: "saved-1", historyId: null },
      resources: { ...state.resources, history: { status: "idle", value: null, problem: null } } });
    return count;
  });
  await page.evaluate(() => window.liveTrailHarness.effects.showTrail("archive-1"));
  await expect.poll(() => page.evaluate(() => {
    const { stats, store, trailVisible } = window.liveTrailHarness;
    return {
      historyStatus: store.value.resources.history.status,
      historyReads: stats.historyReads,
      trail: store.value.trail?.id,
      painted: trailVisible(store.value),
      trailReads: stats.runTrail,
    };
  })).toEqual({ historyStatus: "ready", historyReads: readsBefore + 1,
    trail: "archive-1", painted: false, trailReads: ["archive-1"] });
  await page.evaluate(() => window.liveTrailHarness.dispose());
});
