import { expect, test } from "@playwright/test";
import { loadEffectHarness, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("plan view state", () => {
  test("a reload without the open saved plan leaves for Plans and says it was removed", async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState, layerDepth } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("plans");
      const store = new WorkspaceStore(initial);
      const catalog = { deleted: false };
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted,
        history: async () => initial.resources.history.value,
        plans: async () => {
          const value = structuredClone(initial.resources.plans.value);
          return catalog.deleted ? { ...value, plans: value.plans.filter((plan) => plan.id !== "daily" && plan.id !== catalog.deleted) } : value;
        },
        areas: async () => initial.resources.areas.value,
        dispose() {},
      });
      try {
        effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        await effects.refreshCatalog(true);
        store.replace({ ...store.value, map: initial.map, coherence: "current" });
        await effects.loadPlans({ force: true });
        effects.selectPlan("daily");
        const opened = { planView: store.value.planView, id: store.value.planDraft.id };
        catalog.deleted = true;
        await effects.loadPlans({ force: true });
        const run = store.value;
        effects.selectPlan("weekend");
        store.replace({ ...store.value, notice: null });
        store.dispatch({ type: "set-plan-view", view: "edit" });
        const editing = { planView: store.value.planView, id: store.value.planDraft.id };
        catalog.deleted = "weekend";
        await effects.loadPlans({ force: true });
        const edit = store.value;
        const read = (state) => ({ workflow: state.workflow, planView: state.planView, expandedRoom: state.expandedRoom,
          planId: state.selection.planId, id: state.planDraft.id, notice: state.notice?.key, depth: layerDepth(state) });
        return { opened, run: read(run), editing, edit: read(edit) };
      } finally { effects.dispose(); }
    });
    const left = { workflow: "plans", planView: "run", expandedRoom: null, planId: null, id: null,
      notice: "v4_notice_plan_removed", depth: 0 };
    expect(result).toEqual({ opened: { planView: "run", id: "daily" }, run: left,
      editing: { planView: "edit", id: "weekend" }, edit: left });
  });

  test("a dirty plan draft asks before going to Run", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-dirty" });
    const name = gallery.getByRole("textbox", { name: "Plan name" });
    await expect(name).toBeVisible();
    await name.evaluate((input) => input.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-plan-view", view: "run" }, bubbles: true, composed: true,
    })));
    await expect(gallery.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
    const state = await snapshot(page);
    expect({ planView: state.planView, dirty: state.planDraft.dirty }).toEqual({ planView: "edit", dirty: true });
  });

});
