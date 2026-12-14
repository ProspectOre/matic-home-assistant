import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// Leaving History by any path returns the map live in the reducer
// (spaces.ts); these run the real effects, which then load the live map.
async function openSavedMap(page) {
  const bundle = await build({
    stdin: {
      contents: `
        export { EffectController } from "./frontend/map-studio-v4/effects";
        export { WorkspaceStore } from "./frontend/map-studio-v4/state";
        export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  await page.route("**/saved-map-leave.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/saved-map-leave.js");
    const base = createGalleryState("ready");
    const store = new WorkspaceStore();
    const run = window.__savedMap = { catalogCalls: 0, liveReloads: [], store, effects: null };
    run.effects = new EffectController(store, {
      dispose() {},
      catalog: async () => { run.catalogCalls += 1; return [base.resources.entry]; },
      scene: async (_url, revision) => ({ revision, floorCoherent: true, scene: base.resources.scene.value }),
      history: async () => base.resources.history.value,
      pose: async () => ({ ...base.resources.pose.value, floorCoherent: true, mapSessionKey: base.resources.entry.mapSessionKey }),
      plans: async () => base.resources.plans.value,
      areas: async () => base.resources.areas.value,
      runs: async () => ({ entry_id: base.resources.entry.entryId, robot_history: true, runs: [] }),
    });
    const selectFloor = run.effects.selectFloor.bind(run.effects);
    run.effects.selectFloor = (floorId) => { run.liveReloads.push(floorId); return selectFloor(floorId); };
    run.projection = {
      userKey: "synthetic-user", entryKey: "synthetic-entry", host: base.host, activity: "docked", batteryPercent: 92,
      robotLabel: base.robotLabel, robots: base.robots, language: "en", vacuumEntityId: "vacuum.synthetic",
    };
    run.effects.sync(run.projection);
    await run.effects.refreshCatalog(true);
    await run.effects.openWorkflow("history");
    await run.effects.selectHistory("saved-one");
  });
  await expect.poll(() => savedMap(page)).toMatchObject({ workflow: "history", dataMode: "history", historyId: "saved-one" });
}

const savedMap = (page) => page.evaluate(() => {
  const { store, catalogCalls, liveReloads } = window.__savedMap;
  const state = store.value;
  return {
    workflow: state.workflow, dataMode: state.dataMode, comparisonActive: state.comparisonActive,
    floorId: state.selection.floorId, historyId: state.selection.historyId, coherence: state.coherence,
    readOnly: state.floor.readOnly, plans: state.resources.plans.status, runs: state.resources.runs.status,
    places: state.places, robotReturn: state.robotReturn, catalogCalls, liveReloads,
  };
});

const live = { dataMode: "live", comparisonActive: false, floorId: "current", historyId: null, coherence: "current", readOnly: false };

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.__savedMap?.effects.dispose());
});

test("Back from a saved map loads the live map and the cleaning history it lands on", async ({ page }) => {
  await openSavedMap(page);
  const { catalogCalls } = await savedMap(page);
  await page.evaluate(() => window.__savedMap.store.dispatch({ type: "dismiss-top-layer" }));
  await expect.poll(() => savedMap(page)).toMatchObject({ ...live, workflow: "runs", runs: "ready", liveReloads: ["current"] });
  expect((await savedMap(page)).catalogCalls).toBeGreaterThan(catalogCalls);
});

test("opening Plans from a saved map ends live with the plans loaded", async ({ page }) => {
  await openSavedMap(page);
  await page.evaluate(() => window.__savedMap.effects.openWorkflow("plans"));
  await expect.poll(() => savedMap(page)).toMatchObject({ ...live, workflow: "plans", plans: "ready", liveReloads: ["current"] });
});

test("opening Cleaning history from a saved map reads it after the live map, which resets the reads", async ({ page }) => {
  await openSavedMap(page);
  await page.evaluate(() => window.__savedMap.effects.openWorkflow("runs"));
  await expect.poll(() => savedMap(page)).toMatchObject({ ...live, workflow: "runs", runs: "ready", liveReloads: ["current"] });
});

test("leaving a comparison loads the live map", async ({ page }) => {
  await openSavedMap(page);
  await page.evaluate(() => window.__savedMap.effects.setComparisonActive(true));
  await expect.poll(() => savedMap(page)).toMatchObject({ comparisonActive: true });
  await page.evaluate(() => window.__savedMap.store.dispatch({ type: "open-space", space: "home" }));
  await expect.poll(() => savedMap(page)).toMatchObject({ ...live, workflow: "none", liveReloads: ["current"] });
});

test("a context change from a saved map loads nothing more and starts every space at its root", async ({ page }) => {
  await openSavedMap(page);
  await page.evaluate(() => {
    const run = window.__savedMap;
    run.store.dispatch({ type: "transition", places: { ...run.store.value.places, plans: "draw" }, robotReturn: "plans" });
    run.effects.sync({ ...run.projection, userKey: "another-user" });
  });
  await expect.poll(() => savedMap(page)).toMatchObject({ workflow: "none", dataMode: "live",
    places: { home: "none", plans: "plans", photos: "photos", activity: "runs" }, robotReturn: "home" });
  expect((await savedMap(page)).liveReloads).toEqual([]);
});
