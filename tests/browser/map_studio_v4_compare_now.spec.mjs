import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  stdin: { contents: `
    import "./archive-workspace";
    import { EffectController } from "./effects";
    import { WorkspaceStore } from "./state";
    import { syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans } from "../map-studio-v4-review/synthetic-fixtures";
    window.compareNowHarness = { EffectController, WorkspaceStore, syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans };
  `, resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
});

const id = (n) => n.toString(16).padStart(32, "0");

test.beforeEach(async ({ page }) => {
  await page.route("**/compare-now-test", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }));
  await page.route("**/compare-now-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: outputFiles[0].text }));
  await page.goto("/compare-now-test");
  await page.evaluate(() => import("/compare-now-test.js"));
  await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, syntheticEntry, syntheticScene, syntheticHistory, syntheticPose, syntheticPlans } = window.compareNowHarness;
    const makeId = (n) => n.toString(16).padStart(32, "0");
    const rows = [
      { id: makeId(1), content_id: "1".repeat(24), created_at: "2026-10-31T10:00:00Z", revision: 7,
        point_count: 5300, scene_url: `/saved/${makeId(1)}`, name: "Saved 1", retention: "automatic",
        deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 50 },
      { id: makeId(2), content_id: "2".repeat(24), created_at: "2026-10-31T11:00:00Z", revision: 7,
        point_count: 5300, scene_url: `/saved/${makeId(2)}`, name: "Saved 2", retention: "automatic",
        deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 50 },
    ];
    const control = { capture: null, captureError: null, pendingCapture: null, calls: [], events: [] };
    const history = syntheticHistory();
    history.floors = [{ ...history.floors[0], snapshots: rows.map((item) => ({ id: item.id, createdAt: item.created_at,
      revision: item.revision, pointCount: item.point_count, sceneUrl: item.scene_url })) }];
    const catalog = () => ({ generation: 7, capture_paused: false, capacity_blocked: false, records: rows,
      usage: { record_count: rows.length, automatic_count: rows.length, kept_count: 0, trash_count: 0,
        compressed_bytes: rows.length * 50, active_compressed_bytes: rows.length * 50, trash_compressed_bytes: 0,
        reserved_bytes: 0, reserved_count: 0 } });
    const entry = { ...syntheticEntry() };
    const backend = {
      catalog: async () => [entry], history: async () => history,
      scene: async (path, revision, _complete, source) => ({ scene: { ...syntheticScene(), revision, source: source || "history" },
        floorCoherent: true, revision, notModified: false }),
      pose: async () => syntheticPose(), plans: async () => syntheticPlans(), dispose() {},
      archiveRequest: async (_entryId, operation, body) => {
        control.calls.push({ operation, body });
        if (operation === "current") {
          if (control.pendingCapture) await control.pendingCapture;
          if (control.captureError) throw Object.assign(new Error("unavailable"), { status: control.captureError });
          if (!control.capture) throw new Error("capture response not configured");
          if (control.capture.created) {
            rows.push(control.capture.snapshot);
            history.floors[0].snapshots.push({ id: control.capture.snapshot.id,
              createdAt: control.capture.snapshot.created_at, revision: 7, pointCount: 5300,
              sceneUrl: control.capture.snapshot.scene_url });
          }
          return { created: control.capture.created, snapshot: control.capture.snapshot };
        }
        if (operation === "manage" && !body) return catalog();
        throw new Error(`unexpected archive operation: ${operation}`);
      },
    };
    const store = new WorkspaceStore();
    const effects = new EffectController(store, backend);
    effects.sync({ userKey: "owner-a", entryKey: entry.entryId, vacuumEntityId: "vacuum.test", activity: "idle",
      host: { ...store.value.host, connected: true, administrator: true, robotConnected: true, robotCount: 1 },
      robots: [{ entryId: entry.entryId, label: "Synthetic robot" }], language: "en" });
    await effects.refreshCatalog(true);
    await effects.openWorkflow("history");
    await effects.selectHistory(makeId(1));
    const element = document.createElement("matic-archive-workspace-v4");
    element.backend = backend;
    element.detailId = makeId(1);
    element.state = store.value;
    element.emit = (intent) => {
      control.events.push(intent);
      if (intent.type === "archive-access-denied") effects.archiveAccessDenied();
      if (intent.type === "set-comparison-active") void effects.setComparisonActive(intent.value);
      if (intent.type === "refresh-history") void effects.refreshHistory(intent.historyId);
    };
    const unsubscribe = store.subscribe((state) => { element.state = state; });
    document.body.append(element);
    window.compareNowRun = { element, store, effects, control, backend,
      cleanup: () => { unsubscribe(); element.remove(); effects.dispose(); } };
    await element.updateComplete;
  });
  await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare with now", exact: true })).toBeVisible();
});

test.afterEach(async ({ page }) => { await page.evaluate(() => window.compareNowRun?.cleanup()); });

test("Compare with now captures a distinct map and opens the mounted comparison", async ({ page }) => {
  await page.evaluate(() => {
    window.compareNowRun.control.capture = { created: true, snapshot: { id: "3".padStart(32, "0"),
      content_id: "3".repeat(24), created_at: "2026-11-01T12:30:00Z", revision: 8, point_count: 5300,
      scene_url: `/saved/${"3".padStart(32, "0")}`, name: "Current capture", retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 55 } };
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare with now", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.compareNowRun.element._pair)).toEqual([id(1), id(3)]);
  await expect.poll(() => page.evaluate(() => window.compareNowRun.control.events.some((event) =>
    event.type === "set-comparison-active" && event.value))).toBe(true);
  await expect(page.getByRole("combobox", { name: "Map A" })).toHaveValue(id(1));
  await expect(page.getByRole("combobox", { name: "Map B" })).toHaveValue(id(3));
  await expect(page.getByRole("region", { name: "Room changes" })).toContainText(/unknown/i);
  const comparedMaps = page.locator("matic-map-comparison-v4 p.ms-sr-only");
  await expect(comparedMaps).toContainText("Saved 1");
  await expect(comparedMaps).toContainText("Current capture");
  await expect(comparedMaps).toContainText("2026");
  expect(await page.evaluate(() => window.compareNowRun.control.calls
    .filter((call) => call.operation === "current").length)).toBe(1);
});

test("same-map capture reports the saved date without replacing the selected detail", async ({ page }) => {
  await page.evaluate(() => {
    window.compareNowRun.control.capture = { created: false, snapshot: { id: "1".padStart(32, "0"),
      content_id: "1".repeat(24), created_at: "2026-10-31T10:00:00Z", revision: 7, point_count: 5300,
      scene_url: `/saved/${"1".padStart(32, "0")}`, name: "Saved 1", retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 50 } };
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("This saved map already matches the current map. Saved");
  await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  expect(await page.evaluate(() => ({ pair: window.compareNowRun.element._pair,
    selected: window.compareNowRun.store.value.selection.historyId }))).toEqual({ pair: null, selected: id(1) });
});

test("capture failure preserves the selected detail and does not start a comparison", async ({ page }) => {
  await page.evaluate(() => { window.compareNowRun.control.captureError = 503; });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Couldn’t confirm the current map was saved. Try again when the map is ready.");
  await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  expect(await page.evaluate(() => ({ pair: window.compareNowRun.element._pair,
    selected: window.compareNowRun.store.value.selection.historyId }))).toEqual({ pair: null, selected: id(1) });
  expect(await page.evaluate(() => window.compareNowRun.control.events
    .filter((event) => event.type === "set-comparison-active"))).toEqual([]);
});


test("capture access loss clears the private saved map", async ({ page }) => {
  await page.evaluate(() => { window.compareNowRun.control.captureError = 403; });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved map details" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Compare saved maps" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.compareNowRun.control.events.some(
    (event) => event.type === "archive-access-denied",
  ))).toBe(true);
});

test("a delayed capture failure stays with the originally selected map", async ({ page }) => {
  await page.evaluate(() => {
    const { control } = window.compareNowRun;
    control.captureError = 503;
    control.pendingCapture = new Promise((resolve) => { control.finishCapture = resolve; });
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.compareNowRun.control.calls.some(
    (call) => call.operation === "current",
  ))).toBe(true);
  await page.evaluate(async () => {
    const { control, effects, element } = window.compareNowRun;
    await effects.selectHistory("2".padStart(32, "0"));
    element.detailId = "2".padStart(32, "0");
    control.finishCapture();
  });
  await expect(page.getByRole("button", { name: "Compare with now", exact: true })).toBeEnabled();
  await expect(page.getByRole("region", { name: "Saved map details" })).toContainText("Saved 2");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
