import { expect } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  stdin: { contents: `
    import "./archive-workspace";
    import "./map-canvas";
    import { MAP_CANVAS_TAG } from "./element-tags";
    import { EffectController } from "./effects";
    import { WorkspaceStore } from "./state";
    import { syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans } from "../map-studio-v4-review/synthetic-fixtures";
    window.archiveHarness = { EffectController, WorkspaceStore, syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans, MAP_CANVAS_TAG };
  `, resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
});
export const archiveId = (n) => n.toString(16).padStart(32, "0");

export async function mountArchive(page, { detail = false } = {}) {
  await page.route("**/archive-workspace-test", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }));
  await page.route("**/archive-workspace-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: outputFiles[0].text }));
  await page.goto("/archive-workspace-test");
  await page.evaluate(() => import("/archive-workspace-test.js"));
  await page.evaluate(async (detail) => {
    const { EffectController, WorkspaceStore, syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans, MAP_CANVAS_TAG } = window.archiveHarness;
    const id = (n) => n.toString(16).padStart(32, "0");
    const entry = { ...syntheticEntry() };
    const rows = [1, 2].map((n) => ({ id: id(n), content_id: "a".repeat(24), created_at: "2026-10-31T10:00:00Z",
      revision: 7, point_count: 5300, scene_url: `/saved/${id(n)}`, name: `Saved ${n}`, retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 50 }));
    const wireCatalog = () => ({ generation: control.generation, capture_paused: control.capturePaused,
      capacity_blocked: control.capacityBlocked, records: rows,
      usage: { record_count: rows.length, automatic_count: rows.length, kept_count: 0, trash_count: 0, compressed_bytes: rows.reduce((sum, row) => sum + row.compressed_bytes, 0),
        active_compressed_bytes: rows.reduce((sum, row) => sum + row.compressed_bytes, 0), trash_compressed_bytes: 0, reserved_bytes: 0, reserved_count: 0 } });
    const history = syntheticHistory();
    history.floors = [history.floors[0]];
    history.floors[0].snapshots = rows.map((row) => ({ id: row.id, createdAt: row.created_at, revision: row.revision,
      pointCount: row.point_count, sceneUrl: row.scene_url }));
    const control = { capture: null, captureError: null, pendingCapture: null, deny: false, failReadback: false, missingCaptureCatalog: false, ambiguousDelete: false, deleteApplied: false,
      capacityBlocked: false, capturePaused: false, generation: 7, acknowledged: false, exportGate: null,
      calls: [], sceneReads: [], events: [], downloads: [], urls: [] };
    const backend = {
      catalog: async () => [entry], history: async () => history,
      scene: async (path, revision, _complete, source) => {
        control.sceneReads.push(path);
        return { scene: { ...syntheticScene(), revision, source: source || "live" },
          floorCoherent: true, revision, notModified: false };
      },
      pose: async () => syntheticPose(), plans: async () => syntheticPlans(), dispose() {},
      archiveRequest: async (entryId, operation, body, signal) => {
        control.calls.push({ entryId, operation, body, signal });
        if (operation === "current") {
          if (control.pendingCapture) await control.pendingCapture;
          if (control.captureError) throw Object.assign(new Error("save failed"), { status: control.captureError });
          const result = control.capture;
          if (!result) throw new Error("Configure the capture response for this test");
          if (result.created) {
            const row = result.snapshot;
            rows.push(row);
            history.floors[0].snapshots.push({ id: row.id, createdAt: row.created_at, revision: row.revision,
              pointCount: row.point_count, sceneUrl: row.scene_url });
            control.generation += 1;
          }
          return control.missingCaptureCatalog ? result : { ...result, catalog: wireCatalog() };
        }
        if (operation === "export") return new Promise((resolve) => { control.exportGate = resolve; });
        if (control.deny) throw Object.assign(new Error("denied"), { status: 403 });
        if (body) {
          control.acknowledged = true;
          if (control.ambiguousDelete && (body.action === "delete" || body.action === "permanent_delete")) {
            const deleted = new Set(body.record_ids);
            rows.splice(0, rows.length, ...rows.filter((row) => !deleted.has(row.id)));
            history.floors[0].snapshots = history.floors[0].snapshots.filter((snapshot) => !deleted.has(snapshot.id));
            control.generation += 1;
            control.deleteApplied = true;
            throw new Error("connection lost after durable deletion");
          }
          return { generation: control.generation + 1, request_id: body.request_id };
        }
        if (control.acknowledged && control.failReadback) throw Object.assign(new Error("offline"), { status: 503 });
        return wireCatalog();
      },
    };
    const store = new WorkspaceStore();
    const effects = new EffectController(store, backend);
    effects.sync({ userKey: "owner-a", entryKey: entry.entryId, vacuumEntityId: "vacuum.test", activity: "idle",
      host: { ...store.value.host, connected: true, administrator: true, robotConnected: true, robotCount: 1 },
      robots: [{ entryId: entry.entryId, label: "Synthetic robot" }], language: "en" });
    await effects.refreshCatalog(true);
    await effects.openWorkflow("history");
    await effects.selectHistory(id(1));
    const element = document.createElement("matic-archive-workspace-v4");
    element.backend = backend; element.state = store.value;
    if (detail) element.detailId = id(1);
    const mainCanvas = document.createElement(MAP_CANVAS_TAG);
    mainCanvas.style.cssText = "display:block;width:400px;height:240px";
    mainCanvas.state = store.value;
    element.emit = (intent) => {
      control.events.push(intent);
      if (intent.type === "invalidate-history") effects.invalidateHistory(intent.historyIds);
      if (intent.type === "archive-access-denied") effects.archiveAccessDenied();
      if (intent.type === "set-comparison-active") void effects.setComparisonActive(intent.value);
      if (intent.type === "refresh-history") void effects.refreshHistory(intent.historyId);
    };
    const unsubscribe = store.subscribe((state) => { element.state = state; mainCanvas.state = state; });
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { const url = create(blob); control.urls.push(url); return url; };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { control.downloads.push({ href: this.href, download: this.download }); };
    document.body.append(mainCanvas, element);
    window.archiveRun = { element, mainCanvas, store, effects, control, backend,
      cleanup: () => { unsubscribe(); element.remove(); mainCanvas.remove(); effects.dispose(); URL.createObjectURL = create; HTMLAnchorElement.prototype.click = click; } };
    await element.updateComplete;
  }, detail);
  if (detail) {
    await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  } else {
    await expect(page.getByRole("checkbox", { name: "Saved 1", exact: true })).toBeVisible();
  }
  await expect.poll(() => page.evaluate(() => window.archiveRun.store.value.resources.scene.value?.source)).toBe("history");
}

export async function closeArchive(page) {
  await page.evaluate(() => window.archiveRun?.cleanup());
}
