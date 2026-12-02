import { expect, test } from "@playwright/test";
import { loadEffectHarness } from "./map_studio_v4_spec_support.mjs";

test("browser Back steps from Edit to Run to the picker, which is the Plans root", async ({ page }) => {
  await loadEffectHarness(page);
  const route = page.url();
  await page.evaluate(async () => {
    const { WorkspaceStore, LayerHistoryController, createGalleryState } = await import("/plan-recovery-test.js");
    const store = new WorkspaceStore(createGalleryState("ready"));
    const layers = new LayerHistoryController(store);
    layers.start();
    store.dispatch({ type: "open-workflow", workflow: "plans" });
    store.dispatch({ type: "select-plan", planId: "daily" });
    store.dispatch({ type: "set-plan-view", view: "edit", roomId: "room-a" });
    window.__planLayers = { store, layers };
  });
  expect(await page.evaluate(() => history.state.maticMapLayer.depth)).toBe(2);
  await page.evaluate(() => history.back());
  await expect.poll(() => page.evaluate(() => window.__planLayers.store.value.planView)).toBe("run");
  expect(await page.evaluate(() => ({ workflow: window.__planLayers.store.value.workflow, depth: history.state.maticMapLayer.depth })))
    .toEqual({ workflow: "plan", depth: 1 });
  await page.evaluate(() => history.back());
  await expect.poll(() => page.evaluate(() => window.__planLayers.store.value.workflow)).toBe("plans");
  // Plans is a space root, so no layer entry is left above it.
  expect(await page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);
  expect(page.url()).toBe(route);
  await page.evaluate(() => window.__planLayers.layers.dispose());
});

for (const refresh of ["delayed", "failed"]) {
  test(`area save acknowledgement permits leaving before ${refresh} catalog refresh`, async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async (refresh) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, workflow: "areaReview",
        areaDraft: { ...initial.areaDraft, id: null, name: "Saved zone", dirty: true },
        draw: { ...initial.draw, circles: [{ x: 1, y: 1, radius: .2 }], dirty: true } });
      let finish;
      const pending = new Promise(resolve => { finish = resolve; });
      let reading = false;
      const effects = new EffectController(store, { saveArea: async () => "saved-zone", dispose() {} });
      effects.loadAreas = async () => {
        reading = true;
        await pending;
        if (refresh === "failed") store.replace({ ...store.value, resources: { ...store.value.resources, areas: { status: "error", value: null, problem: "areas-unavailable" } } });
      };
      try {
        const saving = effects.saveArea();
        for (let i = 0; i < 20 && !reading; i++) await new Promise(resolve => setTimeout(resolve, 0));
        if (!reading) throw new Error("Save did not reach catalog refresh");
        const acknowledged = { notice: store.value.notice.key, areaDirty: store.value.areaDraft.dirty, drawDirty: store.value.draw.dirty, id: store.value.areaDraft.id };
        store.dispatch({ type: "dismiss-top-layer" });
        const left = { workflow: store.value.workflow, dialog: store.value.dialog };
        finish();
        await saving;
        return { acknowledged, left, afterRefresh: { workflow: store.value.workflow, dialog: store.value.dialog } };
      } finally { effects.dispose(); }
    }, refresh);
    expect(result).toEqual({ acknowledged: { notice: "v4_notice_area_saved", areaDirty: false, drawDirty: false, id: "saved-zone" }, left: { workflow: "areas", dialog: null }, afterRefresh: { workflow: "areas", dialog: null } });
  });
}

for (const boundary of ["write", "catalog"]) {
  test(`late area save ${boundary} completion preserves a later area draft`, async ({ page }) => {
    await loadEffectHarness(page);
    const result = await page.evaluate(async (boundary) => {
      const { EffectController, WorkspaceStore, createGalleryState, captureCoordinateEdit } = await import("/plan-recovery-test.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, workflow: "areaReview",
        areaDraft: { ...initial.areaDraft, id: null, name: "First area", dirty: true },
        draw: { ...initial.draw, circles: [{ x: 1, y: 1, radius: .2 }], dirty: true } });
      let finish;
      const pending = new Promise(resolve => { finish = resolve; });
      let reading = false;
      const effects = new EffectController(store, { saveArea: async () => { if (boundary === "write") await pending; return "first"; }, dispose() {} });
      effects.loadAreas = async () => { reading = true; if (boundary === "catalog") await pending; };
      try {
        const saving = effects.saveArea();
        if (boundary === "catalog") {
          for (let i = 0; i < 20 && !reading; i++) await new Promise(resolve => setTimeout(resolve, 0));
          if (!reading) throw new Error("Save did not reach catalog refresh");
        }
        store.dispatch({ type: "discard-draft" });
        store.dispatch({ type: "open-workflow", workflow: "draw" });
        store.dispatch({ type: "patch-area-draft", patch: { name: "Later area" } });
        // This test creates a later, independently admitted drawing state
        // while the earlier save's catalog reconciliation is still pending.
        store.replace({ ...store.value, command: "idle" });
        const coordinateEdit = captureCoordinateEdit(store.value, "paint");
        if (!coordinateEdit) throw new Error("Draw edit was not admitted");
        store.dispatch({ type: "set-draft-circles", circles: [{ x: 2, y: 2, radius: .3 }], coordinateEdit });
        const expected = { draft: store.value.areaDraft, draw: store.value.draw, selection: store.value.selection };
        finish();
        await saving;
        store.dispatch({ type: "dismiss-top-layer" });
        return { expected, actual: { draft: store.value.areaDraft, draw: store.value.draw, selection: store.value.selection }, dialog: store.value.dialog };
      } finally { effects.dispose(); }
    }, boundary);
    expect(result.actual).toEqual(result.expected);
    expect(result.dialog).toBe("discardDraft");
  });
}

test("failed area write keeps the draft and leave confirmation", async ({ page }) => {
  await loadEffectHarness(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore({ ...initial, workflow: "areaReview",
      areaDraft: { ...initial.areaDraft, id: null, name: "Keep this area", dirty: true },
      draw: { ...initial.draw, circles: [{ x: 1, y: 1, radius: .2 }], dirty: true } });
    const effects = new EffectController(store, { saveArea: async () => { throw new Error("Write failed"); }, dispose() {} });
    try {
      await effects.saveArea();
      store.dispatch({ type: "dismiss-top-layer" });
      return { name: store.value.areaDraft.name, areaDirty: store.value.areaDraft.dirty, drawDirty: store.value.draw.dirty, dialog: store.value.dialog, notice: store.value.notice.key };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ name: "Keep this area", areaDirty: true, drawDirty: true, dialog: "discardDraft", notice: "v4_notice_area_save_failed" });
});

test("area save clears an obsolete discard prompt opened while the write was pending", async ({ page }) => {
  await loadEffectHarness(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/plan-recovery-test.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore({ ...initial, workflow: "areaReview",
      areaDraft: { ...initial.areaDraft, id: null, name: "Saved zone", dirty: true },
      draw: { ...initial.draw, circles: [{ x: 1, y: 1, radius: .2 }], dirty: true } });
    let finish;
    const effects = new EffectController(store, { saveArea: () => new Promise(resolve => { finish = resolve; }), dispose() {} });
    effects.loadAreas = async () => {};
    try {
      const saving = effects.saveArea();
      // The write is pending once the lazily loaded save reaches the backend.
      for (let i = 0; i < 20 && !finish; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      store.dispatch({ type: "dismiss-top-layer" });
      const pendingDialog = store.value.dialog;
      finish("saved-zone");
      await saving;
      const savedDialog = store.value.dialog;
      store.dispatch({ type: "dismiss-top-layer" });
      return { pendingDialog, savedDialog, workflow: store.value.workflow, notice: store.value.notice.key };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ pendingDialog: "discardDraft", savedDialog: null, workflow: "areas", notice: "v4_notice_area_saved" });
});
