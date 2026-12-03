import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas } from "./map_studio_v4_space_nav.mjs";

// A workflow loads what it shows however it is entered: opened from a row,
// reached by Back as a parent, or restored by open-space (spaces.ts). A link
// or an intent enters a place without its root, so these open them directly.

const LOADING = "Loading cleaning history…";
const activityTimeline = (panel) => panel.getByRole("region", { name: "Activity timeline" });

const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", ...options });
  await page.evaluate(() => {
    window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [] };
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => snapshot(panel)).toMatchObject({ scene: "ready" });
  return panel;
};
const snapshot = (panel) => panel.evaluate((element) => {
  const state = element.getWorkspaceSnapshot();
  return { workflow: state.workflow, scene: state.resources.scene.status, runs: state.resources.runs.status,
    areas: state.resources.areas.status, plans: state.resources.plans.status };
});
const emit = (panel, detail) => panel.locator("matic-map-canvas-v4").evaluate((element, intent) =>
  element.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: intent, bubbles: true, composed: true })), detail);

test("Back from Map history shows the loaded Activity timeline, not a loading line", async ({ page }) => {
  const panel = await mount(page);
  await emit(panel, { type: "open-workflow", workflow: "history" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "history" });
  // Map history isn't the Activity root, so it doesn't load the timeline.
  // Back returns to Activity, which must load before its timeline is shown.
  await page.keyboard.press("Escape");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
  await expect(activityTimeline(panel)).toBeVisible();
  await expect(panel.getByText(LOADING, { exact: true })).toHaveCount(0);
});

test("Back from Your areas shows Plans loaded", async ({ page }) => {
  // Without home shortcuts, nothing reads the plans before Plans opens.
  const panel = await mount(page, { userData: null });
  await emit(panel, { type: "open-workflow", workflow: "areas" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "areas", areas: "ready", plans: "idle" });
  await page.keyboard.press("Escape");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans", plans: "ready" });
  await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
  await expect(panel.getByText("Loading…", { exact: true })).toHaveCount(0);
});

test("open-space loads Activity at its root and restores Plans at Your areas with its areas", async ({ page }) => {
  const panel = await mount(page);
  await openCustomAreas(panel);
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "areas", runs: "ready" });
  await emit(panel, { type: "open-space", space: "activity" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
  await expect(activityTimeline(panel)).toBeVisible();
  await expect(panel.getByText(LOADING, { exact: true })).toHaveCount(0);
  await emit(panel, { type: "open-space", space: "plans" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "areas", areas: "ready" });
  await expect(panel.getByRole("heading", { level: 2, name: "Your areas" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "New area" })).toBeVisible();
});

test("a screen entered while leaving a saved map reloads the live map and Activity", async ({ page }) => {
  const panel = await mount(page);
  await emit(panel, { type: "open-workflow", workflow: "history" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  const saved = await panel.evaluate((element) =>
    element.getWorkspaceSnapshot().resources.history.value.floors.find((floor) => !floor.active).id);
  await emit(panel, { type: "set-floor", floorId: saved });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().dataMode)).toBe("history");
  // Hold the live reload's catalog read, and every runs read.
  await page.evaluate(() => { window.__holdRuns = true; window.__panelFixture.deferNextCatalog(); });
  await emit(panel, { type: "open-space", space: "home" });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  // Activity's place is still Map history, so a run link is the way into Activity's runs.
  await emit(panel, { type: "open-run", runId: "run-1" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs" });
  // The catalog admission aborts reads in flight; the cleans are read after it.
  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect.poll(() => page.evaluate(() => window.__heldRuns?.length ?? 0)).toBeGreaterThan(0);
  await page.evaluate(() => { window.__holdRuns = false; window.__heldRuns.splice(0).forEach((release) => release()); });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
  await expect(activityTimeline(panel)).toBeVisible();
  await expect(panel.getByText(LOADING, { exact: true })).toHaveCount(0);
});
