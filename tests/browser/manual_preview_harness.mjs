import { build } from "esbuild";

export const bundle = await build({
  stdin: {
    contents: `export { MaticBackend } from "./frontend/map-studio-v4/backend";
      export { QueueActionController } from "./frontend/map-studio-v4/queue-action-controller";
      export { EffectController } from "./frontend/map-studio-v4/effects";
      export { MAX_ROOM_SEQUENCE_SIZE } from "./frontend/map-studio-v4/contracts";
      export { manualRoomPreviewKey } from "./frontend/map-studio-v4/manual-preview-key";
      export { WorkspaceStore, selectGoToRoomAction } from "./frontend/map-studio-v4/state";
      export { toggleRoom } from "./frontend/map-studio-v4/room-selection";
      export { notice } from "./frontend/map-studio-v4/contracts";
      export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
      export { syntheticEntry } from "./frontend/map-studio-v4-review/synthetic-fixtures";`,
    resolveDir: process.cwd(),
  },
  bundle: true, format: "esm", write: false,
});

export const preview = (entryId = "synthetic-entry", token = "a", mode = "vacuum") => ({
  entryId, floorToken: "f".repeat(64), previewToken: token.repeat(64),
  rooms: [{ roomId: "room-a", name: "Kitchen", cleaningMode: mode, coverageSetting: "standard", cadenceReasons: [] }],
  blocker: null,
});

export async function setupEffects(page, { initialPreview = null, previewProvider } = {}) {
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
      queue: async () => ({entryId:store.value.selection.entryId, runId:store.value.lastRun?.runId ?? null,
        source:"robot",observedAt:Date.now()/1000,areas:[],steps:[{kind:"room",id:"room-a",name:"Kitchen",position:"current",source:"robot"}]}),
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
