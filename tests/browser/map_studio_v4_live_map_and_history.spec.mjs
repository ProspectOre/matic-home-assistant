import { expect, test } from "@playwright/test";
import { GALLERY_TAG, loadEffectHarness, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  // One floor: a home with several reads its floor list once optional UI is ready (map_studio_v4_floor_discovery.spec.mjs).
  test("a healthy live map leaves saved history deferred until requested", async ({ page }) => {
    await loadEffectHarness(page);
    const reads = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const ready = createGalleryState("ready"), saved = ready.resources.history.value, entry = { ...ready.resources.entry, historyFloorCount: 1 };
      const initial = { ...ready, resources: { ...ready.resources, entry, history: { status: "idle", value: null, problem: null } } };
      const store = new WorkspaceStore(initial);
      let historyReads = 0;
      const effects = new EffectController(store, {
        catalog: async () => [entry],
        history: async () => { historyReads++; return { ...saved, floors: saved.floors.slice(0, 1) }; },
        scene: async (_url, revision, floorCoherent) => ({ revision, floorCoherent, scene: initial.resources.scene.value }),
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        dispose() {},
      });
      try {
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId });
        await effects.refreshCatalog(true);
        await new Promise((resolve) => store.subscribe((state) => state.optionalUiReady && setTimeout(resolve, 0)));
        const before = historyReads;
        await effects.openWorkflow("history");
        return { before, after: historyReads };
      } finally { effects.dispose(); }
    });
    expect(reads).toEqual({ before: 0, after: 1 });
  });

  for (const scenario of ["unreadable-newest", "late-history", "transient-all", "live-unavailable"]) {
    test(`saved-map fallback handles ${scenario}`, async ({ page }) => {
      await loadEffectHarness(page);
      const result = await page.evaluate(async (scenario) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
        const initial = createGalleryState("ready");
        const store = new WorkspaceStore({ ...initial, map: { ...initial.map, available: false }, resources: { ...initial.resources, scene: { status: "idle", value: null, problem: null } } });
        let entry = { ...initial.resources.entry, mapFloorCoherent: scenario === "live-unavailable", mapSessionVerified: scenario === "live-unavailable" };
        let historyReads = 0;
        let liveOffline = scenario === "live-unavailable";
        let offline = scenario === "transient-all";
        const history = initial.resources.history.value;
        const historyReleases = [];
        const effects = new EffectController(store, {
          catalog: async () => [entry],
          history: async () => scenario === "transient-all"
            ? { ...history, floors: [{ ...history.floors[0], snapshots: history.floors[0].snapshots.slice(0, 1) }] }
            : history,
          scene: async (_url, revision, floorCoherent, mode) => {
            if (mode === "live" && liveOffline) throw new Error("Live scene temporarily offline");
            if (mode === "history") {
              historyReads++;
              if (offline) throw new Error("Snapshot endpoint temporarily offline");
              if (scenario === "unreadable-newest" && historyReads === 1) throw new Error("Missing snapshot");
              if (scenario === "late-history") await new Promise((resolve) => { historyReleases.push(resolve); });
            }
            return { revision, floorCoherent, scene: { ...initial.resources.scene.value, marker: mode } };
          },
          pose: async () => { throw new DOMException("Aborted", "AbortError"); },
          plans: async () => initial.resources.plans.value, areas: async () => initial.resources.areas.value,
          dispose() {},
        });
        try {
          effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId });
          await effects.refreshCatalog(true);
          for (let i = 0; i < 20 && !(scenario === "late-history" ? historyReleases.length > 0 : store.value.map.available); i++) await new Promise((resolve) => setTimeout(resolve, 0));
          if (scenario === "live-unavailable") {
            if (!store.value.map.available || !store.value.floor.readOnly || store.value.resources.scene.value?.marker !== "history") throw new Error("Expected a saved map while live scene was unavailable");
            liveOffline = false;
            await new Promise(resolve => setTimeout(resolve, 0));
            await effects.refreshCatalog();
            for (let i = 0; i < 20 && store.value.resources.scene.value?.marker !== "live"; i++) await new Promise(resolve => setTimeout(resolve, 0));
          }
          if (scenario === "transient-all") {
            if (store.value.map.available || historyReads !== 1) throw new Error("Expected one failed snapshot read");
            offline = false;
            await effects.refreshCatalog();
            for (let i = 0; i < 20 && !store.value.map.available; i++) await new Promise(resolve => setTimeout(resolve, 0));
          }
          if (scenario === "late-history") {
            entry = { ...initial.resources.entry };
            await effects.refreshCatalog();
            for (const release of historyReleases) release();
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          return { historyReads, available: store.value.map.available, marker: store.value.resources.scene.value?.marker, readOnly: store.value.floor.readOnly };
        } finally { effects.dispose(); }
      }, scenario);
      expect(result).toEqual(scenario === "late-history" || scenario === "live-unavailable"
        ? { historyReads: 1, available: true, marker: "live", readOnly: false }
        : { historyReads: 2, available: true, marker: "history", readOnly: true });
    });
  }

  for (const force of [false, true]) {
    for (const outcome of ["success", "error"]) {
      test(`@safety reconnect supersedes a ${force ? "forced" : "polling"} catalog ${outcome} without waiting for polling`, async ({ page }) => {
        await loadEffectHarness(page);
        const result = await page.evaluate(async ({ force, outcome }) => {
          const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
          const initial = createGalleryState("ready");
          const store = new WorkspaceStore(initial);
          const entry = { ...initial.resources.entry };
          let reads = 0;
          let finish;
          const problems = [];
          const unsubscribe = store.subscribe((state) => {
            if (state.resources.catalog.problem) problems.push(state.resources.catalog.problem);
          });
          const effects = new EffectController(store, {
            catalog: async () => {
              if (++reads !== 2) return [entry];
              return new Promise((resolve, reject) => {
                finish = () => outcome === "success"
                  ? resolve([entry]) : reject(new Error("Obsolete connection failed"));
              });
            },
            history: async () => initial.resources.history.value,
            scene: async (_url, revision) => ({ scene: initial.resources.scene.value, revision, floorCoherent: true }),
            pose: async () => initial.resources.pose.value,
            dispose() {},
          });
          const projection = {
            host: initial.host, activity: initial.activity, batteryPercent: 92,
            robotLabel: "Synthetic", robots: initial.robots, language: "en",
            userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
          };
          try {
            effects.sync(projection);
            await effects.refreshCatalog(true);
            const pending = effects.refreshCatalog(force);
            effects.sync({ ...projection, host: { ...projection.host, connected: false } });
            effects.sync(projection);
            finish();
            await pending;
            return { reads, problems, status: store.value.resources.catalog.status, coherence: store.value.coherence };
          } finally { unsubscribe(); effects.dispose(); }
        }, { force, outcome });
        expect(result).toEqual({ reads: 3, problems: [], status: "ready", coherence: "current" });
      });
    }
  }

  test("robot reconnect rejects pending catalog proof until a fresh read completes", async ({ page }) => {
    await loadEffectHarness(page);
    await page.evaluate(async () => {
      const m = await import("/plan-recovery-test.js");
      const initial = m.createGalleryState("ready");
      const entry = { ...initial.resources.entry };
      const store = new m.WorkspaceStore(initial);
      const pending = [];
      const recovery = window.__robotReconnectProof = { store, reads: 0, pending: null, releaseStale: null, releaseFresh: null, module: m };
      const effects = recovery.effects = new m.EffectController(store, {
        catalog: async (signal) => {
          recovery.reads += 1;
          if (recovery.reads === 1) return [entry];
          return new Promise((resolve) => {
            const release = () => resolve([entry]);
            pending.push({ signal, release });
            if (recovery.reads === 2) recovery.releaseStale = release;
            if (recovery.reads === 3) recovery.releaseFresh = release;
          });
        },
        history: async () => initial.resources.history.value,
        scene: async (_url, revision) => ({ scene: initial.resources.scene.value, revision, floorCoherent: true }),
        pose: async () => initial.resources.pose.value,
        plans: async () => initial.resources.plans.value,
        dispose() {},
      });
      const projection = {
        host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en",
        userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
      };
      recovery.projection = projection;
      effects.sync(projection);
      await effects.refreshCatalog(true);
      recovery.pending = effects.refreshCatalog(true);
      effects.sync({ ...projection, host: { ...projection.host, robotConnected: false } });
      recovery.disconnected = {
        generation: store.value.generation,
        coherence: store.value.coherence,
        canEdit: m.canEditCoordinates(store.value),
        canRead: m.canReadFloorResources(store.value),
        staleAborted: pending[0].signal.aborted,
      };
      effects.sync(projection);
      recovery.reconnectedBeforeProof = {
        generation: store.value.generation,
        coherence: store.value.coherence,
        canEdit: m.canEditCoordinates(store.value),
        canRead: m.canReadFloorResources(store.value),
      };
      recovery.releaseStale();
    });
    await expect.poll(() => page.evaluate(() => window.__robotReconnectProof.reads)).toBe(3);
    const beforeFreshProof = await page.evaluate(() => {
      const r = window.__robotReconnectProof;
      return {
        state: r.reconnectedBeforeProof,
        reads: r.reads,
        staleAborted: r.disconnected.staleAborted,
        freshPending: typeof r.releaseFresh === "function",
        coherence: r.store.value.coherence,
        canEdit: r.module.canEditCoordinates(r.store.value),
      };
    });
    expect(beforeFreshProof).toMatchObject({
      state: { coherence: "degraded", canEdit: false, canRead: false },
      reads: 3, staleAborted: true, freshPending: true,
      coherence: "degraded", canEdit: false,
    });
    await page.evaluate(() => window.__robotReconnectProof.releaseFresh());
    await expect.poll(() => page.evaluate(() => {
      const r = window.__robotReconnectProof;
      return { coherence: r.store.value.coherence, canEdit: r.store.value.coherence === "current" };
    })).toEqual({ coherence: "current", canEdit: true });
    await page.evaluate(async () => {
      const r = window.__robotReconnectProof;
      await r.pending;
      r.effects.dispose();
    });
  });

  test("combined HA and robot reconnect clears the offline notice while re-proving", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const m = await import("/plan-recovery-test.js");
      const initial = m.createGalleryState("ready");
      const entry = { ...initial.resources.entry };
      const store = new m.WorkspaceStore(initial);
      let reads = 0;
      const effects = new m.EffectController(store, {
        catalog: async () => { reads += 1; return [entry]; },
        history: async () => initial.resources.history.value,
        scene: async (_url, revision) => ({ scene: initial.resources.scene.value, revision, floorCoherent: true }),
        pose: async () => initial.resources.pose.value,
        plans: async () => initial.resources.plans.value,
        dispose() {},
      });
      const projection = {
        host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en",
        userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
      };
      effects.sync(projection);
      await effects.refreshCatalog(true);
      effects.sync({ ...projection, host: { ...projection.host, connected: false, robotConnected: false } });
      effects.sync(projection);
      const pending = { notice: store.value.notice?.key ?? null, reads };
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      const recovered = { notice: store.value.notice?.key ?? null, reads, coherence: store.value.coherence };
      effects.dispose();
      return { pending, recovered };
    });
    expect(result.pending.notice).toBeNull();
    expect(result.recovered).toMatchObject({ notice: null, coherence: "current" });
    expect(result.recovered.reads).toBeGreaterThanOrEqual(2);
  });

  test("catalog pixel revision reloads a saved-map-form scene, which has no manifest to update", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const m = await import("/plan-recovery-test.js");
      const initial = m.createGalleryState("ready");
      const state = { entry: { ...initial.resources.entry }, sceneCalls: 0 };
      const store = new m.WorkspaceStore(initial);
      const effects = new m.EffectController(store, {
        catalog: async () => [state.entry],
        history: async () => initial.resources.history.value,
        scene: async (_url, revision) => {
          state.sceneCalls += 1;
          return { scene: initial.resources.scene.value, revision, floorCoherent: true };
        },
        pose: async () => initial.resources.pose.value,
        plans: async () => initial.resources.plans.value,
        dispose() {},
      });
      const projection = {
        host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en",
        userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
      };
      effects.sync(projection);
      await effects.refreshCatalog(true);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      const generation = store.value.generation;
      state.entry = { ...state.entry, mapRevision: state.entry.mapRevision + 1 };
      await effects.refreshCatalog();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      const result = {
        generationBefore: generation,
        generationAfter: store.value.generation,
        revision: store.value.resources.entry.mapRevision,
        sceneCalls: state.sceneCalls,
      };
      effects.dispose();
      return result;
    });
    expect(result.generationAfter).toBe(result.generationBefore);
    expect(result.sceneCalls).toBe(2);
  });

  test("retries history reads and retains the selected saved floor label", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      let reads = 0;
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry],
        history: async () => { if (++reads === 1) throw new Error("Offline"); return initial.resources.history.value; },
        // This test isolates catalog recovery from optional scene/pose reads.
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        dispose() {},
      });
      try {
        effects.sync({
          host: initial.host, activity: initial.activity, batteryPercent: 92,
          robotLabel: "Synthetic", robots: initial.robots, language: "en",
          userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
        });
        await effects.refreshCatalog(true);
        // History is admitted when the user opens its workflow.
        await effects.openWorkflow("history");
        const failed = store.value.resources.history.status;
        await effects.openWorkflow("history");
        const retried = { status: store.value.resources.history.status, reads };
        await effects.selectFloor("saved-1");
        await effects.openWorkflow("history");
        return { failed, retried, floor: store.value.selection.floorId, label: store.value.floor.displayName, reads };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ failed: "error", retried: { status: "ready", reads: 2 }, floor: "saved-1", label: "Shed", reads: 3 });
  });
  test("protects plan drafts across nested selectors, back navigation and floor changes", async ({ page }) => {
    const gallery = await loadGallery(page);
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, workflow: "plan", planView: "edit", planDraft: { ...state.planDraft, name: "Keep these edits", dirty: true } });
    }, GALLERY_TAG);
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    // Edit's Cancel takes the place of Back.
    const cancel = gallery.getByRole("complementary", { name: "Cleaning panel" }).locator('[data-dialog-launcher="discardDraft"]:not([role="tab"])');
    await cancel.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue("Keep these edits");
    await gallery.getByRole("combobox", { name: "Choose floor" }).selectOption("saved-1");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(gallery.getByRole("combobox", { name: "Choose floor" })).toHaveValue("current");
    await cancel.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await gallery.getByRole("button", { name: "Create a plan", exact: true }).click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", selection: { planId: null }, planDraft: { dirty: false, name: "", rooms: [] } });
  });

  test("preserves dirty drafts on browser-layer dismissal and freezes forms during a save", async ({ page }) => {
    const gallery = await loadGallery(page);
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const { reduceWorkspace } = window.__galleryModule;
      element.replaceWorkspaceState(reduceWorkspace({ ...state, workflow: "plan", planView: "edit", planDraft: { ...state.planDraft, dirty: true } }, { type: "dismiss-top-layer" }));
    }, GALLERY_TAG);
    await expect(gallery.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
    await gallery.getByRole("button", { name: "Keep editing" }).click();
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, command: "pending", pendingAction: "save-plan", expandedRoom: state.planDraft.rooms[0].roomId });
    }, GALLERY_TAG);
    // Every control stays readable and focusable, says why
    // once, and doesn't change.
    const held = "Waiting for Home Assistant to save the plan.";
    const name = gallery.getByRole("textbox", { name: "Plan name" });
    await expect(name).toHaveAttribute("aria-disabled", "true");
    await expect(name).toHaveAttribute("readonly", "");
    await expect(name).toHaveAccessibleDescription(held);
    const mode = gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen", exact: true });
    await expect(mode).toHaveAttribute("aria-disabled", "true");
    await expect(mode).toHaveAccessibleDescription(held);
  });
  test("preserves plan edits after a failed or blocked save and allows retry", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      let reject = true;
      let writes = 0;
      let reloads = 0;
      const effects = new EffectController(store, {
        service: async () => { writes += 1; if (reject) throw new Error("Unavailable"); },
        dispose() {},
      });
      effects.sync({
        host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en",
        userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
      });
      const draft = { ...initial.planDraft, name: "Unsaved changes", dirty: true };
      store.replace({ ...store.value, planDraft: draft });
      effects.loadPlans = async () => {
        reloads += 1;
        store.replace({ ...store.value, planDraft: initial.planDraft });
      };
      try {
        await effects.savePlan();
        const failure = { draft: store.value.planDraft, command: store.value.command, reloads };
        store.replace({ ...store.value, command: "pending" });
        await effects.savePlan();
        const blocked = { draft: store.value.planDraft, writes, reloads };
        store.replace({ ...store.value, command: "failed" });
        reject = false;
        await effects.savePlan();
        const retry = { command: store.value.command, writes, reloads };
        return { draft, failure, blocked, retry };
      } finally { effects.dispose(); }
    });
    // A failed Home Assistant write returns to idle.
    expect(result.failure).toEqual({ draft: result.draft, command: "idle", reloads: 0 });
    expect(result.blocked).toEqual({ draft: result.draft, writes: 1, reloads: 0 });
    expect(result.retry).toEqual({ command: "idle", writes: 2, reloads: 1 });
  });

  test("saving keeps the default plan unless it is the plan being saved", async ({ page }) => {
    await loadEffectHarness(page);
    const select = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      const sent = [];
      const effects = new EffectController(store, {
        service: async (_domain, _service, data) => {
          sent.push(data.select);
          return { response: { plan: { id: data.plan_id ?? "new-plan" } } };
        },
        dispose() {},
      });
      effects.sync({
        host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en",
        userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic",
      });
      effects.loadPlans = async () => {};
      try {
        for (const id of [null, "weekend", "daily"]) {
          store.replace({ ...store.value, planDraft: { ...initial.planDraft, id, name: "Saved plan", dirty: true } });
          await effects.savePlan();
        }
        return sent;
      } finally { effects.dispose(); }
    });
    expect(select).toEqual([false, false, true]);
  });

  test("history exposes keyboard navigation buttons and meaningful timeline values", async ({ page, browserName }) => {
    const gallery = await loadGallery(page, { scenario: "history-floors" });
    const floors = gallery.getByRole("group", { name: "Mapped floors" });
    const current = floors.getByRole("button", { name: "Current floor Live" });
    const saved = floors.getByRole("button", { name: "Saved floor 1 Saved map" });
    await current.focus();
    // Safari's default keyboard preference uses Option-Tab for native buttons.
    await current.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(saved).toBeFocused();
    await expect(saved).toHaveAttribute("aria-current", "true");
    const timeline = gallery.getByRole("slider", { name: "Map timeline" });
    await expect(timeline).toHaveAttribute("aria-valuetext", /2026/);
    // No way-back row: leaving History returns the map live.
    await expect(gallery.getByRole("button", { name: /Return to current floor/ })).toHaveCount(0);
    await saved.press("Enter");
    expect((await snapshot(page)).selection.floorId).toBe("saved-1");
  });
});
