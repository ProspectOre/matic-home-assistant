import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, syntheticScene, installRobotPoses } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {
  test("production entry excludes the gallery and review reuses its compiled constructors", async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(async () => {
      await import("/map_studio_v4/index.js");
      const panel = customElements.get("matic-map-panel-v0-4-0");
      const shell = customElements.get("matic-map-shell-v4");
      const galleryBeforeReview = Boolean(customElements.get("matic-map-studio-gallery-v0-4-0"));
      await import("/map_studio_v4-review/review.js");
      return {
        productionPanel: Boolean(panel), galleryBeforeReview,
        galleryAfterReview: Boolean(customElements.get("matic-map-studio-gallery-v0-4-0")),
        samePanel: panel === customElements.get("matic-map-panel-v0-4-0"),
        sameShell: shell === customElements.get("matic-map-shell-v4"),
      };
    });
    expect(result).toEqual({ productionPanel: true, galleryBeforeReview: false,
      galleryAfterReview: true, samePanel: true, sameShell: true });
  });

  test("registers the v0.4 panel and gallery without replacing v0.3 tags", async ({ page }) => {
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });

    expect(await page.evaluate(async () => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      await customElements.whenDefined("matic-map-studio-gallery-v0-4-0");
      return {
        panelV4: Boolean(customElements.get("matic-map-panel-v0-4-0")),
        galleryV4: Boolean(customElements.get("matic-map-studio-gallery-v0-4-0")),
        panelV3: Boolean(customElements.get("matic-map-panel-v0-3-1")),
      };
    })).toEqual({ panelV4: true, galleryV4: true, panelV3: false });
  });

  test("registers isolated constructors for successive content-addressed builds", async ({ page }) => {
    await page.goto("/");
    const tags = await page.evaluate(async () => {
      const first = await import("/matic_robot/0.4.0b1-aaaaaaaaaaaa/map-studio-v4/index.js");
      const second = await import("/matic_robot/0.4.0b1-bbbbbbbbbbbb/map-studio-v4/index.js");
      return [first.MATIC_MAP_PANEL_TAG, second.MATIC_MAP_PANEL_TAG];
    });
    expect(tags).toEqual([
      "matic-map-panel-v0-4-0-aaaaaaaaaaaa",
      "matic-map-panel-v0-4-0-bbbbbbbbbbbb",
    ]);
    expect(await page.evaluate((names) => names.every((name) => Boolean(customElements.get(name))), tags))
      .toBe(true);
  });

  test("rebuilds the live workspace after a cold browser reload", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.goto("/map-studio-v4-audit");
    const gallery = page.locator(GALLERY_TAG);
    await expect(gallery).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "Home" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Choose rooms" })).toBeVisible();

    await page.reload();
    const reloaded = page.locator(GALLERY_TAG);
    await expect(reloaded).toBeVisible();
    await expect(reloaded.getByRole("heading", { name: "Home" })).toBeVisible();
    await expect(reloaded.getByRole("button", { name: "Choose rooms" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("disposes polling and the pose subscription on unload and reattaches with fresh controllers", async ({ page }) => {
    const scene = syntheticScene("Room", 10);
    let catalogRequests = 0;
    let sceneRequests = 0;
    const entry = {
      entry_id: "synthetic-entry",
      scene_url: "/api/matic_robot/slam_scene/synthetic-entry",
      history_url: "/api/matic_robot/slam_history/synthetic-entry",
      areas_url: "/api/matic_robot/areas/synthetic-entry",
      plans_url: "/api/matic_robot/plans/synthetic-entry",
      map_revision: 1,
      map_floor_coherent: true,
      map_session_verified: true,
      map_session_key: "a".repeat(64),
      runner_locked: false,
      stop_settle_pending: false,
      plan_running: false,
      native_reconciliation_pending: false,
      native_session_active: false,
      map_complete: true,
      map_truncated: false,
      selected_floor_ordinal: 1,
      map_floor_ordinal: 1,
      history_count: 0,
      history_floor_count: 1,
      map_health: "ready",
      stream_state: "connected",
      stream_failures: 0,
    };
    await page.route("**/api/matic_robot/slam_entries", (route) => {
      catalogRequests += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ entries: [entry] }),
      });
    });
    await page.route("**/api/matic_robot/slam_scene/synthetic-entry", (route) => {
      sceneRequests += 1;
      return route.fulfill({
        status: 200,
        body: scene,
        headers: {
          "Content-Type": "application/vnd.matic.slam-scene",
          "X-Matic-Revision": "1",
          "X-Matic-Floor-Coherent": "1",
        },
      });
    });
    await page.route("**/api/matic_robot/slam_history/synthetic-entry", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entry_id: "synthetic-entry",
        live_available: true,
        floors: [
          { id: "current", active: true, read_only: false, live_available: true, snapshots: [] },
          {
            id: "saved-floor",
            active: false,
            read_only: true,
            live_available: false,
            label: "Saved floor",
            ordinal: 2,
            snapshots: [{
              id: "saved-snapshot",
              created_at: "2026-08-29T14:00:00Z",
              revision: 1,
              point_count: 4,
              scene_url: "/synthetic-history-saved",
            }],
          },
        ],
      }),
    }));
    await page.route("**/synthetic-history-saved", (route) => route.fulfill({
      status: 200,
      body: scene,
      headers: {
        "Content-Type": "application/vnd.matic.slam-scene",
        "X-Matic-Revision": "1",
        "X-Matic-Floor-Coherent": "1",
      },
    }));

    await installRobotPoses(page);
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async () => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "synthetic-entry" } };
      panel.hass = {
        connected: true,
        language: "en",
        user: { id: "synthetic-user", is_admin: true },
        states: {
          "vacuum.synthetic": {
            state: "docked",
            attributes: { matic_entry_id: "synthetic-entry", battery_level: 91 },
          },
        },
        fetchWithAuth: (path, init) => fetch(path, init),
        connection: window.__robotPoses.connection,
      };
      document.body.append(panel);
      window.__lifecyclePanel = panel;
    });

    await expect.poll(async () => page.evaluate(() => {
      const state = window.__lifecyclePanel.getWorkspaceSnapshot();
      return { coherence: state.coherence, scene: state.resources.scene.status };
    })).toEqual({ coherence: "current", scene: "ready" });
    const subscriptions = () => page.evaluate(() => ({ opened: window.__robotPoses.opened, closed: window.__robotPoses.closed }));
    await expect.poll(subscriptions).toEqual({ opened: 1, closed: 0 });
    const mounted = { catalogRequests, sceneRequests };

    await page.evaluate(() => window.__lifecyclePanel.remove());
    // Allow disconnectedCallback to abort the current requests and clear the
    // polling timer before checking that detached panels stay completely quiet.
    await page.waitForTimeout(1_200);
    expect({ catalogRequests, sceneRequests }).toEqual(mounted);
    expect(await subscriptions()).toEqual({ opened: 1, closed: 1 });

    await page.evaluate(() => document.body.append(window.__lifecyclePanel));
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__lifecyclePanel.getWorkspaceSnapshot();
      return {
        coherence: state.coherence,
        scene: state.resources.scene.status,
      };
    })).toMatchObject({ coherence: "current", scene: "ready" });
    // A retained scene can already be ready while the fresh controllers are
    // starting their reads. Wait for each request instead of treating that
    // retained render as proof that every asynchronous read has started.
    await expect.poll(() => catalogRequests).toBeGreaterThan(mounted.catalogRequests);
    await expect.poll(() => sceneRequests).toBeGreaterThan(mounted.sceneRequests);
    await expect.poll(subscriptions).toEqual({ opened: 2, closed: 1 });

    await page.evaluate(() => {
      const shell = window.__lifecyclePanel.shadowRoot.querySelector("matic-map-shell-v4");
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "open-workflow", workflow: "history" },
        bubbles: true,
        composed: true,
      }));
    });
    await expect.poll(async () => page.evaluate(() =>
      window.__lifecyclePanel.getWorkspaceSnapshot().workflow)).toBe("history");
    await expect.poll(async () => page.evaluate(() =>
      window.__lifecyclePanel.getWorkspaceSnapshot().resources.history.status)).toBe("ready");

    await page.evaluate(() => {
      const shell = window.__lifecyclePanel.shadowRoot.querySelector("matic-map-shell-v4");
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-floor", floorId: "saved-floor" },
        bubbles: true,
        composed: true,
      }));
    });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__lifecyclePanel.getWorkspaceSnapshot();
      return {
        dataMode: state.dataMode,
        floorId: state.selection.floorId,
        workflow: state.workflow,
        scene: state.resources.scene.status,
      };
    })).toEqual({ dataMode: "history", floorId: "saved-floor", workflow: "history", scene: "ready" });
    const historical = { catalogRequests, sceneRequests };
    await page.evaluate(() => window.__lifecyclePanel.remove());
    await page.waitForTimeout(1_200);
    expect({ catalogRequests, sceneRequests }).toEqual(historical);
    await page.evaluate(() => document.body.append(window.__lifecyclePanel));
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__lifecyclePanel.getWorkspaceSnapshot();
      return {
        dataMode: state.dataMode,
        floorId: state.selection.floorId,
        scene: state.resources.scene.status,
      };
    })).toEqual({ dataMode: "history", floorId: "saved-floor", scene: "ready" });
    expect(catalogRequests).toBeGreaterThan(historical.catalogRequests);
    expect(sceneRequests).toBe(historical.sceneRequests);

    await page.evaluate(() => window.__lifecyclePanel.remove());
    const beforeOfflineReattach = { catalogRequests, sceneRequests, subscriptions: await subscriptions() };
    // Update the HA projection while the element is detached, then reattach it
    // synchronously so connectedCallback must use current properties rather
    // than the stale connected projection from its previous mount.
    await page.evaluate(() => {
      const panel = window.__lifecyclePanel;
      panel.hass = { ...panel.hass, connected: false };
      document.body.append(panel);
    });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__lifecyclePanel.getWorkspaceSnapshot();
      return { connected: state.host.connected, coherence: state.coherence };
    })).toEqual({ connected: false, coherence: "degraded" });
    await page.waitForTimeout(1_200);
    expect({ catalogRequests, sceneRequests, subscriptions: await subscriptions() }).toEqual(beforeOfflineReattach);
    await page.evaluate(() => window.__lifecyclePanel.remove());
  });

  test("does not revoke a verified map for same-entry HA telemetry updates", async ({ page }) => {
    await installPanelFixture(page);
    await page.evaluate(async () => {
      window.__galleryModule = await import("/map_studio_v4-review/review.js");
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      const panel = window.__panelFixture.createPanel();
      document.body.append(panel);
      window.__telemetryPanel = panel;
    });
    await expect.poll(() => page.evaluate(() => {
      const module = window.__galleryModule;
      const panel = window.__telemetryPanel;
      const state = panel.getWorkspaceSnapshot();
      return {
        coherence: state.coherence,
        canEdit: module.canEditCoordinates(state),
        canReadFloorResources: module.canReadFloorResources(state),
      };
    })).toEqual({ coherence: "current", canEdit: true, canReadFloorResources: true });

    const updates = await page.evaluate(async () => {
      const panel = window.__telemetryPanel;
      const module = window.__galleryModule;
      const originalFetchWithAuth = panel.hass.fetchWithAuth;
      window.__telemetryCatalogRequests = 0;
      panel.hass = {
        ...panel.hass,
        fetchWithAuth: async (path, ...args) => {
          if (String(path).endsWith("slam_entries")) window.__telemetryCatalogRequests += 1;
          return originalFetchWithAuth(path, ...args);
        },
      };
      await panel.updateComplete;
      const generation = panel.getWorkspaceSnapshot().generation;
      const update = async (patch) => {
        const vacuum = panel.hass.states["vacuum.synthetic"];
        panel.hass = {
          ...panel.hass,
          states: { ...panel.hass.states, "vacuum.synthetic": { ...vacuum, ...patch } },
        };
        await panel.updateComplete;
        const state = panel.getWorkspaceSnapshot();
        return {
          coherence: state.coherence,
          canEdit: module.canEditCoordinates(state),
          canReadFloorResources: module.canReadFloorResources(state),
          generation: state.generation,
          catalogRequests: window.__telemetryCatalogRequests,
        };
      };
      const battery = await update({ attributes: { ...panel.hass.states["vacuum.synthetic"].attributes, battery_level: 90 } });
      const activity = await update({ state: "cleaning" });
      return { battery, activity, generation };
    });

    for (const update of [updates.battery, updates.activity]) {
      expect(update).toMatchObject({
        coherence: "current", canEdit: true, canReadFloorResources: true,
        generation: updates.generation, catalogRequests: 0,
      });
    }

    const offline = await page.evaluate(async () => {
      const panel = window.__telemetryPanel;
      const module = window.__galleryModule;
      panel.hass = { ...panel.hass, connected: false };
      await panel.updateComplete;
      const disconnected = panel.getWorkspaceSnapshot();
      const vacuum = panel.hass.states["vacuum.synthetic"];
      panel.hass = {
        ...panel.hass,
        states: {
          ...panel.hass.states,
          "vacuum.synthetic": {
            ...vacuum,
            attributes: { ...vacuum.attributes, battery_level: 89 },
          },
        },
      };
      await panel.updateComplete;
      const afterTelemetry = panel.getWorkspaceSnapshot();
      return [disconnected, afterTelemetry].map((state) => ({
        connected: state.host.connected,
        coherence: state.coherence,
        canEdit: module.canEditCoordinates(state),
        canReadFloorResources: module.canReadFloorResources(state),
      }));
    });
    expect(offline).toEqual([
      { connected: false, coherence: "degraded", canEdit: false, canReadFloorResources: false },
      { connected: false, coherence: "degraded", canEdit: false, canReadFloorResources: false },
    ]);
    await page.evaluate(() => window.__telemetryPanel.remove());
  });

  test("revokes action authority across detach until fresh catalog proof completes", async ({ page }) => {
    await page.clock.install();
    await installPanelFixture(page);
    await page.evaluate(async () => {
      window.__remountModule = await import("/map_studio_v4-review/review.js");
      const panel = window.__panelFixture.createPanel();
      document.body.append(panel);
      window.__remountPanel = panel;
    });
    await expect.poll(() => page.evaluate(() => {
      const module = window.__remountModule;
      const state = window.__remountPanel.getWorkspaceSnapshot();
      return {
        coherence: state.coherence,
        scene: state.resources.scene.status,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
      };
    })).toEqual({ coherence: "current", scene: "ready", canEdit: true, canStart: true });

    await page.evaluate(() => {
      const panel = window.__remountPanel;
      const original = panel.hass.fetchWithAuth;
      const gates = [{ release: null, signal: null }, { release: null, signal: null }];
      const harness = window.__remountGap = { panel, calls: 0, gates };
      panel.hass = {
        ...panel.hass,
        fetchWithAuth: (path, init) => {
          if (String(path).endsWith("slam_entries")) {
            const gate = gates[harness.calls++];
            if (gate) {
              gate.signal = init?.signal ?? null;
              return new Promise((resolve, reject) => {
                gate.release = () => { void original(path, init).then(resolve, reject); };
              });
            }
          }
          return original(path, init);
        },
      };
    });
    // The live controller's five-second catalog poll is held across detach.
    await page.clock.fastForward(5_000);
    await expect.poll(() => page.evaluate(() => window.__remountGap.calls)).toBe(1);
    const beforeDetach = await page.evaluate(() => {
      const state = window.__remountPanel.getWorkspaceSnapshot();
      const module = window.__remountModule;
      return {
        generation: state.generation,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
      };
    });
    expect(beforeDetach).toMatchObject({ canEdit: true, canStart: true });

    await page.evaluate(() => { window.__panelFixture.holdWorkspaceSnapshots(); window.__remountPanel.remove(); });
    const detached = await page.evaluate(() => {
      const state = window.__remountPanel.getWorkspaceSnapshot();
      const module = window.__remountModule;
      return {
        generation: state.generation,
        coherence: state.coherence,
        exactPose: state.map.exactPose,
        retainedScene: state.resources.scene.value !== null,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
        staleRequestAborted: window.__remountGap.gates[0].signal?.aborted ?? false,
      };
    });
    expect(detached).toEqual({
      generation: beforeDetach.generation + 1,
      coherence: "verifying",
      exactPose: false,
      retainedScene: true,
      canEdit: false,
      canStart: false,
      staleRequestAborted: true,
    });

    await page.evaluate(() => document.body.append(window.__remountPanel));
    await expect.poll(() => page.evaluate(() => window.__remountGap.calls)).toBe(2);
    const reattachedPending = await page.evaluate(() => {
      const state = window.__remountPanel.getWorkspaceSnapshot();
      const module = window.__remountModule;
      return {
        generation: state.generation,
        coherence: state.coherence,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
      };
    });
    expect(reattachedPending).toEqual({
      generation: detached.generation,
      coherence: "verifying",
      canEdit: false,
      canStart: false,
    });

    // Resolve the disposed controller's response while the new controller's
    // authoritative catalog is still held; the old result must not re-admit it.
    await page.evaluate(() => window.__remountGap.gates[0].release());
    await page.evaluate(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
    const afterStaleResult = await page.evaluate(() => {
      const state = window.__remountPanel.getWorkspaceSnapshot();
      const module = window.__remountModule;
      return {
        generation: state.generation,
        coherence: state.coherence,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
      };
    });
    expect(afterStaleResult).toEqual(reattachedPending);

    await page.evaluate(() => { window.__remountGap.gates[1].release(); window.__panelFixture.releaseWorkspaceSnapshots(); });
    await expect.poll(() => page.evaluate(() => {
      const state = window.__remountPanel.getWorkspaceSnapshot();
      const module = window.__remountModule;
      return {
        coherence: state.coherence,
        scene: state.resources.scene.status,
        canEdit: module.canEditCoordinates(state),
        canStart: module.canStartMotion(state),
      };
    })).toEqual({ coherence: "current", scene: "ready", canEdit: true, canStart: true });
    expect(await page.evaluate(() => window.__remountPanel.getWorkspaceSnapshot().generation))
      .toBeGreaterThan(detached.generation);
    await page.evaluate(() => window.__remountPanel.remove());
  });
});
