import { expect, test } from "@playwright/test";
import { loadEffectHarness } from "./map_studio_v4_spec_support.mjs";

test.describe("plan effects", () => {
  // Installs `window.planEffects(scenario)`: an EffectController over a gallery
  // scenario with a synced robot and a current map. `run.calls` lists
  // [service, data] per Home Assistant call and `run.reloads` counts plan
  // reads. A test replaces `run.plans` or `run.service` to hold or fail them,
  // and `run.inFlight()` waits until a lazily loaded write reaches the service.
  async function loadPlanEffects(page) {
    await loadEffectHarness(page);
    await page.evaluate(async () => {
      const m = await import("/plan-recovery-test.js");
      const ticks = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
      window.planEffects = async (scenario) => {
        const initial = m.createGalleryState(scenario);
        const store = new m.WorkspaceStore(initial);
        const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
        const run = { m, initial, store, calls: [], reloads: 0, plans: null, service: null };
        run.projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
        run.effects = new m.EffectController(store, {
          catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted,
          history: async () => initial.resources.history.value,
          areas: async () => initial.resources.areas.value,
          plans: async () => { run.reloads += 1; return run.plans ? run.plans() : structuredClone(initial.resources.plans.value); },
          service: async (_domain, service, data) => { run.calls.push([service, data]); return run.service?.(service, data); },
          dispose() {},
        });
        run.effects.sync(run.projection);
        await run.effects.refreshCatalog(true);
        await ticks();
        store.replace({ ...store.value, map: initial.map, coherence: "current", workflow: initial.workflow, planView: initial.planView,
          selection: initial.selection, planDraft: initial.planDraft, resources: { ...store.value.resources, plans: initial.resources.plans } });
        // Entering the plan loads the Plans effects chunk, as on a panel.
        await ticks();
        run.reloads = 0;
        run.finishRequested = false;
        run.failureRequested = null;
        run.pendingFinish = null;
        run.pendingFailure = null;
        run.finish = () => {
          if (run.pendingFinish) { const finish = run.pendingFinish; run.pendingFinish = null; finish(); }
          else run.finishRequested = true;
        };
        run.fail = (error) => {
          if (run.pendingFailure) { const fail = run.pendingFailure; run.pendingFailure = null; fail(error); }
          else run.failureRequested = error;
        };
        run.hold = () => new Promise((resolve, reject) => {
          if (run.failureRequested) { const error = run.failureRequested; run.failureRequested = null; reject(error); }
          else if (run.finishRequested) { run.finishRequested = false; resolve(); }
          else { run.pendingFinish = resolve; run.pendingFailure = reject; }
        });
        run.inFlight = async () => { for (let i = 0; i < 20 && run.calls.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
        return run;
      };
    });
  }

  test("an in-place reload keeps the plans on screen and a failed one leaves them untouched", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { store, effects } = run;
      const fresh = structuredClone(store.value.resources.plans.value);
      fresh.plans[0].name = "Renamed elsewhere";
      run.plans = () => run.hold().then(() => fresh);
      const loading = effects.loadPlans({ force: true, inPlace: true });
      const during = store.value.resources.plans.status;
      run.finish(); const returned = await loading;
      const success = { during, returned: returned === store.value.resources.plans.value,
        name: store.value.resources.plans.value.plans[0].name, status: store.value.resources.plans.status };
      const before = store.value.resources.plans;
      run.plans = async () => { throw new Error("Unavailable"); };
      const failed = { returned: await effects.loadPlans({ force: true, inPlace: true }), untouched: store.value.resources.plans === before };
      // With no catalog to keep, the read shows loading as before.
      store.replace({ ...store.value, resources: { ...store.value.resources, plans: { status: "idle", value: null, problem: null } } });
      run.plans = () => run.hold().then(() => fresh);
      const cold = effects.loadPlans({ inPlace: true });
      const empty = store.value.resources.plans.status;
      run.finish(); await cold;
      effects.dispose();
      return { success, failed, empty };
    });
    expect(result).toEqual({
      success: { during: "ready", returned: true, name: "Renamed elsewhere", status: "ready" },
      failed: { returned: null, untouched: true },
      empty: "loading",
    });
  });

  test("the preflight never shows Loading rooms and plans", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { m, store, effects } = run;
      const catalog = structuredClone(store.value.resources.plans.value);
      let announceRead;
      const readStarted = new Promise((resolve) => { announceRead = resolve; });
      run.plans = () => { announceRead(); return run.hold().then(() => catalog); };
      const running = effects.executeAction("run-plan");
      const action = m.selectPrimaryAction(store.value);
      const during = { status: store.value.resources.plans.status, command: store.value.command,
        pendingAction: store.value.pendingAction, id: action.id, enabled: action.enabled, reasonKey: action.reasonKey };
      await readStarted;
      run.finish(); await running;
      const sent = { calls: run.calls.map(([service]) => service), pendingAction: store.value.pendingAction };
      store.replace({ ...store.value, notice: null });
      const before = store.value.resources.plans;
      run.plans = async () => { throw new Error("Unavailable"); };
      await effects.executeAction("run-plan");
      const failed = { notice: store.value.notice?.key, command: store.value.command,
        pendingAction: store.value.pendingAction, untouched: store.value.resources.plans === before, calls: run.calls.length };
      effects.dispose();
      return { during, sent, failed };
    });
    expect(result).toEqual({
      during: { status: "ready", command: "pending", pendingAction: "run-plan", id: "run-plan", enabled: false,
        reasonKey: "v4_reason_run_plan_checking" },
      sent: { calls: ["run_selected_plan"], pendingAction: null },
      failed: { notice: "v4_notice_plan_preview_refresh_failed", command: "idle", pendingAction: null, untouched: true, calls: 1 },
    });
  });

  test("a transmitted plan write remains pending across floor navigation until it settles", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-dirty");
      const { m, store, effects } = run;
      run.service = () => run.hold();
      const saving = effects.executeAction("save-plan");
      await run.inFlight();
      const action = m.selectPrimaryAction(store.value);
      const during = { command: store.value.command, pendingAction: store.value.pendingAction,
        id: action.id, enabled: action.enabled, reasonKey: action.reasonKey };
      run.finish(); await saving;
      const settled = { command: store.value.command, pendingAction: store.value.pendingAction };
      store.replace({ ...store.value, planDraft: { ...store.value.planDraft, name: "Edited again", dirty: true } });
      run.calls.length = 0;
      store.replace({ ...store.value, resources: { ...store.value.resources, history: run.initial.resources.history } });
      const navigating = effects.savePlan();
      await run.inFlight();
      await effects.selectFloor("saved-1");
      if (store.value.selection.floorId !== "saved-1") throw new Error("floor transition was not admitted");
      const afterNavigation = { command: store.value.command, pendingAction: store.value.pendingAction };
      run.finish(); await navigating;
      const final = { command: store.value.command, pendingAction: store.value.pendingAction, calls: run.calls.length };
      effects.dispose();
      return { during, settled, afterNavigation, final };
    });
    expect(result).toEqual({
      during: { command: "pending", pendingAction: "save-plan", id: "save-plan", enabled: false, reasonKey: "v4_reason_plan_saving" },
      settled: { command: "idle", pendingAction: null },
      afterNavigation: { command: "pending", pendingAction: "save-plan" },
      final: { command: "idle", pendingAction: null, calls: 1 },
    });
  });

  // "Check robot status" follows only a failed robot command.
  for (const write of ["save", "delete", "reset"]) {
    test(`a failed plan ${write} returns to idle with its notice, not Check robot status`, async ({ page }) => {
      await loadPlanEffects(page);
      const result = await page.evaluate(async (write) => {
        const run = await window.planEffects(write === "save" ? "plan-dirty" : "plan-saved-intelligent");
        const { m, store, effects } = run;
        run.service = async () => { throw new Error("Unavailable"); };
        if (write === "delete") store.dispatch({ type: "set-plan-view", view: "edit" });
        if (write === "save") await effects.executeAction("save-plan");
        else if (write === "delete") await effects.executeAction("delete-plan");
        else await effects.executeAction({ id: "reset-room-cadence", planId: "daily", roomId: "room-a", mode: "mop" });
        const action = m.selectPrimaryAction(store.value);
        effects.dispose();
        return { calls: run.calls.length, command: store.value.command, pendingAction: store.value.pendingAction,
          notice: store.value.notice?.key, primary: action.id, labelKey: action.labelKey };
      }, write);
      expect(result).toEqual({
        calls: 1, command: "idle", pendingAction: null,
        ...{
          save: { notice: "v4_notice_plan_save_failed", primary: "save-plan", labelKey: "v4_action_save_plan" },
          delete: { notice: "v4_notice_plan_delete_failed", primary: "save-plan", labelKey: "v4_action_done" },
          reset: { notice: "v4_notice_reset_mop_failed", primary: "run-plan", labelKey: "v4_action_run_plan" },
        }[write],
      });
    });
  }

  test("post-write reloads keep the plans on screen", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const outcome = {};
      for (const write of ["save", "reset", "delete"]) {
        const run = await window.planEffects(write === "save" ? "plan-dirty" : "plan-saved-intelligent");
        const { store, effects } = run;
        const statuses = new Set();
        const unsubscribe = store.subscribe((state) => statuses.add(state.resources.plans.status));
        if (write === "save") await effects.executeAction("save-plan");
        else if (write === "delete") await effects.executeAction("delete-plan");
        else await effects.executeAction({ id: "reset-room-cadence", planId: "daily", roomId: "room-a", mode: "mop" });
        unsubscribe();
        outcome[write] = { statuses: [...statuses], reloads: run.reloads, workflow: store.value.workflow };
        effects.dispose();
      }
      return outcome;
    });
    expect(result).toEqual({
      save: { statuses: ["ready"], reloads: 1, workflow: "plan" },
      reset: { statuses: ["ready"], reloads: 1, workflow: "plan" },
      delete: { statuses: ["ready"], reloads: 1, workflow: "plans" },
    });
  });

  test("Done returns a clean saved plan to Run without a write, and a save returns to Run", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { store, effects } = run;
      store.dispatch({ type: "set-plan-view", view: "edit" });
      await effects.executeAction("save-plan");
      const done = { planView: store.value.planView, calls: run.calls.length };
      store.dispatch({ type: "set-plan-view", view: "edit" });
      store.dispatch({ type: "patch-plan-draft", patch: { name: "Renamed" } });
      await effects.executeAction("save-plan");
      const saved = { planView: store.value.planView, dirty: store.value.planDraft.dirty,
        calls: run.calls.map(([service]) => service) };
      effects.dispose();
      return { done, saved };
    });
    expect(result).toEqual({
      done: { planView: "run", calls: 0 },
      saved: { planView: "run", dirty: false, calls: ["save_plan"] },
    });
  });

  test("the Run switch saves the freshly read plan with only enabled changed", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { m, store, effects } = run;
      const catalog = structuredClone(store.value.resources.plans.value);
      catalog.plans[0].name = "Renamed elsewhere";
      run.plans = async () => structuredClone(catalog);
      run.service = (_service, data) => run.hold().then(() => { catalog.plans[0].enabled = data.enabled; });
      const original = store.value.planDraft;
      const pausing = effects.setPlanEnabled(false);
      await run.inFlight();
      const during = { enabled: store.value.planDraft.enabled, dirty: store.value.planDraft.dirty, command: store.value.command,
        pendingAction: store.value.pendingAction, notice: store.value.notice, status: store.value.resources.plans.status, reloads: run.reloads };
      run.finish(); await pausing;
      const paused = { enabled: store.value.planDraft.enabled, command: store.value.command, pendingAction: store.value.pendingAction,
        notice: store.value.notice && { key: store.value.notice.key, tone: store.value.notice.tone }, reloads: run.reloads };
      const [service, sent] = run.calls[0];
      // The one request shape: a save of the fresh plan with the same change.
      store.replace({ ...store.value, planView: "edit", planDraft: { ...m.draftForPlan({ ...catalog.plans[0], enabled: true }), enabled: false, dirty: true } });
      run.service = (_service, data) => { catalog.plans[0].enabled = data.enabled; };
      await effects.savePlan();
      const sameShape = JSON.stringify(sent) === JSON.stringify(run.calls[1][1]);
      store.replace({ ...store.value, planView: "run", planDraft: { ...store.value.planDraft, dirty: false } });
      run.calls.length = 0;
      await effects.setPlanEnabled(true);
      const on = { enabled: store.value.planDraft.enabled, notice: store.value.notice?.key, sent: run.calls[0]?.[1].enabled };
      effects.dispose();
      return { originalEnabled: original.enabled, during, paused, service, name: sent.name, sameShape, on };
    });
    expect(result).toEqual({
      originalEnabled: true,
      during: { enabled: false, dirty: false, command: "pending", pendingAction: "save-plan", notice: null, status: "ready", reloads: 1 },
      paused: { enabled: false, command: "idle", pendingAction: null, notice: { key: "v4_notice_plan_paused", tone: "success" }, reloads: 2 },
      service: "save_plan",
      name: "Renamed elsewhere",
      sameShape: true,
      on: { enabled: true, notice: "v4_notice_plan_on", sent: true },
    });
  });

  test("full-plan saves keep a plan's custom areas in their saved places", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { m, store, effects } = run;
      const catalog = structuredClone(store.value.resources.plans.value);
      const plan = catalog.plans[0];
      const [first, second, third] = plan.rooms.map((room) => room.roomId);
      const area = (id) => ({ kind: "area", areaId: id, name: id, cleaningMode: "mop", coverageSetting: "quick", smartStop: false });
      plan.entries = [area("rug"), { kind: "room", roomId: first }, { kind: "room", roomId: second }, area("mat"), { kind: "room", roomId: third }];
      run.plans = async () => structuredClone(catalog);
      run.service = () => {};
      const steps = (data) => data.rooms.map((item) => item.area ?? item.room);
      await effects.setPlanEnabled(false);
      const switched = steps(run.calls[0][1]);
      const rug = run.calls[0][1].rooms[0];
      // Edit takes a room out: areas stay put and the rooms close up around them.
      store.replace({ ...store.value, planView: "edit", planDraft: { ...m.draftForPlan(plan), rooms: m.draftForPlan(plan).rooms.slice(1), dirty: true } });
      await effects.savePlan();
      const edited = steps(run.calls[1][1]);
      // A plan of areas alone keeps them when the switch saves it.
      plan.rooms = [];
      plan.entries = [area("rug")];
      store.replace({ ...store.value, planView: "run", planDraft: { ...m.draftForPlan(plan), dirty: false } });
      await effects.setPlanEnabled(true);
      const areasOnly = steps(run.calls[2][1]);
      // Edit saves a plan of areas alone: there are no rooms, and the areas are kept.
      store.replace({ ...store.value, resources: { ...store.value.resources, plans: { ...store.value.resources.plans, value: structuredClone(catalog) } },
        planView: "edit", planDraft: { ...m.draftForPlan(plan), name: "Spots", dirty: true } });
      const saveAction = m.selectPrimaryAction(store.value);
      await effects.savePlan();
      const renamed = { name: run.calls[3]?.[1].name, steps: run.calls[3] && steps(run.calls[3][1]) };
      effects.dispose();
      return { switched, rug, edited, areasOnly, saveEnabled: saveAction.enabled, renamed, ids: [first, second, third] };
    });
    const [first, second, third] = result.ids;
    expect(result.switched).toEqual(["rug", first, second, "mat", third]);
    expect(result.rug).toEqual({ area: "rug", cleaning_mode: "mop", coverage_setting: "quick", smart_stop: false });
    expect(result.edited).toEqual(["rug", second, third, "mat"]);
    expect(result.areasOnly).toEqual(["rug"]);
    expect(result.saveEnabled).toBe(true);
    expect(result.renamed).toEqual({ name: "Spots", steps: ["rug"] });
  });

  for (const failure of ["reload", "send"]) {
    test(`the switch reverts after a failed ${failure === "reload" ? "pre-send reload" : "send"}`, async ({ page }) => {
      await loadPlanEffects(page);
      const result = await page.evaluate(async (failure) => {
        const run = await window.planEffects("plan-saved-intelligent");
        const { store, effects } = run;
        if (failure === "reload") run.plans = async () => { throw new Error("Unavailable"); };
        if (failure === "send") run.service = async () => { throw new Error("Unavailable"); };
        const original = store.value.planDraft;
        await effects.setPlanEnabled(false);
        effects.dispose();
        return { calls: run.calls.length, reverted: store.value.planDraft === original, command: store.value.command,
          pendingAction: store.value.pendingAction, notice: store.value.notice?.key, status: store.value.resources.plans.status };
      }, failure);
      expect(result).toEqual({ calls: failure === "send" ? 1 : 0, reverted: true, command: "idle", pendingAction: null,
        notice: "v4_notice_plan_save_failed", status: "ready" });
    });
  }

  for (const write of ["switch", "preflight"]) test(`the ${write} leaves for Plans when its fresh read lost the plan`, async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async (write) => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { store, effects } = run;
      const catalog = structuredClone(store.value.resources.plans.value);
      run.plans = async () => ({ ...catalog, plans: [] });
      if (write === "switch") await effects.setPlanEnabled(false);
      else await effects.executeAction("run-plan");
      effects.dispose();
      const state = store.value;
      return { calls: run.calls.length, workflow: state.workflow, planView: state.planView, planId: state.selection.planId,
        draft: { id: state.planDraft.id, dirty: state.planDraft.dirty }, command: state.command,
        pendingAction: state.pendingAction, notice: state.notice?.key, tone: state.notice?.tone, status: state.resources.plans.status };
    }, write);
    expect(result).toEqual({ calls: 0, workflow: "plans", planView: "run", planId: null, draft: { id: null, dirty: false },
      command: "idle", pendingAction: null, notice: "v4_notice_plan_removed", tone: "warning", status: "ready" });
  });

  // An in-place read keeps only a settled catalog: when it replaces a shown
  // read that was loading and then fails, it reports the failure itself.
  for (const write of ["switch", "save"]) {
    test(`a failed ${write} reload that replaced a loading read does not stay loading`, async ({ page }) => {
      await loadPlanEffects(page);
      const result = await page.evaluate(async (write) => {
        const run = await window.planEffects(write === "save" ? "plan-dirty" : "plan-saved-intelligent");
        const { store, effects } = run;
        run.plans = () => run.reloads === 1 ? run.hold() : Promise.reject(new Error("Unavailable"));
        const shown = effects.loadPlans();
        const loading = store.value.resources.plans.status;
        if (write === "save") await effects.executeAction("save-plan");
        else await effects.setPlanEnabled(false);
        run.finish(); await shown;
        const outcome = { loading, status: store.value.resources.plans.status, command: store.value.command, reloads: run.reloads };
        effects.dispose();
        return outcome;
      }, write);
      expect(result).toEqual({ loading: "loading", status: "error", command: "idle", reloads: 2 });
    });
  }

  test("a background reload during the switch's read is skipped and the switch still saves", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-saved-intelligent");
      const { store, effects } = run;
      const catalog = structuredClone(store.value.resources.plans.value);
      run.plans = () => run.reloads === 1 ? run.hold().then(() => catalog) : Promise.resolve(catalog);
      run.service = (_service, data) => { catalog.plans[0].enabled = data.enabled; };
      const switching = effects.setPlanEnabled(false);
      for (let i = 0; i < 20 && run.reloads === 0; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      const background = await effects.loadPlans();
      const skipped = { returned: background, reloads: run.reloads };
      run.finish(); await switching;
      const outcome = { skipped, calls: run.calls.map(([service]) => service), notice: store.value.notice?.key, enabled: store.value.planDraft.enabled };
      effects.dispose();
      return outcome;
    });
    expect(result).toEqual({ skipped: { returned: null, reloads: 1 }, calls: ["save_plan"], notice: "v4_notice_plan_paused", enabled: false });
  });

  test("the switch changes nothing outside a clean, idle Run on an editable map", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const refusals = {
        edit: (store) => store.dispatch({ type: "set-plan-view", view: "edit" }),
        picker: (store) => store.replace({ ...store.value, workflow: "plans" }),
        dirty: (store) => store.replace({ ...store.value, planDraft: { ...store.value.planDraft, dirty: true } }),
        unsaved: (store) => store.replace({ ...store.value, planDraft: { ...store.value.planDraft, id: null } }),
        pending: (store) => store.replace({ ...store.value, command: "pending" }),
        map:(store) => store.replace({ ...store.value, pageActive: false }),
        working: (store) => store.replace({ ...store.value, activity: "cleaning" }),
      };
      const outcome = {};
      for (const [name, refuse] of Object.entries(refusals)) {
        const run = await window.planEffects("plan-saved-intelligent");
        refuse(run.store);
        // Entering a cleaning state can lazily load the queue controller and
        // patch its readiness after this state change. Let that independent
        // admission work settle before measuring whether the rejected switch
        // itself changed anything.
        if (name === "working") {
          for (let i = 0; i < 100 && run.store.value.queueControllerStatus === "loading"; i++) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          if (run.store.value.queueControllerStatus === "loading") {
            throw new Error("Queue controller did not settle before plan switch assertion");
          }
        }
        const snapshot = ({ workflow, planView, selection, planDraft, command, notice }) =>
          ({ workflow, planView, selection, planDraft, command, notice });
        const before = snapshot(run.store.value);
        await run.effects.setPlanEnabled(false);
        outcome[name] = { unchanged: JSON.stringify(snapshot(run.store.value)) === JSON.stringify(before), calls: run.calls.length, reloads: run.reloads };
        run.effects.dispose();
      }
      return outcome;
    });
    for (const [name, value] of Object.entries(result)) expect(value, name).toEqual({ unchanged: true, calls: 0, reloads: 0 });
    expect(Object.keys(result)).toHaveLength(7);
  });

  // The switch looks enabled after a failed or settling command, so it works then too.
  for (const command of ["failed", "settling"]) {
    test(`the Run switch saves after a ${command} command`, async ({ page }) => {
      await loadPlanEffects(page);
      const result = await page.evaluate(async (command) => {
        const run = await window.planEffects("plan-saved-intelligent");
        run.store.replace({ ...run.store.value, command });
        await run.effects.setPlanEnabled(false);
        const outcome = { calls: run.calls.map(([service, data]) => [service, data.enabled]), command: run.store.value.command };
        run.effects.dispose();
        return outcome;
      }, command);
      expect(result).toEqual({ calls: [["save_plan", false]], command: "idle" });
    });
  }

  for (const context of ["disposed", "robot", "user"]) {
    for (const rejected of [false, true]) {
      test(`a late ${rejected ? "failed" : "successful"} switch after context becomes ${context} changes nothing`, async ({ page }) => {
        await loadPlanEffects(page);
        const result = await page.evaluate(async ({ context, rejected }) => {
          const run = await window.planEffects("plan-saved-intelligent");
          const { store, effects } = run;
          run.service = () => run.hold();
          const switching = effects.setPlanEnabled(false);
          await run.inFlight();
          if (context === "disposed") effects.dispose();
          else effects.sync({ ...run.projection, ...(context === "robot" ? { entryKey: "other-entry", vacuumEntityId: "vacuum.other" } : { userKey: "two" }) });
          await Promise.resolve(); await Promise.resolve();
          const before = store.value;
          if (rejected) run.fail(new Error("Late failure")); else run.finish();
          await switching;
          const after = store.value;
          effects.dispose();
          return { unchanged: after === before, reloads: run.reloads };
        }, { context, rejected });
        expect(result).toEqual({ unchanged: true, reloads: 1 });
      });
    }
  }
});
