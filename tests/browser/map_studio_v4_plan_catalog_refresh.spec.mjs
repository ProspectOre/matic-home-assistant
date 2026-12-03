import { expect, test } from "@playwright/test";
import { loadEffectHarness } from "./map_studio_v4_spec_support.mjs";

test("plan catalog refresh preserves explicit selection and reconciles a saved new plan", async ({ page }) => {
  await loadEffectHarness(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore(initial);
    let catalog = initial.resources.plans.value;
    const second = { ...catalog.plans[0], id: "second", name: "Evening routine", enabled: false };
    catalog = { ...catalog, plans: [...catalog.plans, second] };
    let writes = 0;
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry],
      history: async () => initial.resources.history.value,
      scene: async () => { throw new DOMException("Aborted", "AbortError"); },
      pose: async () => { throw new DOMException("Aborted", "AbortError"); },
      plans: async () => catalog,
      service: async () => {
        writes += 1;
        catalog = { ...catalog, selectedPlan: "new", plans: [...catalog.plans, { ...second, id: "new", name: "New routine", enabled: true }] };
        return { response: { plan: { id: "new" } } };
      },
      dispose() {},
    });
    try {
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
        entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.refreshCatalog(true);
      for (let i = 0; i < 20 && store.value.resources.plans.status === "loading"; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      store.replace({ ...store.value, coherence: "current", floor: initial.floor, resources: { ...store.value.resources, scene: initial.resources.scene } });
      await effects.loadPlans();
      effects.selectPlan("second");
      await effects.loadPlans();
      const selected = { id: store.value.planDraft.id, name: store.value.planDraft.name };
      effects.selectPlan(null);
      await effects.loadPlans();
      const blank = { id: store.value.planDraft.id, name: store.value.planDraft.name, enabled: store.value.planDraft.enabled };
      store.replace({ ...store.value, coherence: "current", floor: initial.floor, resources: { ...store.value.resources, scene: initial.resources.scene },
        planDraft: { ...store.value.planDraft, name: "New routine", rooms: second.rooms, dirty: true } });
      await effects.savePlan();
      return { selected, blank, savedId: store.value.planDraft.id, dirty: store.value.planDraft.dirty, writes };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ selected: { id: "second", name: "Evening routine" }, blank: { id: null, name: "", enabled: true }, savedId: "new", dirty: false, writes: 1 });
});

for (const boundary of ["service", "catalog"]) {
  test(`late plan save ${boundary} completion preserves navigation and later drafts`, async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async (boundary) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const results = [];
      for (const destination of ["plans", "none", "other-editor"]) {
        const initial = createGalleryState("ready");
        const store = new WorkspaceStore({ ...initial, workflow: "plan", planDraft: { ...initial.planDraft, dirty: true } });
        let finish;
        let start;
        const pending = new Promise((resolve) => { finish = resolve; });
        const started = new Promise((resolve) => { start = resolve; });
        let reading = false;
        const effects = new EffectController(store, { service: async () => { if (boundary === "service") { start(); await pending; } }, dispose() {} });
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92,
          robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
          entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        effects.loadPlans = async () => { reading = true; if (boundary === "catalog") await pending; };
        try {
          const saving = effects.savePlan();
          if (boundary === "catalog") {
            for (let i = 0; i < 20 && !reading; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
            if (!reading) throw new Error("Save did not reach catalog refresh");
          } else {
            await started;
          }
          store.dispatch({ type: "discard-draft" });
          store.dispatch({ type: "open-workflow", workflow: destination === "other-editor" ? "plan" : destination });
          if (destination === "other-editor") store.replace({ ...store.value, planDraft: { ...initial.planDraft, id: "second", name: "Keep later edits", dirty: true } });
          const expected = { workflow: store.value.workflow, draft: store.value.planDraft };
          finish();
          await saving;
          results.push({ expected, actual: { workflow: store.value.workflow, draft: store.value.planDraft } });
        } finally { effects.dispose(); }
      }
      return results;
    }, boundary);
    for (const row of result) expect(row.actual).toEqual(row.expected);
  });
}

test("late plan deletion clears the deleted identity without replacing another workflow", async ({ page }) => {
  await loadEffectHarness(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
    const results = [];
    for (const destination of ["rooms", "none", "plans", "other-editor", "same-editor"]) {
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, workflow: "plan" });
      let finish;
      let start;
      const pending = new Promise((resolve) => { finish = resolve; });
      const started = new Promise((resolve) => { start = resolve; });
      const effects = new EffectController(store, { service: async () => { start(); return pending; }, dispose() {} });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92,
        robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
        entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      effects.loadPlans = async () => {};
      try {
        const deleting = effects.deletePlan();
        await started;
        store.dispatch({ type: "open-workflow", workflow: destination.endsWith("editor") ? "plan" : destination });
        if (destination === "other-editor") store.replace({ ...store.value, selection: { ...store.value.selection, planId: "second" }, planDraft: { ...initial.planDraft, id: "second", name: "Keep later edits", dirty: true } });
        finish();
        await deleting;
        results.push({ destination, workflow: store.value.workflow, id: store.value.planDraft.id, dirty: store.value.planDraft.dirty });
      } finally { effects.dispose(); }
    }
    return results;
  });
  expect(result).toEqual([
    { destination: "rooms", workflow: "rooms", id: null, dirty: false },
    { destination: "none", workflow: "none", id: null, dirty: false },
    { destination: "plans", workflow: "plans", id: null, dirty: false },
    { destination: "other-editor", workflow: "plan", id: "second", dirty: true },
    { destination: "same-editor", workflow: "plans", id: null, dirty: false },
  ]);
});
