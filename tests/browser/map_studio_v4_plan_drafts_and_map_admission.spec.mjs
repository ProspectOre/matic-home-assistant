import { expect, test } from "@playwright/test";
import { GALLERY_TAG, loadEffectHarness, loadGallery } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {
  test("browser Back cancels draft confirmation without leaving the editor", async ({ page }) => {
    await loadEffectHarness(page);
    await page.evaluate(async () => {
      const { WorkspaceStore, LayerHistoryController, createGalleryState } = await import("/plan-recovery-test.js");
      const store = new WorkspaceStore(createGalleryState("ready"));
      const layers = new LayerHistoryController(store);
      layers.start();
      store.dispatch({ type: "open-workflow", workflow: "plan" });
      store.dispatch({ type: "patch-plan-draft", patch: { name: "Keep on Back" } });
      window.__draftNavigation = { store, layers };
      history.back();
    });
    await expect.poll(() => page.evaluate(() => window.__draftNavigation.store.value.dialog)).toBe("discardDraft");
    await page.evaluate(() => history.back());
    await expect.poll(() => page.evaluate(() => window.__draftNavigation.store.value.dialog)).toBe(null);
    expect(await page.evaluate(() => {
      const { store, layers } = window.__draftNavigation;
      layers.dispose();
      return { workflow: store.value.workflow, name: store.value.planDraft.name, dirty: store.value.planDraft.dirty };
    })).toEqual({ workflow: "plan", name: "Keep on Back", dirty: true });
  });
  test("keeps desktop plan actions visible while long forms scroll", async ({ page }) => {
    const gallery = await loadGallery(page);
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      // A room open with its settings makes the form long.
      element.replaceWorkspaceState({
        ...state, workflow: "plan", planView: "edit", expandedRoom: state.planDraft.rooms[0].roomId,
        planDraft: { ...state.planDraft, dirty: true },
      });
    }, GALLERY_TAG);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    await gallery.locator('[data-plan-edit-group="rules"] > summary').click();
    await gallery.locator('[data-plan-edit-group="when-finished"] > summary').click();
    const save = gallery.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeInViewport({ ratio: 1 });
    const body = gallery.locator(".workflow-body");
    // replaceWorkspaceState schedules the Lit render; wait for its expanded
    // room form to contribute overflow before asserting the body can scroll.
    await expect.poll(() => body.evaluate((element) => element.scrollHeight > element.clientHeight), {
      message: "the expanded plan form makes the workflow body scrollable",
    }).toBe(true);
    await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(gallery.getByRole("switch", { name: "Return to the dock when finished" })).toBeInViewport();
  });

  test("a limited map while idle says so and offers one Try again that rechecks", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "map-limited" });
    await expect(gallery.locator(".now-title")).toHaveText("Map limited");
    await expect(gallery.locator(".now-detail")).toHaveText("Cleaning can't start");
    await expect(gallery.locator("#home-reason")).toContainText("Home Assistant can show this map but can't confirm it well enough to start cleaning.");
    // The Clean bar and the shortcut stay, held.
    await expect(gallery.locator('.clean-bar .ms-btn[aria-disabled="true"], .quick-actions .ms-row[aria-disabled="true"]')).toHaveCount(3);
    const retry = gallery.locator(".home-actions").getByRole("button", { name: "Try again", exact: true });
    await expect(retry).not.toHaveAttribute("aria-disabled", "true");
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.__actions = [];
      element.addEventListener("matic-workspace-action", (event) => element.__actions.push(event.detail));
    }, GALLERY_TAG);
    await retry.click();
    expect(await page.evaluate((tag) => document.querySelector(tag).__actions, GALLERY_TAG))
      .toEqual([{ id: "recheck-status" }]);

    // A catalog read the user did not ask for (sync, spatial recovery) changes nothing.
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        resources: { ...state.resources, catalog: { ...state.resources.catalog, status: "loading" } },
      });
    });
    await expect(gallery.locator(".now-detail")).toHaveText("Cleaning can't start");
    await expect(retry).not.toHaveAttribute("aria-disabled", "true");

    // While the user's recheck runs the button stays, disabled, and the strip says so.
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), rechecking: true });
    });
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await expect(gallery.locator(".now-detail")).toHaveText("Checking again");
    await retry.dispatchEvent("click");
    expect(await page.evaluate((tag) => document.querySelector(tag).__actions.length, GALLERY_TAG)).toBe(1);
  });

  test("distinguishes setup, robot problems and unavailable maps from localization", async ({ page }) => {
    // These rows have no footer button; the strip says the state.
    const gallery = await loadGallery(page, { scenario: "empty" });
    await expect(gallery.locator(".now-title")).toHaveText("No robot");
    await expect(gallery.locator(".action-bar")).not.toContainText("Check the integration");
    await page.evaluate((tag) => document.querySelector(tag).setScenario("problem"), GALLERY_TAG);
    await expect(gallery.locator(".now-title")).toHaveText("Needs attention");
    // No footer button, so no footer at all.
    await expect(gallery.locator(".action-bar button")).toHaveCount(0);
    await page.evaluate((tag) => document.querySelector(tag).setScenario("unsupported"), GALLERY_TAG);
    await expect(gallery.locator(".action-bar button")).toHaveCount(0);
    await expect(gallery.locator(".now-title")).toHaveText("Map unavailable");
    await expect(gallery.locator(".now-detail")).toContainText("Home Assistant can't show the map right now, so cleaning can't start.");

    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, coherence: "unavailable", map: { ...state.map, available: false } });
    });
    await expect(gallery.locator(".now-title")).toHaveText("Map unavailable");
    await expect(gallery.locator(".now-detail")).toContainText("Home Assistant can't show the map right now, so cleaning can't start.");
    await expect(gallery.locator(".now-title")).not.toHaveText("Locating");

    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, activity: "cleaning", coherence: "unavailable" });
    });
    await expect(gallery.locator(".now-title")).toHaveText("Cleaning");
    await expect(gallery.locator(".now-detail")).toHaveText("Live map unavailable");
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true }).first()).toBeEnabled();
  });
  for (const retained of [false, true]) {
    test(`keeps a ${retained ? "retained" : "saved"} map visible during live revalidation`, async ({ page }) => {
      await loadEffectHarness(page);
      const result = await page.evaluate(async (retained) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
        const initial = createGalleryState("ready");
        const store = new WorkspaceStore({ ...initial, workflow: "rooms", selection: {
          ...initial.selection,
          areaId: "entryway",
          roomIds: ["room-a"],
          roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" }],
        } });
        if (!retained) store.replace({ ...store.value, resources: { ...initial.resources, scene: { status: "idle", value: null, problem: null } } });
        let entry = { ...initial.resources.entry, mapFloorCoherent: false, mapSessionVerified: false, mapSessionKey: null };
        let commands = 0;
        const effects = new EffectController(store, {
          catalog: async () => [entry],
          history: async () => initial.resources.history.value,
          scene: async (_url, revision, floorCoherent, mode) => ({ revision, floorCoherent, scene: { ...initial.resources.scene.value, marker: mode } }),
          pose: async () => { throw new DOMException("Aborted", "AbortError"); },
          plans: async () => initial.resources.plans.value,
          areas: async () => initial.resources.areas.value,
          previewRoomSequence: async (_entityId, rooms) => ({
            entryId: initial.selection.entryId,
            floorToken: "f".repeat(64),
            previewToken: "b".repeat(64),
            rooms: rooms.map((room) => ({
              roomId: room.room,
              name: room.room === "room-a" ? "Kitchen" : room.room,
              cleaningMode: room.cleaning_mode,
              coverageSetting: room.coverage_setting,
              cadenceReasons: [],
            })),
            blocker: null,
          }),
          service: async () => { commands++; },
          dispose() {},
        });
        try {
          effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
          await effects.refreshCatalog(true);
          for (let i = 0; i < 20 && !store.value.map.available; i++) await new Promise((resolve) => setTimeout(resolve, 0));
          await effects.refreshCatalog();
          for (const action of ["clean-rooms", "run-plan", "run-area"]) await effects.executeAction(action);
          window.__pausedMapState = store.value;
          const paused = { available: store.value.map.available, exactPose: store.value.map.exactPose, scene: !!store.value.resources.scene.value, notice: store.value.notice?.key ?? null, commands };
          entry = { ...initial.resources.entry };
          await effects.refreshCatalog();
          for (let i = 0; i < 20 && store.value.resources.scene.value?.marker !== "live"; i++) await new Promise((resolve) => setTimeout(resolve, 0));
          for (let i = 0; i < 100 && store.value.manualRoomPreview.status !== "ready"; i++) await new Promise((resolve) => setTimeout(resolve, 0));
          await effects.executeAction("clean-rooms");
          return { paused, commands, recovered: { available: store.value.map.available, readOnly: store.value.floor.readOnly, marker: store.value.resources.scene.value?.marker } };
        } finally { effects.dispose(); }
      }, retained);
      expect(result.paused).toMatchObject({ available: true, exactPose: false, scene: true, commands: 0 });
      expect(result.paused.notice).toBe(retained ? null : "v4_notice_saved_map");
      expect(result.commands).toBe(1);
      expect(result.recovered).toEqual({ available: true, readOnly: false, marker: "live" });
      await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
      await page.evaluate(async (tag) => {
        await customElements.whenDefined(tag);
        const gallery = document.createElement(tag);
        gallery.controls = false;
        gallery.scenario = "ready";
        document.body.append(gallery);
        await gallery.updateComplete;
        gallery.replaceWorkspaceState(window.__pausedMapState);
      }, GALLERY_TAG);
      await expect(page.locator(GALLERY_TAG).locator(".scene-window")).toBeVisible();
      // The Now bar carries locating; the saved-map branch also has its dated notice.
      const visibleGallery = page.locator(GALLERY_TAG);
      await expect(visibleGallery.locator(".map-message")).toHaveCount(0);
      await expect(visibleGallery.locator(".now-title")).toHaveText("Locating");
      if (!retained) {
        await expect(visibleGallery.locator("[data-notice-slot]")).toContainText("Showing the saved map from");
        // The shell's polite live region has no role or name, so the class is the only handle.
        await expect(visibleGallery.locator(".root > .ms-sr-only[aria-live=polite]")).toContainText("Showing the saved map from");
      } else {
        // The shell's polite live region has no role or name, so the class is the only handle.
        await expect(visibleGallery.locator(".root > .ms-sr-only[aria-live=polite]")).toContainText("Locating");
      }
      await expect(visibleGallery.locator("matic-map-canvas-v4 .scene-window")).toHaveAttribute("aria-label", /Saved read-only map/);

    });
  }

  test("retains the map when scene-update revalidation cannot refresh the catalog", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, selection: { ...initial.selection,
        roomSettings: [{ roomId: "room-1", cleaningMode: "vacuum", coverageSetting: "standard" }] } });
      const entry = initial.resources.entry;
      // A newer catalog revision updates the manifest scene; that read reports the floor incoherent.
      const liveScene = { ...initial.resources.scene.value, manifest: new ArrayBuffer(1) };
      let rejectCatalog = false, catalogRevision = entry.mapRevision, releaseUpdate, commands = 0;
      const effects = new EffectController(store, {
        catalog: async () => {
          if (rejectCatalog) throw new Error("Catalog offline");
          return [{ ...entry, mapRevision: catalogRevision, sceneRevision: catalogRevision }];
        },
        history: async () => initial.resources.history.value,
        scene: async (_url, _revision, _floorCoherent, _source, _signal, options = {}) => !options.latest
          ? { revision: entry.mapRevision, floorCoherent: true, scene: liveScene }
          : new Promise(resolve => { releaseUpdate = () => resolve({ revision: entry.mapRevision + 1, floorCoherent: false, scene: null, notModified: false }); }),
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        areas: async () => initial.resources.areas.value,
        service: async () => { commands++; },
        dispose() {},
      });
      try {
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        await effects.refreshCatalog(true);
        catalogRevision += 1;
        await effects.refreshCatalog();
        for (let i = 0; i < 20 && !releaseUpdate; i++) await new Promise(resolve => setTimeout(resolve, 0));
        if (!releaseUpdate) throw new Error("Scene update did not start");
        rejectCatalog = true;
        releaseUpdate();
        for (let i = 0; i < 20 && store.value.resources.catalog.status !== "error"; i++) await new Promise(resolve => setTimeout(resolve, 0));
        await effects.executeAction("clean-rooms");
        window.__updateRecheckState = store.value;
        return { retained: store.value.resources.scene.value === liveScene,
          available: store.value.map.available, readOnly: store.value.floor.readOnly,
          exactPose: store.value.map.exactPose, catalog: store.value.resources.catalog.status, commands,
          notice: store.value.notice };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ retained: true, available: true, readOnly: true, exactPose: false, catalog: "error", commands: 0, notice: null });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async tag => {
      await customElements.whenDefined(tag);
      const gallery = document.createElement(tag);
      gallery.controls = false; gallery.scenario = "ready";
      document.body.append(gallery); await gallery.updateComplete;
      gallery.replaceWorkspaceState(window.__updateRecheckState);
    }, GALLERY_TAG);
    await expect(page.locator(GALLERY_TAG).locator(".scene-window")).toBeVisible();
    // The catalog failure leaves coherence degraded, so the workspace, not a
    // notice, says the map is limited; the row has no footer button.
    await expect(page.locator(GALLERY_TAG).locator("#home-reason")).toHaveText("Cleaning becomes available automatically when the live map is ready.");
    await expect(page.locator(GALLERY_TAG).locator(".now-title")).toHaveText("Map limited");
    await expect(page.locator(GALLERY_TAG).getByRole("button", { name: "Finding the map" })).toHaveCount(0);
  });

  test("returning to live keeps the saved map if the catalog is unavailable", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("history");
      const store = new WorkspaceStore(initial);
      const effects = new EffectController(store, {
        catalog: async () => { throw new Error("Catalog offline"); }, dispose() {},
      });
      try {
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        await effects.selectFloor("current");
        return { retained: store.value.resources.scene.value === initial.resources.scene.value,
          labelRetained: store.value.floor.displayName === initial.floor.displayName,
          available: store.value.map.available, readOnly: store.value.floor.readOnly,
          exactPose: store.value.map.exactPose, catalog: store.value.resources.catalog.status,
          floor: store.value.selection.floorId, mode: store.value.dataMode };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ retained: true, labelRetained: true, available: true,
      readOnly: true, exactPose: false, catalog: "error", floor: "current", mode: "live" });
  });
});
