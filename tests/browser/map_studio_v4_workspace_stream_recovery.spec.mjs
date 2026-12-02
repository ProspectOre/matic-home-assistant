import { expect, test } from "@playwright/test";
import { syntheticScene, syntheticManifest, installRobotPoses } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  // Browser full screen folded into Full map: map_studio_v4_map_surfaces.spec.mjs.

  test("coalesces 100 unrelated Home Assistant updates without workspace churn", async ({ page }) => {
    let catalogRequests = 0;
    await page.route("**/api/matic_robot/slam_entries*", async (route) => {
      catalogRequests += 1;
      await route.fulfill({ status: 200, contentType: "application/json", body: '{"entries":[]}' });
    });
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    const result = await page.evaluate(async () => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      let calls = 0;
      let updates = 0;
      let renders = 0;
      const Panel = customElements.get("matic-map-panel-v0-4-0");
      const originalUpdate = Panel.prototype.update;
      const originalRender = Panel.prototype.render;
      Panel.prototype.update = function update(changed) {
        updates += 1;
        return originalUpdate.call(this, changed);
      };
      Panel.prototype.render = function render() {
        renders += 1;
        return originalRender.call(this);
      };
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "synthetic-entry" } };
      const relevant = {
        "vacuum.synthetic": {
          state: "docked",
          attributes: { matic_entry_id: "synthetic-entry", battery_level: 91 },
        },
      };
      panel.hass = {
        connected: true,
        language: "en",
        user: { is_admin: true },
        states: relevant,
        callService: () => { calls += 1; },
      };
      document.body.append(panel);
      const settle = async () => {
        let settled = false;
        for (let attempt = 0; attempt < 5 && !settled; attempt += 1) settled = await panel.updateComplete;
      };
      await settle();
      for (let attempt = 0; attempt < 50 && panel.getWorkspaceSnapshot().resources.catalog.status === "loading"; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      await new Promise(resolve => setTimeout(resolve, 30));
      await settle();
      const beforeState = panel.getWorkspaceSnapshot();
      const beforeUpdates = updates;
      const beforeRenders = renders;
      for (let index = 0; index < 100; index += 1) {
        panel.hass = {
          ...panel.hass,
          states: { ...relevant, "sensor.unrelated": { state: String(index), attributes: {} } },
        };
        await settle();
      }
      return {
        calls,
        defined: Boolean(customElements.get("matic-map-panel-v0-4-0")),
        workspaceUnchanged: panel.getWorkspaceSnapshot() === beforeState,
        updateDelta: updates - beforeUpdates,
        renderDelta: renders - beforeRenders,
        lastUnrelatedState: panel.hass.states["sensor.unrelated"].state,
      };
    });
    expect(result).toEqual({ calls: 0, defined: true, workspaceUnchanged: true,
      updateDelta: 0, renderDelta: 0, lastUnrelatedState: "99" });
    // Every iteration replaces the test map with the next synthetic state;
    // no update may refetch the private catalog after initial admission.
    expect(catalogRequests).toBe(1);
  });

  test("rebuilds the HA adapter boundary when the connection instance changes", async ({ page }) => {
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async () => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      let fetches = 0;
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "synthetic-entry" } };
      panel.hass = {
        connected: true,
        language: "en",
        user: { id: "local-user", is_admin: true },
        states: { "vacuum.synthetic": {
            state: "docked",
            attributes: { matic_entry_id: "synthetic-entry", battery_level: 91 },
        } },
        fetchWithAuth: async () => {
          fetches += 1;
          return new Response('{"entries":[]}', { status: 200,
            headers: { "Content-Type": "application/json" } });
        },
      };
      document.body.append(panel);
      for (let attempt = 0; attempt < 5; attempt += 1) await panel.updateComplete;
      window.__adapterConnectionHarness = { panel, fetchCount: () => fetches };
    });
    await expect.poll(() => page.evaluate(() => window.__adapterConnectionHarness.fetchCount())).toBe(1);

    await page.evaluate(async () => {
      const { panel } = window.__adapterConnectionHarness;
      panel.hass = { ...panel.hass, connection: {} };
      for (let attempt = 0; attempt < 5; attempt += 1) await panel.updateComplete;
    });
    await expect.poll(() => page.evaluate(() => window.__adapterConnectionHarness.fetchCount())).toBe(2);
  });

  test("updates a live manifest on a pushed revision by fetching only its changed pages", async ({ page }) => {
    const initial = syntheticManifest("Initial room", 10);
    const updated = syntheticManifest("Updated room", 24);
    const pageRequests = [];
    let catalogRevision = 1;
    let catalogRequests = 0;
    let fullSceneRequests = 0;
    const fullScenePreferCached = [];
    let updateRequests = 0;
    let failNextUpdate = false;
    let holdNextFullScene = false;
    let releaseHeldFullScene;
    const heldFullSceneGate = new Promise((resolve) => { releaseHeldFullScene = resolve; });
    let releaseFirstUpdate;
    const firstUpdateGate = new Promise((resolve) => { releaseFirstUpdate = resolve; });
    const catalogEntry = () => ({
      entry_id: "synthetic-entry",
      scene_url: "/api/matic_robot/slam_scene/synthetic-entry",
      history_url: "/api/matic_robot/slam_history/synthetic-entry",
      areas_url: "/api/matic_robot/areas/synthetic-entry",
      plans_url: "/api/matic_robot/plans/synthetic-entry",
      map_revision: catalogRevision,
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
    });
    await page.route("**/api/matic_robot/slam_entries", (route) => {
      catalogRequests += 1;
      const entry = catalogEntry();
      if (catalogRequests === 2) entry.map_revision = 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ entries: [entry] }),
      });
    });
    await page.route("**/api/matic_robot/slam_scene/synthetic-entry", async (route) => {
      const preferCached = route.request().headers()["x-matic-prefer-cached"];
      if (preferCached) {
        fullSceneRequests += 1;
        fullScenePreferCached.push(preferCached);
        if (holdNextFullScene) await heldFullSceneGate;
      } else {
        // A pushed revision asks for the newest scene.
        updateRequests += 1;
        if (updateRequests === 1) await firstUpdateGate;
        if (failNextUpdate) {
          failNextUpdate = false;
          return route.fulfill({ status: 503, body: "temporary" });
        }
      }
      return route.fulfill({
        status: 200,
        body: (catalogRevision === 1 ? initial : updated).manifest,
        headers: {
          "Content-Type": "application/vnd.matic.slam-manifest",
          "X-Matic-Revision": String(catalogRevision),
          "X-Matic-Floor-Coherent": "1",
          ETag: `"scene-${catalogRevision}"`,
        },
      });
    });
    await page.route("**/api/matic_robot/slam_scene/synthetic-entry/pages?ids=*", (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids").split(",");
      pageRequests.push(ids);
      const known = new Map([...initial.pages, ...updated.pages]);
      return route.fulfill({ status: 200, body: Buffer.concat(ids.map((id) => known.get(id))),
        headers: { "Content-Type": "application/octet-stream" } });
    });
    await page.route("**/api/matic_robot/slam_history/synthetic-entry", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entry_id: "synthetic-entry",
        live_available: true,
        floors: [{
          id: "current",
          active: true,
          read_only: false,
          live_available: true,
          label: "House",
          snapshots: [],
        }],
      }),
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
      window.__followPanel = panel;
      window.__robotPoses.stream(true);
    });

    await expect.poll(async () => page.evaluate(() =>
      window.__followPanel.getWorkspaceSnapshot().map.exactPose)).toBe(true);
    await page.evaluate(() => {
      window.__poseStayedExact = new Promise((resolve) => {
        const deadline = performance.now() + 750;
        let stayedExact = true;
        const sample = () => {
          const state = window.__followPanel.getWorkspaceSnapshot();
          if ((state.resources.scene.value?.revision || 0) >= 2 && !state.map.exactPose) {
            stayedExact = false;
          }
          if (performance.now() >= deadline) resolve(stayedExact);
          else requestAnimationFrame(sample);
        };
        sample();
      });
    });
    catalogRevision = 2;
    await page.evaluate(() => window.__robotPoses.announceScene(2));
    await expect.poll(() => updateRequests).toBe(1);
    releaseFirstUpdate();
    await expect.poll(async () => page.evaluate(() => {
      const scene = window.__followPanel.getWorkspaceSnapshot().resources.scene.value;
      return { revision: scene?.revision, room: scene?.metadata.rooms[0]?.name };
    })).toEqual({ revision: 2, room: "Updated room" });
    expect(await page.evaluate(() => window.__poseStayedExact)).toBe(true);
    expect(fullSceneRequests).toBe(1);
    expect(fullScenePreferCached).toEqual(["1"]);
    expect(updateRequests).toBe(1);
    // The first load fetched both pages; the update only the page that changed.
    expect(pageRequests.map((ids) => ids.toSorted())).toEqual([
      [...initial.pages.keys()].toSorted(),
      [...updated.pages.keys()].filter((id) => !initial.pages.has(id)),
    ]);
    await expect.poll(() => catalogRequests, { timeout: 7_000 }).toBeGreaterThanOrEqual(2);
    expect(await page.evaluate(() => {
      const state = window.__followPanel.getWorkspaceSnapshot();
      return { revision: state.resources.scene.value?.revision, exactPose: state.map.exactPose };
    })).toEqual({ revision: 2, exactPose: true });
    expect(fullSceneRequests).toBe(1);
    const contentGeneration = await page.evaluate(() => window.__followPanel.getWorkspaceSnapshot().generation);
    await expect.poll(async () => page.evaluate(() =>
      window.__followPanel.getWorkspaceSnapshot().notice)).toBe(null);
    const send = (changes) => page.evaluate((pose) => window.__robotPoses.send(pose), changes);
    const shown = () => page.evaluate(() => {
      const state = window.__followPanel.getWorkspaceSnapshot();
      return { exactPose: state.map.exactPose, pose: state.resources.pose.value };
    });
    // A pose whose age is unknown places the robot's area, not its point.
    await send({ position: [11, 13], pose_age_seconds: null });
    await expect.poll(shown).toEqual({
      exactPose: false,
      pose: expect.objectContaining({ position: [11, 13], ageSeconds: null }),
    });
    await send({ position: null });
    await expect.poll(shown).toEqual({
      exactPose: false,
      pose: expect.objectContaining({ source: "current_area", position: null }),
    });
    await send({ position: [11, 13], pose_age_seconds: 0 });
    await expect.poll(shown).toEqual({
      exactPose: true,
      pose: expect.objectContaining({ position: [11, 13] }),
    });
    // A failed update read recovers through the catalog and a full scene read,
    // which keeps the verified frame and the robot's position while it loads.
    holdNextFullScene = true;
    catalogRevision = 3;
    failNextUpdate = true;
    await page.evaluate(() => window.__robotPoses.announceScene(3));
    await expect.poll(() => fullSceneRequests, { timeout: 7_000 }).toBe(2);
    expect(fullScenePreferCached).toEqual(["1", "1"]);
    expect(await page.evaluate(() => {
      const state = window.__followPanel.getWorkspaceSnapshot();
      return {
        exactPose: state.map.exactPose,
        pose: state.resources.pose.value?.position,
        sceneRevision: state.resources.scene.value?.revision,
        sceneStatus: state.resources.scene.status,
      };
    })).toEqual({
      exactPose: true,
      pose: [11, 13],
      sceneRevision: 2,
      sceneStatus: "loading",
    });
    expect(await page.evaluate(() => window.__followPanel.getWorkspaceSnapshot().generation)).toBe(contentGeneration);
    releaseHeldFullScene();
    await expect.poll(async () => page.evaluate(() =>
      window.__followPanel.getWorkspaceSnapshot().resources.scene.value?.revision)).toBe(3);
    await send({ map_session_key: "b".repeat(64) });
    await expect.poll(async () => (await shown()).exactPose).toBe(false);
    // The first recovery read can see the mismatched pose again; the next is five seconds later.
    await send({ map_session_key: "a".repeat(64) });
    await expect.poll(async () => (await shown()).exactPose, { timeout: 10_000 }).toBe(true);
    // A pose the backend can no longer place on this floor clears the marker.
    await send({ map_floor_coherent: false, map_session_key: null, position: null });
    await expect.poll(shown).toEqual({ exactPose: false, pose: null });
    // A point near the freshness limit keeps only its remaining lifetime, so a
    // robot that stops reporting disappears without another message; its session stays for last-seen.
    await send({ map_floor_coherent: true, map_session_key: "a".repeat(64), position: [11, 13] });
    await expect.poll(async () => (await shown()).exactPose, { timeout: 10_000 }).toBe(true);
    await page.evaluate(() => window.__robotPoses.stream(false));
    await send({ pose_age_seconds: 3 });
    expect((await shown()).exactPose).toBe(true);
    await expect.poll(async () => { const { exactPose, pose } = await shown(); return [exactPose, pose?.position, pose?.mapSessionKey]; }, { timeout: 2_500, intervals: [50, 100, 200] }).toEqual([false, null, "a".repeat(64)]);
    await send({ pose_age_seconds: 0 });
    await expect.poll(async () => (await shown()).exactPose).toBe(true);
    await page.evaluate(() => window.__followPanel.remove());
  });

  test("retains a verified same-floor scene while a new revision is built @safety", async ({ page }) => {
    const first = syntheticScene("Current room", 10);
    const second = syntheticScene("Updated room", 24);
    let revision = 1;
    let mapComplete = false;
    let sessionVerified = true;
    let sceneRequests = 0;
    let releaseSecond;
    const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
    let plansRequests = 0;
    let releasePlans;
    const plansGate = new Promise((resolve) => { releasePlans = resolve; });
    const entry = () => ({
      entry_id: "synthetic-entry",
      scene_url: "/api/matic_robot/slam_scene/synthetic-entry",
      history_url: "/api/matic_robot/slam_history/synthetic-entry",
      areas_url: "/api/matic_robot/areas/synthetic-entry",
      plans_url: "/api/matic_robot/plans/synthetic-entry",
      map_revision: revision,
      map_floor_coherent: true,
      map_session_verified: sessionVerified,
      map_session_key: sessionVerified ? "a".repeat(64) : null,
      runner_locked: false,
      stop_settle_pending: false,
      plan_running: false,
      native_reconciliation_pending: false,
      native_session_active: false,
      map_complete: mapComplete,
      map_truncated: false,
      selected_floor_ordinal: 1,
      map_floor_ordinal: 1,
      history_count: 0,
      history_floor_count: 1,
      map_health: mapComplete ? "ready" : "incomplete",
      stream_state: "connected",
      stream_failures: 0,
    });
    await page.route("**/api/matic_robot/slam_entries", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ entries: [entry()] }),
    }));
    await page.route("**/api/matic_robot/slam_scene/synthetic-entry", async (route) => {
      sceneRequests += 1;
      if (sceneRequests > 1) await secondGate;
      return route.fulfill({
        status: 200,
        body: sceneRequests === 1 ? first : second,
        headers: {
          "Content-Type": "application/vnd.matic.slam-scene",
          "X-Matic-Revision": String(sceneRequests === 1 ? 1 : 2),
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
        floors: [{ id: "current", active: true, read_only: false, live_available: true, snapshots: [] }],
      }),
    }));
    await page.route("**/api/matic_robot/plans/synthetic-entry", async (route) => {
      plansRequests += 1;
      await plansGate;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ rooms: [{ room_id: "room-1", name: "Room" }], plans: [], selected_plan: null }),
      });
    });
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
      };
      document.body.append(panel);
      window.__retainedScene = panel;
    });
    await expect.poll(async () => page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().resources.scene.value?.revision)).toBe(1);
    expect(await page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().map.complete)).toBe(false);
    await page.evaluate(() => {
      const shell = window.__retainedScene.shadowRoot.querySelector("matic-map-shell-v4");
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "open-workflow", workflow: "rooms" },
        bubbles: true,
        composed: true,
      }));
    });
    await expect.poll(() => plansRequests).toBe(1);
    expect(await page.evaluate(() => {
      const state = window.__retainedScene.getWorkspaceSnapshot();
      return {
        complete: state.map.complete,
        workflow: state.workflow,
        plans: state.resources.plans.status,
        selectedRooms: state.selection.roomIds.length,
      };
    })).toEqual({ complete: false, workflow: "rooms", plans: "loading", selectedRooms: 0 });
    mapComplete = true;
    await expect.poll(async () => page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().map.complete), { timeout: 10_000 }).toBe(true);
    sessionVerified = false;
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__retainedScene.getWorkspaceSnapshot();
      return { coherence: state.coherence, plans: state.resources.plans.status };
    }), { timeout: 10_000 }).toEqual({ coherence: "verifying", plans: "loading" });
    releasePlans();
    await expect.poll(async () => page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
    sessionVerified = true;
    revision = 2;
    await expect.poll(() => sceneRequests, { timeout: 10_000 }).toBe(2);
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__retainedScene.getWorkspaceSnapshot();
      return { workflow: state.workflow, plans: state.resources.plans.status };
    })).toEqual({ workflow: "rooms", plans: "ready" });
    expect(await page.evaluate(() => {
      const state = window.__retainedScene.getWorkspaceSnapshot();
      return {
        available: state.map.available,
        status: state.resources.scene.status,
        retainedRevision: state.resources.scene.value?.revision,
      };
    })).toEqual({ available: true, status: "loading", retainedRevision: 1 });
    releaseSecond();
    await expect.poll(async () => page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().resources.scene.value?.revision)).toBe(2);
    await page.evaluate(() => {
      window.__retainedScene.hass = { ...window.__retainedScene.hass, connected: false };
    });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__retainedScene.getWorkspaceSnapshot();
      return {
        coherence: state.coherence,
        available: state.map.available,
        exactPose: state.map.exactPose,
        workflow: state.workflow,
        plans: state.resources.plans.status,
        revision: state.resources.scene.value?.revision,
      };
    })).toEqual({
      coherence: "degraded",
      available: true,
      exactPose: false,
      workflow: "rooms",
      plans: "ready",
      revision: 2,
    });
    await page.evaluate(() => {
      window.__retainedScene.hass = { ...window.__retainedScene.hass, connected: true };
    });
    await expect.poll(async () => page.evaluate(() =>
      window.__retainedScene.getWorkspaceSnapshot().coherence), { timeout: 10_000 }).toBe("current");
  });

  test("keeps one stable loading surface while a timed-out scene build is rejoined", async ({ page }) => {
    const scene = syntheticScene("Stable room", 18);
    await page.addInitScript(() => {
      const nativeSetTimeout = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => nativeSetTimeout(
        callback,
        delay === 60_000 ? 25 : delay,
        ...args,
      );
    });
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async (sceneBytes) => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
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
        fetchWithAuth: async (path, init) => {
          // Match Home Assistant's live auth boundary: a native Headers object
          // cannot be merged into the authenticated request, while a plain record
          // is accepted. This guards scene and page requests against silent 401s.
          if (init?.headers instanceof Headers) {
            return new Response("", { status: 401 });
          }
          if (path === "/api/matic_robot/slam_entries") {
            return new Response(JSON.stringify({ entries: [entry] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (path === entry.scene_url) {
            sceneRequests += 1;
            if (sceneRequests === 1) {
              return new Promise((_resolve, reject) => {
                init.signal.addEventListener("abort", () => {
                  reject(new DOMException("Aborted", "AbortError"));
                }, { once: true });
              });
            }
            return new Response(new Uint8Array(sceneBytes), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.matic.slam-scene",
                "X-Matic-Revision": "1",
                "X-Matic-Floor-Coherent": "1",
              },
            });
          }
          if (path === entry.history_url) {
            return new Response(JSON.stringify({
              entry_id: "synthetic-entry",
              live_available: true,
              floors: [{
                id: "current",
                active: true,
                read_only: false,
                live_available: true,
                label: "House",
                snapshots: [],
              }],
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return new Response("", { status: 404 });
        },
      };
      document.body.append(panel);
      const samples = [];
      const sampler = window.setInterval(() => {
        const state = panel.getWorkspaceSnapshot();
        samples.push({
          scene: state.resources.scene.status,
          available: state.map.available,
        });
      }, 2);
      window.__slowScene = { panel, samples, sampler, get sceneRequests() { return sceneRequests; } };
    }, [...scene]);

    await expect.poll(async () => page.evaluate(() => {
      const state = window.__slowScene.panel.getWorkspaceSnapshot();
      return { status: state.resources.scene.status, available: state.map.available };
    })).toEqual({ status: "ready", available: true });

    const result = await page.evaluate(() => {
      window.clearInterval(window.__slowScene.sampler);
      return {
        requests: window.__slowScene.sceneRequests,
        samples: window.__slowScene.samples,
      };
    });
    expect(result.requests).toBe(2);
    expect(result.samples.some((sample) => sample.scene === "loading")).toBe(true);
    expect(result.samples.some((sample) => sample.scene === "error")).toBe(false);
    expect(result.samples.some((sample) => sample.available && sample.scene !== "ready")).toBe(false);
  });

  test("routes Stop through the server even when the catalog has no managed plan @safety", async ({ page }) => {
    const scene = syntheticScene("Direct room", 18);
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async (sceneBytes) => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      const calls = [];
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
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "synthetic-entry" } };
      const hass = {
        connected: true,
        language: "en",
        user: { id: "synthetic-user", is_admin: true },
        states: {
          "vacuum.synthetic": {
            state: "cleaning",
            attributes: { matic_entry_id: "synthetic-entry", battery_level: 91 },
          },
        },
        callService: async (...args) => { calls.push(args); },
        fetchWithAuth: async (path) => {
          if (path === "/api/matic_robot/slam_entries") {
            return new Response(JSON.stringify({ entries: [entry] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (path === entry.scene_url) {
            return new Response(new Uint8Array(sceneBytes), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.matic.slam-scene",
                "X-Matic-Revision": "1",
                "X-Matic-Floor-Coherent": "1",
              },
            });
          }
          if (path === entry.history_url) {
            return new Response(JSON.stringify({
              entry_id: "synthetic-entry",
              live_available: true,
              floors: [{ id: "current", active: true, read_only: false, live_available: true, snapshots: [] }],
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return new Response("", { status: 404 });
        },
      };
      panel.hass = hass;
      document.body.append(panel);
      window.__directStop = { panel, calls };
    }, [...scene]);

    await expect.poll(async () => page.evaluate(() =>
      window.__directStop.panel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
    await page.evaluate(() => {
      const shell = window.__directStop.panel.shadowRoot.querySelector("matic-map-shell-v4");
      shell.dispatchEvent(new CustomEvent("matic-workspace-action", {
        detail: { id: "stop" },
        bubbles: true,
        composed: true,
      }));
    });
    await expect.poll(async () => page.evaluate(() => window.__directStop.calls.length)).toBe(1);
    expect(await page.evaluate(() => window.__directStop.calls[0].slice(0, 2)))
      .toEqual(["matic_robot", "stop_intelligent_cleaning"]);
    expect(await page.evaluate(() => window.__directStop.calls[0][2].include_unmanaged)).toBe(true);
  });

  test("fails motion closed when the private catalog reports managed work @safety", async ({ page }) => {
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
        fetchWithAuth: async (path) => {
          if (path === "/api/matic_robot/slam_entries") {
            return new Response(JSON.stringify({ entries: [{
              entry_id: "synthetic-entry",
              scene_url: "/api/matic_robot/slam_scene/synthetic-entry",
              history_url: "/api/matic_robot/slam_history/synthetic-entry",
              areas_url: "/api/matic_robot/areas/synthetic-entry",
              plans_url: "/api/matic_robot/plans/synthetic-entry",
              map_revision: 7,
              map_floor_coherent: true,
              map_session_verified: true,
              map_session_key: "a".repeat(64),
              runner_locked: true,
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
            }] }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return new Response("", { status: 503 });
        },
      };
      document.body.append(panel);
      window.__managedPanel = panel;
    });

    await expect.poll(async () => page.evaluate(() => ({
      catalog: window.__managedPanel.getWorkspaceSnapshot().resources.catalog.status,
      locked: window.__managedPanel.getWorkspaceSnapshot().managedLock,
    }))).toEqual({ catalog: "ready", locked: true });
    expect(await page.evaluate(async () => {
      const module = await import("/map_studio_v4-review/review.js");
      return module.canStartMotion(window.__managedPanel.getWorkspaceSnapshot());
    })).toBe(false);
  });

});
