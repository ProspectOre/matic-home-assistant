import { expect, test } from "@playwright/test";
import { build } from "esbuild";

async function loadEffectHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { LayerHistoryController, layerDepth } from "./frontend/map-studio-v4/layer-history"; export { WorkspaceStore, captureCoordinateEdit, canEditCoordinates, canReadFloorResources, draftForPlan } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/plan-recovery-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

for (const rejected of [false, true]) {
  for (const managed of [false, true]) {
    test(`allows ${managed ? "managed" : "direct"} Stop after a ${rejected ? "rejected" : "successful"} start acknowledgement without replaying Start`, async ({ page }) => {
      await loadEffectHarness(page);
      const result = await page.evaluate(async ({ managed, rejected }) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
        const initial = createGalleryState("ready");
        const areaCatalog = {
          sceneUrl: initial.resources.entry.sceneUrl,
          rooms: [],
          areas: [{ id: "entryway", name: "Entryway", circles: [], cleaningMode: "vacuum", coverageSetting: "quick", status: "current", canRebind: false }],
        };
        const store = new WorkspaceStore({
          ...initial,
          selection: { ...initial.selection, areaId: "entryway" },
          resources: { ...initial.resources, areas: { status: "ready", value: areaCatalog, problem: null } },
        });
        const calls = [];
        let areaRequest = null;
        const effects = new EffectController(store, {
          catalog: async () => [initial.resources.entry],
          history: async () => initial.resources.history.value,
          scene: async () => { throw new DOMException("Aborted", "AbortError"); },
          pose: async () => { throw new DOMException("Aborted", "AbortError"); },
          plans: async () => initial.resources.plans.value,
          areas: async () => areaCatalog,
          service: async (domain, service, data) => {
            calls.push(`${domain}.${service}`);
            if (service === "clean_area") areaRequest = data;
            if (rejected && calls.length === 1) throw new Error("Acknowledgement lost");
          },
          dispose() {},
        });
        const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
        effects.sync(projection);
        try {
          await effects.refreshCatalog(true);
          await effects.executeAction("run-area");
          const failed = store.value.command;
          effects.sync({ ...projection, activity: "cleaning" });
          store.replace({ ...store.value, resources: { ...store.value.resources, entry: { ...store.value.resources.entry, planRunning: managed, runnerLocked: managed } } });
          await effects.executeAction("run-area");
          const host = store.value.host;
          for (const key of ["connected", "administrator", "robotConnected"]) {
            store.replace({ ...store.value, host: { ...host, [key]: false } });
            await effects.executeAction("stop");
          }
          store.replace({ ...store.value, host });
          await effects.executeAction("stop");
          await effects.executeAction("stop");
          return { failed, calls, command: store.value.command, areaRequest };
        } finally { effects.dispose(); }
      }, { managed, rejected });
      expect(result).toEqual({
        failed: rejected ? "failed" : "starting",
        calls: ["matic_robot.clean_area", "matic_robot.stop_intelligent_cleaning"],
        command: "settling",
        areaRequest: { area: "entryway", cleaning_mode: "vacuum", coverage_setting: "quick" },
      });
    });
  }
}