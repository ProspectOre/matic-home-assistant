import { expect, test } from "@playwright/test";
import { GALLERY_TAG, loadEffectHarness, loadGallery } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("a selected point has one name in every language", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const shell = element.shadowRoot.querySelector(".stage").firstElementChild;
      shell.localize = (key, values) => key === "component.matic_robot.common.v4_zone_point_number"
        ? `Punkt ${values.number}`
        : key;
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, draw: { ...state.draw, tool: "outline", undo: [], redo: [],
        outline: { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] },
        circles: [{ x: 2.25, y: 1.75, radius: 0.7 }] } });
    }, GALLERY_TAG);
    await gallery.getByRole("button", { name: "Punkt 1", exact: true }).click();
    const actions = gallery.locator(".zone-point-actions");
    await expect(actions).toHaveAttribute("aria-label", "Punkt 1");
    await expect(actions.locator(".zone-selection")).toHaveText("Punkt 1");
  });

  test("never offers a hidden stale plan while its catalog is loading or unavailable @safety", async ({ page }) => {
    const gallery = await loadGallery(page);
    for (const workflow of ["plan", "rooms"]) {
      for (const status of ["loading", "error", "empty"]) {
        await page.evaluate(({ tag, workflow, status }) => {
          const element = document.querySelector(tag);
          const state = element.getWorkspaceSnapshot();
          element.replaceWorkspaceState({ ...state, workflow, resources: { ...state.resources, plans: { status, value: null, problem: status === "error" ? "request-failed" : null } } });
        }, { tag: GALLERY_TAG, workflow, status });
        await expect(gallery.locator(".action-bar button")).toHaveAttribute("aria-disabled", "true");
        await expect(gallery.locator(".action-bar")).not.toContainText("Run plan");
      }
    }
  });
  test("recovers an uncertain action only after a successful status read without replaying it", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState, withGalleryRoomPreview } = await import("/plan-recovery-test.js");
      const base = createGalleryState("ready");
      const initial = withGalleryRoomPreview({ ...base, workflow: "rooms", selection: {
        ...base.selection, roomIds: ["room-a"],
        roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" }],
      } });
      const store = new WorkspaceStore({ ...initial, command: "failed" });
      let writes = 0;
      let reject = true;
      const effects = new EffectController(store, {
        catalog: async () => { if (reject) throw new Error("Offline"); return [initial.resources.entry]; },
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        service: async () => { writes += 1; },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      try {
        await effects.executeAction("recheck-status");
        const failed = store.value.command;
        reject = false;
        await effects.executeAction("recheck-status");
        return { failed, recovered: store.value.command, writes };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ failed: "failed", recovered: "idle", writes: 0 });
  });
  for (const forced of [false, true]) {
    for (const succeeds of [false, true]) {
      test(`awaits ${forced ? "in-flight forced" : "queued forced"} status recovery when the read ${succeeds ? "succeeds" : "fails"}`, async ({ page }) => {
        await loadEffectHarness(page);
        await page.evaluate(async ({ forced }) => {
          const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
          const initial = createGalleryState("ready");
          const store = new WorkspaceStore({ ...initial, command: "failed" });
          const harness = { pending: [], settled: false, writes: 0, store, initial };
          let hold = false;
          const effects = new EffectController(store, {
            catalog: async (signal) => {
              if (!hold) return [initial.resources.entry];
              return new Promise((resolve, reject) => {
                harness.pending.push({ resolve, reject });
                signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
              });
            },
            history: async () => initial.resources.history.value,
            scene: async () => { throw new DOMException("Aborted", "AbortError"); },
            pose: async () => { throw new DOMException("Aborted", "AbortError"); },
            plans: async () => initial.resources.plans.value,
            service: async () => { harness.writes += 1; },
            dispose() {},
          });
          effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
          await effects.refreshCatalog(true);
          hold = true;
          void effects.refreshCatalog(forced);
          harness.effects = effects;
          harness.recovery = effects.executeAction("recheck-status").then(() => { harness.settled = true; });
          window.__statusRecovery = harness;
        }, { forced });
        await expect.poll(() => page.evaluate(() => window.__statusRecovery.pending.length)).toBe(forced ? 1 : 2);
        expect(await page.evaluate(() => {
          const h = window.__statusRecovery;
          return { settled: h.settled, command: h.store.value.command, writes: h.writes };
        })).toEqual({ settled: false, command: "failed", writes: 0 });
        const result = await page.evaluate(async ({ succeeds }) => {
          const h = window.__statusRecovery;
          const request = h.pending.at(-1);
          if (succeeds) request.resolve([h.initial.resources.entry]);
          else request.reject(new Error("Offline"));
          try {
            await h.recovery;
            return { command: h.store.value.command, writes: h.writes };
          } finally { h.effects.dispose(); }
        }, { succeeds });
        expect(result).toEqual({ command: succeeds ? "idle" : "failed", writes: 0 });
      });
    }
  }
  test("keeps Stop enabled after failed and accepted starts in every active state and layout @safety", async ({ page }) => {
    const gallery = await loadGallery(page);
    for (const command of ["failed", "starting"]) {
      for (const activity of ["cleaning", "returning", "recharging", "paused"]) {
        for (const fullMap of [false, true]) {
          await page.evaluate(({ tag, activity, fullMap, command }) => {
            const element = document.querySelector(tag);
            element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity, command, fullMap });
          }, { tag: GALLERY_TAG, activity, fullMap, command });
          const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
          await expect(stop).toBeVisible();
          await expect(stop).not.toHaveAttribute("aria-disabled", "true");
        }
      }
    }
  });
  for (const mobile of [false, true]) {
    test(`keeps Stop reachable before vacuum state catches up${mobile ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { narrow: mobile });
      for (const evidence of ["starting", "runnerLocked", "planRunning", "nativeSessionActive"]) {
        for (const fullMap of [false, true]) {
          await page.evaluate(({ tag, evidence, fullMap }) => {
            const element = document.querySelector(tag);
            const state = element.getWorkspaceSnapshot();
            element.replaceWorkspaceState({
              ...state, activity: "docked", command: evidence === "starting" ? "starting" : "idle",
              fullMap, coherence: "verifying",
              resources: { ...state.resources, entry: {
                ...state.resources.entry, runnerLocked: evidence === "runnerLocked",
                planRunning: evidence === "planRunning", nativeSessionActive: evidence === "nativeSessionActive",
              } },
            });
          }, { tag: GALLERY_TAG, evidence, fullMap });
          const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
          await expect(stop).toBeVisible();
          await expect(stop).not.toHaveAttribute("aria-disabled", "true");
        }
      }
    });
  }
  for (const startRejects of [false, true]) {
    for (const stopRejects of [false, true]) {
      test(`stops an unresolved start and preserves the ${stopRejects ? "failed" : "accepted"} Stop after a late ${startRejects ? "rejection" : "acknowledgement"}`, async ({ page }) => {
        await loadEffectHarness(page);
        const result = await page.evaluate(async ({ startRejects, stopRejects }) => {
          const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
          const initial = { ...createGalleryState("ready"), workflow: "plan" };
          const store = new WorkspaceStore(initial);
          const calls = [];
          let completeStart;
          const effects = new EffectController(store, {
            catalog: async () => [initial.resources.entry],
            history: async () => initial.resources.history.value,
            scene: async () => { throw new DOMException("Aborted", "AbortError"); },
            pose: async () => { throw new DOMException("Aborted", "AbortError"); },
            plans: async () => initial.resources.plans.value,
            service: async (domain, service) => {
              calls.push(`${domain}.${service}`);
              if (calls.length === 1) return new Promise((resolve, reject) => {
                completeStart = () => startRejects ? reject(new Error("Late start error")) : resolve();
              });
              if (stopRejects) throw new Error("Stop acknowledgement lost");
            },
            dispose() {},
          });
          effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
          try {
            await effects.refreshCatalog(true);
            const start = effects.executeAction("run-plan");
            for (let index = 0; index < 20 && !completeStart; index++) await new Promise((resolve) => setTimeout(resolve, 0));
            const whileStarting = store.value.command;
            await effects.executeAction("run-plan");
            await effects.executeAction("stop");
            const afterStop = { command: store.value.command, notice: store.value.notice };
            completeStart();
            await start;
            return { calls, whileStarting, preserved: JSON.stringify(afterStop) === JSON.stringify({ command: store.value.command, notice: store.value.notice }), command: store.value.command };
          } finally { effects.dispose(); }
        }, { startRejects, stopRejects });
        expect(result).toEqual({ calls: ["matic_robot.run_selected_plan", "matic_robot.stop_intelligent_cleaning"], whileStarting: "starting", preserved: true, command: stopRejects ? "failed" : "settling" });
      });
    }
  }
  for (const rejected of [false, true]) {
    for (const managed of [false, true]) {
      test(`allows ${managed ? "managed" : "direct"} Stop after a ${rejected ? "rejected" : "successful"} start acknowledgement without replaying Start`, async ({ page }) => {
        await loadEffectHarness(page);
        const result = await page.evaluate(async ({ managed, rejected }) => {
          const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
          const initial = createGalleryState("ready");
          const store = new WorkspaceStore({ ...initial, selection: { ...initial.selection, areaId: "entryway" } });
          const calls = [];
          const effects = new EffectController(store, {
            catalog: async () => [initial.resources.entry],
            history: async () => initial.resources.history.value,
            scene: async () => { throw new DOMException("Aborted", "AbortError"); },
            pose: async () => { throw new DOMException("Aborted", "AbortError"); },
            plans: async () => initial.resources.plans.value,
            service: async (domain, service) => {
              calls.push(`${domain}.${service}`);
              if (rejected && calls.length === 1) throw new Error("Acknowledgement lost");
            },
            dispose() {},
          });
          const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
          effects.sync(projection);
          try {
            await effects.refreshCatalog(true);
            await effects.executeAction("run-area");
            const failed = store.value.command;
            effects.sync({ ...projection, activity: "cleaning" });
            store.replace({ ...store.value, resources: { ...store.value.resources, entry: { ...store.value.resources.entry, planRunning: managed, runnerLocked: managed } } });
            await effects.executeAction("run-area");
            const host = store.value.host;
            for (const key of ["connected", "administrator", "robotConnected"]) {
              store.replace({ ...store.value, host: { ...host, [key]: false } });
              await effects.executeAction("stop");
            }
            store.replace({ ...store.value, host });
            await effects.executeAction("stop");
            await effects.executeAction("stop");
            return { failed, calls, command: store.value.command };
          } finally { effects.dispose(); }
        }, { managed, rejected });
        expect(result).toEqual({ failed: rejected ? "failed" : "starting", calls: ["matic_robot.clean_area", "matic_robot.stop_intelligent_cleaning"], command: "settling" });
      });
    }
  }
  test("ignores an old start response, including a late coverage guard, after changing robots or closing the panel @safety", async ({ page }) => {
    await loadEffectHarness(page);
    const results = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const results = [];
      for (const close of [false, true]) {
        for (const rejectLate of [false, true]) {
          const initial = { ...createGalleryState("ready"), workflow: "plan" };
          const store = new WorkspaceStore(initial);
          const calls = [];
          let completeStart;
          let switched = false;
          const effects = new EffectController(store, {
            catalog: async () => switched ? new Promise(() => {}) : [initial.resources.entry],
            history: async () => initial.resources.history.value,
            scene: async () => { throw new DOMException("Aborted", "AbortError"); },
            pose: async () => { throw new DOMException("Aborted", "AbortError"); },
            plans: async () => initial.resources.plans.value,
            service: (domain, service, data, entity) => {
              calls.push([service, entity]);
              if (service !== "run_selected_plan") return Promise.resolve();
              return new Promise((resolve, reject) => {
              completeStart = () => rejectLate
                ? reject(Object.assign(new Error("late guard"), { translation_domain: "matic_robot", translation_key: "coverage_identity_changed" }))
                : resolve();
              });
            },
            dispose() {},
          });
          const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
          effects.sync(projection);
          await effects.refreshCatalog(true);
          const start = effects.executeAction("run-plan");
          for (let index = 0; index < 20 && !completeStart; index++) await new Promise((resolve) => setTimeout(resolve, 0));
          if (!completeStart) throw new Error("The initial managed start was not dispatched");
          if (close) effects.dispose();
          else {
            switched = true;
            effects.sync({ ...projection, entryKey: "other", vacuumEntityId: "vacuum.other", activity: "cleaning" });
            // Stop uses B's own projected activity and entity before its catalog
            // arrives. A's late start result must not overwrite that command.
            await effects.executeAction("stop");
            if (store.value.command !== "settling") throw new Error("B's acknowledged Stop was not pending settlement");
          }
          const current = () => JSON.stringify({
            command: store.value.command,
            notice: store.value.notice,
            selection: store.value.selection,
          });
          const before = current();
          completeStart();
          await start;
          results.push({ calls, preserved: current() === before });
          effects.dispose();
        }
      }
      return results;
    });
    expect(results).toEqual([false, true].flatMap((close) => Array.from({ length: 2 }, () => ({
      calls: [["run_selected_plan", "vacuum.synthetic"],
        ...(!close ? [["stop_intelligent_cleaning", "vacuum.other"]] : [])],
      preserved: true,
    }))));
  });
  // Home Assistant's service error carries the integration's translation key;
  // The catalog write helper maps a Matic coverage guard key to its notice and treats any
  // other error, whatever its text or domain, as an unconfirmed action.
  test("maps Matic coverage guard rejections to their notices and keeps other service errors generic", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const rejection = (domain, key) => Object.assign(new Error("secret untrusted service text"), {
        translation_domain: domain, translation_key: key,
      });
      const notices = [];
      for (const error of [
        rejection("matic_robot", "coverage_identity_unavailable"),
        rejection("matic_robot", "coverage_activity_unavailable"),
        rejection("matic_robot", "coverage_native_session_active"),
        rejection("matic_robot", "coverage_identity_changed"),
        rejection("other_domain", "coverage_identity_unavailable"),
        rejection("matic_robot", "toString"),
        new Error("secret untrusted service text"),
      ]) {
        const initial = { ...createGalleryState("ready"), workflow: "plan" };
        const store = new WorkspaceStore(initial);
        const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
        const backend = {
          catalog: async () => [initial.resources.entry],
          history: async () => initial.resources.history.value,
          scene: aborted,
          pose: aborted,
          plans: async () => initial.resources.plans.value,
          service: async () => { throw error; },
          dispose() {},
        };
        const effects = new EffectController(store, backend);
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        // The preflight reads the plans fresh, which needs a current map.
        await effects.refreshCatalog(true);
        await effects.executeAction("run-plan");
        notices.push(store.value.notice?.key);
        effects.dispose();
      }
      return notices;
    });
    expect(result, "notice keys for each service rejection").toEqual([
      "v4_notice_coverage_task_unknown",
      "v4_notice_coverage_activity_unknown",
      "v4_notice_coverage_robot_busy",
      "v4_notice_coverage_task_changed",
      "v4_notice_action_unconfirmed",
      "v4_notice_action_unconfirmed",
      "v4_notice_action_unconfirmed",
    ]);
  });
  test("ends Starting when a managed service returns at the end of its run", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = { ...createGalleryState("ready"), workflow: "plan" };
      const store = new WorkspaceStore(initial);
      const calls = [];
      let finish;
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry],
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        previewRoomSequence: async (_entityId, rooms) => ({
          entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
          rooms: rooms.map((room) => ({ roomId: room.room, name: room.room === "room-a" ? "Kitchen" : room.room,
            cleaningMode: room.cleaning_mode, coverageSetting: room.coverage_setting, cadenceReasons: [] })),
          blocker: null,
        }),
        service: async (domain, service) => {
          calls.push(service);
          await new Promise((resolve) => { finish = resolve; });
        },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      // The preflight reads the plans fresh, which needs a current map.
      await effects.refreshCatalog(true);
      const phases = [];
      try {
        for (const action of ["run-plan", "clean-rooms"]) {
          finish = undefined;
          const room = initial.resources.plans.value.rooms[0];
          store.replace({ ...store.value, workflow: action === "run-plan" ? "plan" : "rooms", selection: {
            ...store.value.selection,
            roomIds: action === "clean-rooms" ? [room.roomId] : store.value.selection.roomIds,
            roomSettings: [{ roomId: room.roomId, cleaningMode: "vacuum", coverageSetting: "quick" }],
          } });
          for (let index = 0; action === "clean-rooms" && index < 20 && store.value.manualRoomPreview.status !== "ready"; index++) await new Promise((resolve) => setTimeout(resolve, 0));
          const run = effects.executeAction(action);
          if (action === "run-plan") {
            for (let index = 0; index < 20 && !finish; index++) await new Promise((resolve) => setTimeout(resolve, 0));
          } else {
            for (let index = 0; index < 20 && !finish; index++) await new Promise((resolve) => setTimeout(resolve, 0));
          }
          phases.push(store.value.command);
          finish();
          await run;
          phases.push(store.value.command);
        }
        return { calls, phases };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ calls: ["run_selected_plan", "clean_room_sequence"], phases: ["starting", "idle", "starting", "idle"] });
  });
  test("sends default shared scheduling and explicit settings overrides with room-sequence requests", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState, withGalleryRoomPreview } = await import("/plan-recovery-test.js");
      const base = createGalleryState("ready");
      const initial = withGalleryRoomPreview({ ...base, workflow: "rooms", selection: {
        ...base.selection, roomIds: ["room-a"],
        roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" }],
      } });
      const store = new WorkspaceStore(initial);
      const calls = [];
      const effects = new EffectController(store, {
        catalog: async () => new Promise(() => {}),
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        previewRoomSequence: async (_entityId, rooms) => ({
          entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
          rooms: rooms.map((room) => ({ roomId: room.room, name: room.room === "room-a" ? "Kitchen" : room.room,
            cleaningMode: room.cleaning_mode, coverageSetting: room.coverage_setting, cadenceReasons: [] })),
          blocker: null,
        }),
        service: async (...args) => { calls.push(args); },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      try {
        for (let i = 0; i < 20 && store.value.manualRoomPreview.status !== "ready"; i++) await new Promise(resolve => setTimeout(resolve, 0));
        await effects.executeAction("clean-rooms");
        store.replace({ ...store.value, selection: { ...store.value.selection, useRoomSchedule: false } });
        for (let i = 0; i < 20 && store.value.manualRoomPreview.status !== "ready"; i++) await new Promise(resolve => setTimeout(resolve, 0));
        await effects.executeAction("clean-rooms");
        return calls;
      } finally { effects.dispose(); }
    });
    expect(result).toHaveLength(2);
    for (const [domain, service, data] of result) {
      expect(domain).toBe("matic_robot");
      expect(service).toBe("clean_room_sequence");
      expect(data.rooms).toEqual([{ room: "room-a", cleaning_mode: "vacuum", coverage_setting: "quick" }]);
      expect(data.use_room_schedule).toBe(true);
    }
    expect(result[0][2].override_room_schedule).toBe(false);
    expect(result[1][2].override_room_schedule).toBe(true);
  });
  test("resumes a paused managed task with the resume-only command", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("paused");
      const store = new WorkspaceStore({ ...initial, managedLock: true });
      const calls = [];
      const effects = new EffectController(store, {
        catalog: async () => [{ ...initial.resources.entry, runnerLocked: true, planRunning: true }],
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => initial.resources.plans.value,
        service: async (...args) => { calls.push(args); },
        dispose() {},
      });
      const projection = { host: initial.host, activity: "paused", batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
      effects.sync(projection);
      try {
        await effects.refreshCatalog(true);
        const ready = store.value;
        // Resume, like Pause, needs no current map; only these hold it.
        for (const blocked of [
          { ...ready, activity: "docked" },
          { ...ready, resources: { ...ready.resources, entry: { ...ready.resources.entry, stopSettlePending: true } } },
        ]) {
          store.replace(blocked);
          await effects.executeAction("resume");
        }
        store.replace(ready);
        await effects.executeAction("resume");
        await effects.executeAction("resume");
        return { calls, command: store.value.command };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ calls: [["vacuum", "send_command", { command: "resume" }, "vacuum.synthetic"]], command: "starting" });
  });
  test("clears a deleted dirty plan identity only after successful deletion", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      let reject = true;
      let deleted = false;
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry],
        history: async () => initial.resources.history.value,
        scene: async () => { throw new DOMException("Aborted", "AbortError"); },
        pose: async () => { throw new DOMException("Aborted", "AbortError"); },
        plans: async () => deleted ? { ...initial.resources.plans.value, selectedPlan: null, plans: [] } : initial.resources.plans.value,
        service: async () => { if (reject) throw new Error("Offline"); deleted = true; },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      try {
        await effects.refreshCatalog(true);
        store.replace({ ...store.value, planDraft: { ...store.value.planDraft, name: "Keep on failure", dirty: true } });
        await effects.deletePlan();
        const failed = { id: store.value.planDraft.id, dirty: store.value.planDraft.dirty, name: store.value.planDraft.name };
        reject = false;
        await effects.deletePlan();
        const deletedDraft = { selected: store.value.selection.planId, id: store.value.planDraft.id, dirty: store.value.planDraft.dirty, name: store.value.planDraft.name };
        const deletionNotice = store.value.notice?.key;
        effects.selectPlan(null);
        const nextNotice = store.value.notice;
        return { failed, deletionNotice, nextNotice, deleted: deletedDraft };
      } finally { effects.dispose(); }
    });
    expect(result).toEqual({ deletionNotice: "v4_notice_plan_deleted", nextNotice: null, failed: { id: "daily", dirty: true, name: "Keep on failure" }, deleted: { selected: null, id: null, dirty: false, name: "" } });
  });
  for (const pruned of ["snapshot", "floor", "all", "navigation"]) {
    test(`reconciles the scene and floor when history prunes the selected ${pruned}`, async ({ page }) => {
      await loadEffectHarness(page);
      const result = await page.evaluate(async ({ pruned }) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
        const initial = createGalleryState("ready");
        initial.resources.entry = { ...initial.resources.entry };
        const store = new WorkspaceStore(initial);
        let history = initial.resources.history.value;
        const effects = new EffectController(store, {
          catalog: async () => [initial.resources.entry],
          history: async () => history,
          scene: async (url, revision) => ({ scene: { ...initial.resources.scene.value, marker: url }, revision, floorCoherent: true }),
          pose: async () => { throw new DOMException("Aborted", "AbortError"); },
          plans: async () => initial.resources.plans.value,
          dispose() {},
        });
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        try {
          await effects.refreshCatalog(true);
          await effects.openWorkflow("history");
          await effects.selectFloor("saved-1");
          const staleMarker = store.value.resources.scene.value.marker;
          history = { ...history, floors: pruned === "all" ? [] : (pruned === "floor" || pruned === "navigation") ? history.floors.filter((floor) => floor.id !== "saved-1") : history.floors.map((floor) => floor.id !== "saved-1" ? floor : { ...floor, snapshots: [{ ...floor.snapshots[0], id: "replacement", sceneUrl: "/replacement-history", revision: 4 }] }) };
          const recovery = effects.openWorkflow("history");
          if (pruned === "navigation") {
            await Promise.resolve();
            store.dispatch({ type: "open-workflow", workflow: "robot" });
          }
          await recovery;
          return { staleMarker, marker: store.value.resources.scene.value?.marker, floor: store.value.selection.floorId, snapshot: store.value.selection.historyId, dataMode: store.value.dataMode, readOnly: store.value.floor.readOnly, workflow: store.value.workflow, problem: store.value.resources.scene.problem, notice: store.value.notice?.key };
        } finally { effects.dispose(); }
      }, { pruned });
      expect(result.staleMarker).toBe("/synthetic-history-saved");
      if (pruned === "navigation") {
        // Leaving History mid-recovery drops the saved map and loads the live one.
        expect(result).toEqual({ staleMarker: "/synthetic-history-saved", marker: "/api/matic_robot/slam_scene/synthetic", floor: "current", snapshot: null, dataMode: "live", readOnly: false, workflow: "robot", problem: null, notice: undefined });
        return;
      }
      expect(result.marker).toBeUndefined();
      expect(result.floor).toBe("saved-1");
      expect(result.snapshot).toBe("saved-one");
      expect(result.dataMode).toBe("history");
      expect(result.readOnly).toBe(true);
      expect(result.problem).toBe("history-source-missing");
      expect(result.notice).toBe("v4_history_source_missing");
      expect(result.workflow).toBe("history");
    });
  }
});
