import { expect, test } from "@playwright/test";
import { loadCard } from "./map_studio_v4_card_fixture.mjs";
import { installPanelFixture, trackMapWorkers } from "./map_studio_v4_panel_fixture.mjs";

for (const moduleSource of ["typescript", "packaged"]) {
  test(`@safety request diagnostics are passive and scoped to the mounted controller (${moduleSource})`, async ({ page }) => {
    // Without a websocket, so only HTTP requests are counted.
    await installPanelFixture(page, { moduleSource, userData: null });
    await page.evaluate(() => {
      const panel = window.__panelFixture.createPanel();
      window.diagnosticsPanel = panel;
      document.body.append(panel);
    });
    await expect.poll(() => page.evaluate(() => window.diagnosticsPanel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
    const result = await page.evaluate(() => {
      const panel = window.diagnosticsPanel;
      const before = panel.getWorkspaceSnapshot();
      const fixture = window.__panelFixture;
      const reads = fixture.catalogReads;
      const stats = fixture.stats();
      const first = panel.getRequestDiagnostics();
      let unchanged = true;
      for (let i = 0; i < 100; i += 1) {
        unchanged &&= JSON.stringify(panel.getRequestDiagnostics()) === JSON.stringify(first);
      }
      const passive = panel.getWorkspaceSnapshot() === before
        && reads === fixture.catalogReads && JSON.stringify(stats) === JSON.stringify(fixture.stats());
      const frozen = Object.isFrozen(first) && Object.isFrozen(first.http)
        && Object.values(first.http).every(Object.isFrozen);
      panel.remove();
      const detached = panel.getRequestDiagnostics();
      document.body.append(panel);
      const remounted = panel.getRequestDiagnostics();
      panel.remove();
      return { first, unchanged, passive, frozen, detached, remounted };
    });
    expect(result.first.http.catalog.completed).toBeGreaterThan(0);
    expect(result.first.http.scene.completed).toBeGreaterThan(0);
    expect(result.first.workspace).toBeNull();
    expect(result.unchanged).toBe(true);
    expect(result.passive).toBe(true);
    expect(result.frozen).toBe(true);
    expect(result.detached).toEqual({ http: null, workspace: null, actionsPending: 0 });
    expect(result.remounted.actionsPending).toBe(0);
    for (const metric of Object.values(result.remounted.http)) expect(metric.requests).toBe(0);
    expect(JSON.stringify(result.first)).not.toMatch(/synthetic|entry_id|floor|\/api\//u);
  });
}

test("20 admitted panel lifecycles release resources and ignore late history scenes", async ({ page }) => {
  // Without a websocket: the workspace transport's catalog refresh would add a scene read.
  const fixtureInfo = await installPanelFixture(page, { userData: null });
  const result = await page.evaluate(async ({ panelTag }) => {
    await customElements.whenDefined(panelTag);
    const fixture = window.__panelFixture;
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 2_000; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      throw new Error(`panel state did not reach ${label}`);
    };
    const send = (shell, detail) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail, bubbles: true, composed: true,
    }));

    let resolvedHistoryScenes = 0;
    for (let cycle = 0; cycle < 20; cycle += 1) {
      const panel = fixture.createPanel();
      document.body.append(panel);
      await panel.updateComplete;
      await waitFor(() => panel.getWorkspaceSnapshot().resources.scene.status === "ready", "initial live scene");
      if (window.__panelFixturePopstateCount() !== 1) throw new Error("mounted panel did not own exactly one popstate listener");
      const shell = panel.shadowRoot.querySelector("matic-map-shell-v4");

      send(shell, { type: "open-workflow", workflow: "plans" });
      await waitFor(() => panel.getWorkspaceSnapshot().workflow === "plans"
        && panel.getWorkspaceSnapshot().resources.plans.status === "ready", "plans workflow");
      send(shell, { type: "open-workflow", workflow: "draw" });
      await waitFor(() => panel.getWorkspaceSnapshot().workflow === "draw"
        && panel.getWorkspaceSnapshot().resources.areas.status === "ready", "draw workflow");
      send(shell, { type: "open-workflow", workflow: "history" });
      await waitFor(() => panel.getWorkspaceSnapshot().workflow === "history"
        && panel.getWorkspaceSnapshot().resources.history.status === "ready", "history workflow");
      while (resolvedHistoryScenes < fixture.pendingHistoryScenes.length) {
        fixture.pendingHistoryScenes[resolvedHistoryScenes++]();
      }
      await waitFor(() => panel.getWorkspaceSnapshot().resources.scene.status === "ready", "history workflow scene");
      const savedFloorResponseIndex = fixture.pendingHistoryScenes.length;
      send(shell, { type: "set-floor", floorId: "saved-1" });
      await waitFor(() => panel.getWorkspaceSnapshot().selection.floorId === "saved-1"
        && panel.getWorkspaceSnapshot().dataMode === "history"
        && panel.getWorkspaceSnapshot().resources.scene.status === "loading"
        && fixture.pendingHistoryScenes.length > savedFloorResponseIndex, "saved floor scene request");

      panel.remove();
      await panel.updateComplete;
      if (window.__panelFixturePopstateCount() !== 0) throw new Error("panel popstate listener survived detach");
      const disposedState = panel.getWorkspaceSnapshot();
      fixture.pendingHistoryScenes[savedFloorResponseIndex]();
      resolvedHistoryScenes = savedFloorResponseIndex + 1;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (panel.getWorkspaceSnapshot() !== disposedState
        || panel.getWorkspaceSnapshot().selection.floorId !== "saved-1"
        || panel.getWorkspaceSnapshot().resources.scene.status !== "loading") {
        throw new Error("late history response revived a detached panel");
      }
    }
    return fixture.stats();
  }, { panelTag: fixtureInfo.panelTag });

  expect(result).toEqual({
    workersCreated: 20,
    workersTerminated: 20,
    urlsCreated: 20,
    urlsRevoked: 20,
    activePopstateListeners: 0,
    pendingHistoryScenes: 20,
    planReads: 20,
    serviceCalls: 0,
  });
});

test("a connected first mount reads the catalog once and starts a worker only for a map", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", liveManifest: true });
  await page.evaluate(async () => {
    const fixture = window.__panelFixture;
    fixture.deferNextCatalog();
    const panel = fixture.createPanel();
    document.body.append(panel);
    await panel.updateComplete;
  });
  const panel = page.locator(panelTag);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  const before = await page.evaluate(() => {
    const fixture = window.__panelFixture;
    const pending = { reads: fixture.catalogReads, ...fixture.stats() };
    fixture.releaseCatalog();
    return pending;
  });
  expect(before).toMatchObject({ reads: 1, workersCreated: 0, urlsCreated: 0 });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.workspaceCalls
    .some(({ type }) => type === "matic_robot/workspace_subscribe"))).toBe(true);
  expect(await page.evaluate(() => window.__panelFixture.catalogReads)).toBe(1);
  await panel.evaluate(el => el.remove());
  expect(await page.evaluate(() => window.__panelFixture.stats())).toMatchObject({
    workersCreated: 1, workersTerminated: 1, urlsCreated: 1, urlsRevoked: 1,
  });
});

test("a dashboard map releases its decoder on every detach and draws again on reattach", async ({ page }) => {
  await trackMapWorkers(page);
  const card = await loadCard(page);
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    await expect.poll(() => page.evaluate(() => window.__panelFixtureResources.workersCreated)).toBe(cycle);
    await expect.poll(() => card.locator(".map-canvas").evaluate(el => el.state?.map.available)).toBe(true);
    const stats = await card.evaluate((el, cycle) => {
      const parent = el.parentElement;
      el.remove();
      const released = { ...window.__panelFixtureResources };
      if (cycle < 3) parent.append(el);
      return released;
    }, cycle);
    expect(stats).toEqual({
      workersCreated: cycle, workersTerminated: cycle, urlsCreated: cycle, urlsRevoked: cycle,
    });
  }
});
