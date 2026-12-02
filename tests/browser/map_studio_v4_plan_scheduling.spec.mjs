import { expect, test } from "@playwright/test";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadEffectHarness, loadGallery, runList, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("confirms a named room schedule reset and sends its exact saved identities", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      const cadence = {
        scope: "shared",
        mopEveryN: 3,
        coverageEveryN: 2,
        periodicCoverageSetting: "quick",
        doMopNext: false,
        doCoverageNext: false,
      };
      const plan = plans.plans[0];
      const rooms = plan.rooms.map((room) => room.roomId === "room-a"
        ? { ...room, cadence, cadenceProgress: { mopProgress: 1, coverageProgress: 1, mopDue: false, coverageDue: false, nextMopIn: 2, nextCoverageIn: 1, reasons: [] } }
        : room);
      element.replaceWorkspaceState({
        ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...plans, plans: [{ ...plan, rooms }] } } },
      });
    }, GALLERY_TAG);
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    const inspector = gallery.locator(".inspector");
    const roomsGroup = inspector.locator('[data-plan-edit-group="rooms"]');
    await roomsGroup.locator(" > summary").click();
    await expect(roomsGroup).toHaveAttribute("open", "");
    // A room's schedule is inside its settings.
    await inspector.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    // Reset lives in the room's "More for {room}" menu.
    const more = inspector.getByRole("group", { name: "Room schedule for Kitchen" }).getByRole("button", { name: "More for Kitchen" });
    await more.click();
    await expect(inspector.getByRole("menuitem", { name: "Reset vacuum rotation progress for Kitchen" })).toBeVisible();
    const reset = inspector.getByRole("menuitem", { name: "Reset mopping progress for Kitchen" });
    await reset.click();
    const dialog = gallery.getByRole("dialog", { name: "Reset mopping progress?" });
    await expect(dialog).toContainText("The count for Kitchen starts again in every plan that shares its schedule");
    await expect(dialog).toContainText("Other work and cleaning history don't change.");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await more.click();
    await reset.click();
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.__resetAction = null;
      element.addEventListener("matic-workspace-action", (event) => {
        element.__resetAction = event.detail;
      }, { once: true });
    }, GALLERY_TAG);
    await dialog.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const action = await page.evaluate((tag) => document.querySelector(tag).__resetAction, GALLERY_TAG);
    expect(action).toEqual({ id: "reset-room-cadence", planId: "daily", roomId: "room-a", mode: "mop" });
  });

  test("explains unverified schedule progress and keeps each reset available", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      const plan = plans.plans[0];
      const rooms = plan.rooms.map((room) => room.roomId === "room-a"
        ? {
          ...room,
          cadence: {
            scope: "plan",
            mopEveryN: 3,
            coverageEveryN: 4,
            periodicCoverageSetting: "heavy_duty",
            doMopNext: false,
            doCoverageNext: false,
          },
          cadenceProgress: undefined,
          cadenceReasons: ["mop_progress_unverified", "coverage_progress_unverified"],
        }
        : room);
      element.replaceWorkspaceState({
        ...state,
        resources: {
          ...state.resources,
          plans: { ...state.resources.plans, value: { ...plans, plans: [{ ...plan, rooms }] } },
        },
      });
    }, GALLERY_TAG);
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    const inspector = gallery.locator(".inspector");
    await inspector.locator('[data-plan-edit-group="rooms"] > summary').click();
    await inspector.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    await expect(inspector.getByRole("group", { name: "Room schedule for Kitchen" })).toBeVisible();
    await expect(inspector).toContainText("Can't run this schedule until you reset its mopping progress, which Home Assistant can't confirm.");
    await expect(inspector).toContainText("Can't run this schedule until you reset its vacuum rotation progress, which Home Assistant can't confirm.");
    await expect(inspector.getByRole("button", { name: "Reset mopping progress for Kitchen" })).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Reset vacuum rotation progress for Kitchen" })).toBeVisible();
  });

  test("previews next-run order, effective settings, cadence reasons, and part breaks", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      const current = plans.plans[0];
      const living = { roomId: "room-b", name: "Living room", cleaningMode: "vacuum_and_mop", coverageSetting: "heavy_duty", cadenceReasons: ["mop_due"] };
      const kitchen = { roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "quick", cadenceReasons: ["coverage_due"] };
      const rug = { areaId: "rug", name: "Rug", cleaningMode: "vacuum", coverageSetting: "quick", cadenceReasons: [] };
      // Only a custom area starts or ends a part.
      const nextRunPreview = { previewToken: "a".repeat(64), steps: [living, rug, kitchen], missionBoundaries: [1, 2], blocker: null };
      element.replaceWorkspaceState({
        ...state,
        resources: {
          ...state.resources,
          plans: { ...state.resources.plans, value: { ...plans, plans: [{ ...current, nextRunPreview }] } },
        },
      });
    }, GALLERY_TAG);
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    // Run: server order, one setting string per row, due lines
    // above, `v4_room_parts` and a named divider at each boundary.
    const rows = runList(gallery).getByRole("listitem");
    await expect(rows).toHaveText([
      "Living room Vacuum + mop · Heavy duty",
      "Part 2 starts here; the robot may stop at the dock first Rug Vacuum · Quick",
      "Part 3 starts here; the robot may stop at the dock first Kitchen Vacuum · Quick",
    ]);
    await expect(gallery.getByText("Mop due in Living room", { exact: true })).toBeVisible();
    await expect(gallery.getByText("Quick vacuum due in Kitchen", { exact: true })).toBeVisible();
    await expect(gallery.getByText("The robot cleans in 3 parts and may stop at the dock between parts.", { exact: true })).toBeVisible();
    // `v4_action_run_plan_named`: Run plan is named with the plan.
    await expect(gallery.getByRole("button", { name: "Run plan Daily clean", exact: true })).toBeEnabled();
  });

  test("keeps manual room choice within the service limit and explains the disabled choices", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const template = catalog.rooms[0];
      const rooms = Array.from({ length: 101 }, (_, index) => ({
        ...template,
        roomId: `room-limit-${index + 1}`,
        name: `Room ${index + 1}`,
      }));
      const selected = rooms.slice(0, 99);
      element.replaceWorkspaceState({
        ...state,
        workflow: "rooms",
        resources: {
          ...state.resources,
          plans: { ...state.resources.plans, value: { ...catalog, rooms } },
        },
        selection: {
          ...state.selection,
          roomIds: selected.map((room) => room.roomId),
          roomSettings: selected.map((room) => ({ roomId: room.roomId, cleaningMode: "vacuum", coverageSetting: "standard" })),
        },
      });
    }, GALLERY_TAG);
    const rooms = gallery.getByRole("list", { name: "Rooms to clean", exact: true });
    const choices = rooms.locator('input[type="checkbox"]');
    await expect(choices).toHaveCount(101);
    await choices.nth(99).check();
    await expect(choices.nth(99)).toBeChecked();
    // The limit line sits in the header with no live
    // role, and the spare row is held by it, not natively disabled.
    await expect(choices.nth(100)).toHaveAttribute("aria-disabled", "true");
    await expect(choices.nth(100)).toHaveAccessibleDescription("Up to 100 rooms fit in one clean, so remove one to add another.");
    await expect(gallery.getByRole("status").filter({ hasText: "Up to 100 rooms fit" })).toHaveCount(0);
    await expect(gallery.locator("#rooms-limit")).toHaveText("Up to 100 rooms fit in one clean, so remove one to add another.");
    await expect(rooms.locator('input[type="checkbox"]:checked')).toHaveCount(100);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const catalogRooms = state.resources.plans.value.rooms;
      const selected = catalogRooms.slice(0, 99).map((room) => ({
        roomId: room.roomId, cleaningMode: "vacuum", coverageSetting: "standard",
      }));
      element.replaceWorkspaceState({
        ...state,
        workflow: "plan",
        planView: "edit",
        planDraft: { ...state.planDraft, id: null, name: "Capacity check", rooms: selected, dirty: false },
      });
    }, GALLERY_TAG);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    const planRooms = gallery.getByRole("list", { name: "Rooms", exact: true });
    const planChoices = planRooms.getByRole("checkbox");
    await expect(planChoices).toHaveCount(101);
    await planChoices.nth(99).check();
    await expect(planChoices.nth(99)).toBeChecked();
    // The room past the limit stays focusable, says why, and
    // doesn't change.
    const limit = "Can't add more rooms until you remove one; a plan holds up to 100.";
    await expect(gallery.getByText(limit, { exact: true })).toBeVisible();
    await expect(planChoices.nth(100)).toHaveAttribute("aria-disabled", "true");
    await expect(planChoices.nth(100)).toHaveAccessibleDescription(limit);
    await planChoices.nth(100).dispatchEvent("click");
    await expect(planChoices.nth(100)).not.toBeChecked();
    await expect.poll(async () => (await snapshot(page)).planDraft.rooms.length).toBe(100);
  });

  test("blocks an oversized legacy plan with a clear recovery action", async ({ page }) => {
    const roomCatalog = Array.from({ length: 102 }, (_, index) => ({
      room_id: `legacy-room-${index + 1}`,
      name: `Legacy room ${index + 1}`,
      boundary: [[0, 0], [6, 0], [6, 5], [0, 5]],
    }));
    const planRooms = roomCatalog.map((room) => ({
      room_id: room.room_id,
      cleaning_mode: "vacuum",
      coverage_setting: "standard",
    }));
    const fixture = await installPanelFixture(page, {
      moduleSource: "packaged",
      initialPlanCatalog: {
        rooms: roomCatalog,
        selected_plan: "legacy-plan",
        plans: [{
          id: "legacy-plan",
          name: "Legacy plan",
          enabled: true,
          run_behavior: "ordered",
          rooms: planRooms,
          room_order: planRooms.map((room) => room.room_id),
          return_to_base: true,
          finish_current_room: false,
          finish_current_room_threshold: 50,
        }],
      },
    });
    await page.evaluate(() => {
      document.body.append(window.__panelFixture.createPanel());
    });
    const gallery = page.locator(fixture.panelTag);
    await openPlanPicker(gallery);
    await expect.poll(() => page.evaluate(() => {
      const panel = document.querySelector(window.__panelFixture.panelTag);
      const plans = panel?.getWorkspaceSnapshot().resources.plans;
      return { status: plans?.status, count: plans?.value?.plans[0]?.rooms.length };
    })).toEqual({ status: "ready", count: 102 });
    await gallery.getByRole("button", { name: /^Legacy plan/ }).click();

    await expect(gallery.getByRole("button", { name: "Run plan Legacy plan", exact: true })).toBeDisabled();
    // A saved plan opens in Run; its rooms change in Edit.
    await page.evaluate((tag) => {
      document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-plan-view", view: "edit" }, bubbles: true, composed: true,
      }));
    }, fixture.panelTag);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    const rooms = gallery.getByRole("list", { name: "Rooms", exact: true });
    const draftRoomCount = () => page.evaluate(
      (tag) => document.querySelector(tag).getWorkspaceSnapshot().planDraft.rooms.length,
      fixture.panelTag,
    );
    await rooms.getByRole("checkbox").first().uncheck();
    expect(await draftRoomCount()).toBe(101);
    await expect(gallery.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    const initialPlanReads = await page.evaluate(() => window.__panelFixture.planReads);
    await gallery.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
    await expect.poll(() => page.evaluate((tag) => {
      const state = document.querySelector(tag).getWorkspaceSnapshot();
      return {
        draftDirty: state.planDraft.dirty,
        draftCount: state.planDraft.rooms.length,
        savedCount: state.resources.plans.value?.plans[0]?.rooms.length,
        planView: state.planView,
      };
    }, fixture.panelTag)).toEqual({ draftDirty: false, draftCount: 101, savedCount: 101, planView: "run" });
    await expect.poll(() => page.evaluate(() => window.__panelFixture.planReads)).toBeGreaterThan(initialPlanReads);

    const firstSavedCall = await page.evaluate(() => window.__panelFixture.serviceCalls[0]);
    expect(firstSavedCall.data.rooms.map((room) => room.room)).toEqual(
      Array.from({ length: 101 }, (_, index) => `legacy-room-${index + 2}`),
    );

    // A save returns to Run; the next edit opens Edit again.
    await page.evaluate((tag) => {
      document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-plan-view", view: "edit" }, bubbles: true, composed: true,
      }));
    }, fixture.panelTag);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();

    await gallery.getByRole("checkbox", { name: /Legacy room 2$/ }).uncheck();
    expect(await draftRoomCount()).toBe(100);
    await expect(gallery.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await gallery.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(2);
    await expect.poll(() => page.evaluate((tag) => {
      const state = document.querySelector(tag).getWorkspaceSnapshot();
      return {
        draftDirty: state.planDraft.dirty,
        draftCount: state.planDraft.rooms.length,
        savedCount: state.resources.plans.value?.plans[0]?.rooms.length,
      };
    }, fixture.panelTag)).toEqual({ draftDirty: false, draftCount: 100, savedCount: 100 });

    const savedCall = await page.evaluate(() => window.__panelFixture.serviceCalls[1]);
    expect(savedCall).toMatchObject({ domain: "matic_robot", service: "save_plan", target: { entity_id: "vacuum.synthetic" } });
    expect(savedCall.data.rooms.map((room) => room.room)).toEqual(
      Array.from({ length: 100 }, (_, index) => `legacy-room-${index + 3}`),
    );

    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await gallery.getByRole("button", { name: /^Legacy plan/ }).click();
    await gallery.getByRole("button", { name: "Edit Legacy plan", exact: true }).click();
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    await expect(gallery.getByRole("list", { name: "Rooms", exact: true })
      .getByRole("checkbox", { checked: true })).toHaveCount(100);
    await expect.poll(() => page.evaluate((tag) => {
      const state = document.querySelector(tag).getWorkspaceSnapshot();
      return state.planDraft.rooms.length;
    }, fixture.panelTag)).toBe(100);
  });

  test("requires review when a saved-plan preview changes before dispatch", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = { ...createGalleryState("ready"), workflow: "plan" };
      const store = new WorkspaceStore(initial);
      const oldCatalog = initial.resources.plans.value;
      const firstPlan = oldCatalog.plans[0];
      const updatedCatalog = {
        ...oldCatalog,
        plans: [{
          ...firstPlan,
          nextRunPreview: {
            ...firstPlan.nextRunPreview,
            steps: [...firstPlan.nextRunPreview.steps].reverse(),
          },
        }],
      };
      let useUpdatedPreview = false;
      const calls = [];
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry],
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => useUpdatedPreview ? updatedCatalog : oldCatalog,
        service: async (...args) => { calls.push(args); },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      try {
        await effects.refreshCatalog(true);
        useUpdatedPreview = true;
        await effects.executeAction("run-plan");
        return { calls, notice: store.value.notice?.key, refreshedOrder: store.value.resources.plans.value?.plans[0]?.nextRunPreview?.steps.map((step) => step.roomId) };
      } finally { effects.dispose(); }
    });
    expect(result.calls).toEqual([]);
    expect(result.notice).toBe("v4_notice_plan_preview_changed");
    expect(result.refreshedOrder).toEqual(["room-c", "room-b", "room-a"]);
  });

  test("routes a typed room cadence reset to the exact saved plan and room", async ({ page }) => {
    await loadEffectHarness(page);
    const calls = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState, withGalleryRoomPreview } = await import("/plan-recovery-test.js");
      const base = createGalleryState("ready");
      const initial = withGalleryRoomPreview({ ...base, workflow: "rooms", selection: {
        ...base.selection, roomIds: ["room-a"],
        roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" }],
      } });
      const store = new WorkspaceStore(initial);
      const captured = [];
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry],
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        service: async (...args) => { captured.push(args); },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      try {
        await effects.refreshCatalog(true);
        await effects.executeAction({ id: "reset-room-cadence", planId: "daily", roomId: "room-a", mode: "mop" });
        return captured;
      } finally { effects.dispose(); }
    });
    expect(calls).toEqual([["matic_robot", "reset_room_cadence", { plan: "daily", room_id: "room-a", modes: ["mop"] }, "vacuum.synthetic", { acknowledgementTimeout: "mutation" }]]);
  });

  test("uses the shared room schedule by default and keeps its progress visible during an override", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      const rooms = plans.rooms.map((room) => room.roomId === "room-a" ? {
        ...room,
        sharedCadence: { scope: "shared", mopEveryN: 3, coverageEveryN: null,
          periodicCoverageSetting: null, doMopNext: false, doCoverageNext: false },
        sharedCadenceProgress: { mopProgress: 3, coverageProgress: 0,
          mopDue: true, coverageDue: false, nextMopIn: 0, nextCoverageIn: null, reasons: ["mop_due"] },
        sharedCadenceReasons: ["mop_due"],
      } : room);
      element.replaceWorkspaceState({ ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...plans, rooms } } } });
    }, GALLERY_TAG);
    await gallery.getByRole("button", { name: "Choose rooms", exact: true }).click();
    const roomList = gallery.getByRole("list", { name: "Rooms to clean", exact: true });
    // Due work: the shared schedule's due work puts the
    // "Use room schedules" switch in the settings row, on by
    // default; off sends the user's settings alone and keeps the switch.
    await expect(gallery.getByRole("switch")).toHaveCount(0);
    await roomList.getByRole("checkbox").first().check();
    await gallery.getByRole("button", { name: /^Cleaning settings/ }).click();
    const useSchedule = gallery.getByRole("switch", { name: "Use room schedules" });
    await expect(useSchedule).toHaveAttribute("aria-checked", "true");
    expect((await snapshot(page)).selection.useRoomSchedule).toBe(true);
    await useSchedule.click();
    await expect(useSchedule).toHaveAttribute("aria-checked", "false");
    expect((await snapshot(page)).selection.useRoomSchedule).toBe(false);
    await expect(useSchedule).toBeVisible();
  });

  test("registers the sidebar robot before opening the map without replacing other icon sets", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      window.customIcons = { other: { getIcon: async () => ({ path: "M1 1H2" }) } };
    });
    await page.addScriptTag({ url: "/matic_icons.js", type: "module" });
    const result = await page.evaluate(async () => ({
      robot: await window.customIcons.matic.getIcon("robot"),
      unknown: await window.customIcons.matic.getIcon("unknown"),
      list: await window.customIcons.matic.getIconList(),
      other: await window.customIcons.other.getIcon("existing"),
      panelLoaded: !!customElements.get("matic-map-studio-gallery-v0-4-0"),
    }));
    expect(result.robot.viewBox).toBe("0 0 24 24");
    expect(result.robot.path).toContain("M8.2 6.2H22.6");
    expect(result.unknown.path).toBe("");
    expect(result.list).toEqual([{ name: "robot", keywords: ["robot", "vacuum", "matic"] }]);
    expect(result.other.path).toBe("M1 1H2");
    expect(result.panelLoaded).toBe(false);
  });

  for (const canRebind of [true, false]) {
    test(`shows one actionable area recovery instruction when review is ${canRebind}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready" });
      await page.evaluate(({ tag, reviewable }) => {
        const element = document.querySelector(tag);
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({
          ...state,
          workflow: "areaReview",
          areaDraft: { ...state.areaDraft, status: "stale", canRebind: reviewable },
          draw: { ...state.draw, circles: [{ x: 1.5, y: 1.4, radius: 0.3 }] },
        });
      }, { tag: GALLERY_TAG, reviewable: canRebind });
      const review = gallery.getByText("The map changed since this area was saved. Inspect its saved circle coverage on the current map, then confirm to update the saved map binding. Redraw it if the coverage is uncertain.", { exact: true });
      const redraw = gallery.getByText("Home Assistant can't use this area as it was saved, so redraw it.", { exact: true });
      await expect(canRebind ? review : redraw).toBeVisible();
      await expect(canRebind ? redraw : review).toHaveCount(0);
    });
  }
});
