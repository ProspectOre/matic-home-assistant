import { expect, test } from "@playwright/test";
import { loadQualityModules } from "./map_studio_v4_quality_fixture.mjs";

for (const kind of ["plan", "area"]) {
  test(`a ${kind} delete dialog stays open through a catalog reload, even a failed one, that does not prove the ${kind} gone`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (kind) => {
      const { EffectController, WorkspaceStore, createGalleryState, PLAN_TOOLS_TAG, PLANS_SPACE_TAG, SHELL_TAG } = await import("/quality-modules.js");
      const plan = kind === "plan";
      const initial = createGalleryState(plan ? "plans" : "area-review-rebind");
      const store = new WorkspaceStore(initial);
      let catalog = plan ? initial.resources.plans.value : initial.resources.areas.value;
      const gate = { held: false, release: null, fail: false };
      const read = async () => {
        if (gate.held) await new Promise((resolve) => { gate.release = resolve; });
        if (gate.fail) throw Object.assign(new Error("synthetic offline"), { code: "request-failed" });
        return structuredClone(catalog);
      };
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted,
        history: async () => initial.resources.history.value,
        plans: plan ? read : async () => initial.resources.plans.value,
        areas: plan ? async () => initial.resources.areas.value : read,
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.refreshCatalog(true);
      store.replace({ ...store.value, map: initial.map, coherence: "current" });
      const load = () => plan ? effects.loadPlans({ force: true }) : effects.loadAreas();
      await load();
      if (plan) {
        effects.selectPlan("daily");
        // Delete lives in Edit.
        store.dispatch({ type: "set-plan-view", view: "edit" });
      } else {
        effects.selectArea("entryway");
        store.replace({ ...store.value, workflow: "areaReview" });
      }
      const shell = document.createElement(SHELL_TAG);
      shell.state = store.value;
      store.subscribe((state) => { shell.state = state; });
      document.body.append(shell);
      const dialogName = plan ? "confirmDeletePlan" : "confirmDeleteArea";
      // A plan's Delete is in the heading's More actions; an
      // area's is in the area review.
      const launcher = () => shell.shadowRoot.querySelector(plan ? PLAN_TOOLS_TAG : PLANS_SPACE_TAG)?.shadowRoot
        ?.querySelector(`[data-dialog-launcher="${dialogName}"]`) ?? null;
      const settle = async () => {
        await shell.updateComplete;
        await shell.shadowRoot.querySelector(PLANS_SPACE_TAG)?.updateComplete;
        await new Promise(requestAnimationFrame);
      };
      for (let frame = 0; frame < 200 && !launcher(); frame += 1) await new Promise(requestAnimationFrame);
      store.dispatch({ type: "open-dialog", dialog: dialogName });
      await settle();
      const button = launcher();
      const observe = async () => {
        await settle();
        return {
          dialog: store.value.dialog,
          detail: shell.shadowRoot.querySelector("#dialog-detail")?.textContent.replace(/\s+/gu, " ").trim() ?? null,
          sameButton: Boolean(button?.isConnected) && launcher() === button,
        };
      };
      const opened = await observe();
      gate.held = true;
      const reload = load();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const loading = { status: (plan ? store.value.resources.plans : store.value.resources.areas).status, ...await observe() };
      gate.held = false;
      gate.release();
      await reload;
      const reloaded = await observe();
      gate.fail = true;
      await load();
      gate.fail = false;
      const failedView = await observe();
      const failed = {
        status: (plan ? store.value.resources.plans : store.value.resources.areas).status,
        problem: shell.shadowRoot.querySelector(PLANS_SPACE_TAG)?.shadowRoot?.querySelector(".problem")?.textContent.replace(/\s+/gu, " ").trim() ?? null,
        ...failedView,
      };
      catalog = plan
        ? { ...catalog, plans: catalog.plans.filter((candidate) => candidate.id !== "daily"), selectedPlan: "weekend" }
        : { ...catalog, areas: [], selectedArea: null };
      await load();
      const removed = { dialog: store.value.dialog };
      effects.dispose();
      shell.remove();
      return { opened, loading, reloaded, failed, removed };
    }, kind);
    const detail = kind === "plan"
      ? "Automations that run \"Daily clean\" will stop working, and the robot won't move. Weekend refresh becomes your default plan."
      : "Automations that clean \"Entryway\" will stop working, and the robot won't move. No custom area will be selected.";
    const dialog = kind === "plan" ? "confirmDeletePlan" : "confirmDeleteArea";
    expect(result.opened, "the dialog opens over its Delete button").toEqual({ dialog, detail, sameButton: true });
    expect(result.loading, "while the catalog reloads, the dialog and its Delete button stay").toEqual({ status: "loading", dialog, detail, sameButton: true });
    expect(result.reloaded, "after a reload that still holds the item").toEqual({ dialog, detail, sameButton: true });
    // A failed read proves nothing: the dialog still names the item, and the
    // The view behind it shows the resource problem for plans and saved areas.
    // The heading's More actions stays, so the dialog keeps its launcher.
    expect(result.failed, "after a reload that fails").toEqual(kind === "plan"
      ? { status: "error", problem: "Home Assistant couldn't load rooms and plans.", dialog, detail, sameButton: true }
      : { status: "error", problem: "Home Assistant couldn't load your saved areas.", dialog, detail, sameButton: true });
    expect(result.removed, "a ready catalog without the item closes the dialog").toEqual({ dialog: null });
  });
}

for (const way of ["Escape", "Cancel", "outside"]) {
  test(way === "outside"
    ? "closing a plan delete dialog after a failed reload leaves focus that moved outside the shell alone"
    : `${way} on a plan delete dialog after a failed reload returns focus to More actions`, async ({ page }) => {
    await loadQualityModules(page);
    await page.evaluate(async () => {
      const { EffectController, WorkspaceStore, createGalleryState, PLAN_TOOLS_TAG, PLANS_SPACE_TAG, SHELL_TAG } = await import("/quality-modules.js");
      const initial = createGalleryState("plans");
      const store = new WorkspaceStore(initial);
      const gate = { fail: false };
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, {
        catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted,
        history: async () => initial.resources.history.value,
        plans: async () => {
          if (gate.fail) throw Object.assign(new Error("synthetic offline"), { code: "request-failed" });
          return structuredClone(initial.resources.plans.value);
        },
        areas: async () => initial.resources.areas.value,
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.refreshCatalog(true);
      store.replace({ ...store.value, map: initial.map, coherence: "current" });
      await effects.loadPlans({ force: true });
      effects.selectPlan("daily");
      store.dispatch({ type: "set-plan-view", view: "edit" });
      const shell = document.createElement(SHELL_TAG);
      shell.state = store.value;
      store.subscribe((state) => { shell.state = state; });
      // The host applies the shell's intents, as the real element does.
      shell.addEventListener("matic-workspace-intent", (event) => store.dispatch(event.detail));
      document.body.append(shell);
      const workflow = () => shell.shadowRoot.querySelector(PLANS_SPACE_TAG);
      // Delete is in the heading's More actions.
      const launcher = () => shell.shadowRoot.querySelector(PLAN_TOOLS_TAG)?.shadowRoot?.querySelector('[data-dialog-launcher="confirmDeletePlan"]') ?? null;
      for (let frame = 0; frame < 200 && !launcher(); frame += 1) await new Promise(requestAnimationFrame);
      // Opened as a person does: More actions, then its Delete.
      launcher().click();
      const tools = launcher().getRootNode().host;
      await tools.updateComplete;
      tools.shadowRoot.querySelector('[role="menuitem"]').click();
      await shell.updateComplete;
      gate.fail = true;
      await effects.loadPlans({ force: true });
      await shell.updateComplete;
      await workflow().updateComplete;
      window.__ux0Fix10 = { effects, shell, store };
    });
    const dialog = page.getByRole("dialog");
    await expect(dialog, "the dialog stays over the problem box").toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" }), "the problem box shows behind the dialog").toBeVisible();
    if (way === "outside") {
      // A modal dialog keeps the page behind it inert, so focus moves outside
      // in the frame between the dialog leaving and the hand-off running.
      await page.evaluate(async () => {
        const button = Object.assign(document.createElement("button"), { textContent: "Outside the studio" });
        document.body.prepend(button);
        window.__ux0Fix10.store.dispatch({ type: "dismiss-top-layer" });
        await window.__ux0Fix10.shell.updateComplete;
        button.focus();
      });
    } else if (way === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    // Wait out the hand-off (a render, then an animation frame) before reading focus.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (way === "outside") {
      await expect(page.getByRole("button", { name: "Outside the studio" }), "focus the user moved elsewhere stays there").toBeFocused();
    } else {
      // A failed read proves nothing, so the launcher stays and takes focus back.
      await expect(page.getByRole("button", { name: "More actions" }), "focus returns to the launcher").toBeFocused();
    }
    await page.evaluate(() => { window.__ux0Fix10.effects.dispose(); window.__ux0Fix10.shell.remove(); });
  });
}

test("a catalog a suspended page sets back to idle keeps showing its value and Delete", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { createGalleryState, PLAN_TOOLS_TAG, PLAN_VIEWS_TAG, PLANS_SPACE_TAG, SHELL_TAG } = await import("/quality-modules.js");
    const initial = createGalleryState("plan-saved-intelligent");
    const shell = document.createElement(SHELL_TAG);
    shell.state = { ...initial, planView: "edit", resources: { ...initial.resources, plans: { ...initial.resources.plans, status: "idle" } } };
    document.body.append(shell);
    let view = null;
    for (let frame = 0; frame < 200 && !view; frame += 1) {
      await new Promise(requestAnimationFrame);
      view = shell.shadowRoot.querySelector(PLANS_SPACE_TAG);
    }
    await view?.updateComplete;
    const root = view?.shadowRoot;
    const tools = shell.shadowRoot.querySelector(PLAN_TOOLS_TAG);
    await tools?.updateComplete;
    return {
      loading: root?.querySelector(".loading")?.textContent ?? null,
      edit: Boolean(root?.querySelector(PLAN_VIEWS_TAG)),
      deleteLauncher: Boolean(tools?.shadowRoot?.querySelector('[data-dialog-launcher="confirmDeletePlan"]')),
    };
  });
  expect(result, "only an empty load waits (space-view.ts resource)").toEqual({ loading: null, edit: true, deleteLauncher: true });
});

test("external Area deletion preserves a dirty draft and turns later save into a create", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("draw-saved");
    const editedCircles = [...initial.draw.circles, { x: 2, y: 3, radius: 0.4 }];
    const store = new WorkspaceStore({
      ...initial,
      areaDraft: { ...initial.areaDraft, name: "Edited Entryway", cleaningMode: "mop", dirty: true },
      draw: { ...initial.draw, circles: editedCircles, dirty: true, strokeCount: 4 },
    });
    const writes = [];
    const areas = { ...initial.resources.areas.value, areas: [] };
    let areaReads = 0;
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry],
      scene: async () => ({ floorCoherent: true, revision: initial.resources.entry.mapRevision, scene: initial.resources.scene.value }),
      pose: async () => initial.resources.pose.value,
      history: async () => initial.resources.history.value,
      plans: async () => initial.resources.plans.value,
      areas: async () => { areaReads += 1; return areas; },
      saveArea: async (_url, value) => { writes.push(value); return "replacement-area"; },
      deleteArea: async (_url, id) => writes.push({ deleted: id }),
      dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    await effects.refreshCatalog(true);
    store.replace({ ...store.value, map: initial.map, coherence: "current" });
    await effects.loadAreas();
    const afterConflict = {
      selectedId: store.value.selection.areaId,
      draft: { id: store.value.areaDraft.id, name: store.value.areaDraft.name, cleaningMode: store.value.areaDraft.cleaningMode, dirty: store.value.areaDraft.dirty },
      circles: store.value.draw.circles,
      drawDirty: store.value.draw.dirty,
      notice: store.value.notice,
    };
    await effects.deleteArea();
    const deleteCalls = writes.length;
    await effects.saveArea();
    const save = writes[0];
    effects.dispose();
    return { afterConflict, areaReads, expectedCircles: editedCircles, deleteCalls, save: { areaId: save?.areaId, name: save?.name, circles: save?.circles }, finalId: store.value.areaDraft.id };
  });
  expect(result.afterConflict).toMatchObject({
    selectedId: null,
    draft: { id: null, name: "Edited Entryway", cleaningMode: "mop", dirty: true },
    circles: result.expectedCircles,
    drawDirty: true,
    notice: { tone: "warning", key: "v4_notice_area_removed", fallback: "This saved area was removed elsewhere. Your edits are kept as a new draft; saving will create a new area." },
  });
  expect(result.areaReads).toBeGreaterThan(0);
  expect(result.deleteCalls).toBe(0);
  expect(result.save).toMatchObject({ areaId: null, name: "Edited Entryway" });
  expect(result.save.circles.length).toBeGreaterThan(0);
  expect(result.finalId).toBe("replacement-area");
});

test("external Area deletion still reconciles a clean selection", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("draw-saved");
    const store = new WorkspaceStore({ ...initial, draw: { ...initial.draw, dirty: false, strokeCount: 0 } });
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry],
      scene: async () => ({ floorCoherent: true, revision: initial.resources.entry.mapRevision, scene: initial.resources.scene.value }),
      pose: async () => initial.resources.pose.value,
      history: async () => initial.resources.history.value,
      plans: async () => initial.resources.plans.value,
      areas: async () => ({ ...initial.resources.areas.value, areas: [] }),
      dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    await effects.refreshCatalog(true);
    store.replace({ ...store.value, map: initial.map, coherence: "current" });
    await effects.loadAreas();
    const result = { selectedId: store.value.selection.areaId, name: store.value.areaDraft.name, dirty: store.value.areaDraft.dirty, circles: store.value.draw.circles.length, notice: store.value.notice };
    effects.dispose();
    return result;
  });
  expect(result).toMatchObject({ selectedId: null, name: "", dirty: false, circles: 0 });
});

test("revalidation clears drafts when the verified map session changes at the same floor ordinal @safety", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("draw-saved");
    const store = new WorkspaceStore({ ...initial, areaDraft: { ...initial.areaDraft, name: "Old frame", dirty: true }, planDraft: { ...initial.planDraft, name: "Old plan", dirty: true } });
    let entry = { ...initial.resources.entry, mapFloorOrdinal: null, mapFloorCoherent: false, mapSessionVerified: false, mapSessionKey: null };
    const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
    const effects = new EffectController(store, { catalog: async () => [entry], scene: aborted, pose: aborted, history: aborted, plans: aborted, areas: aborted, dispose() {} });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    const unknown = { name: store.value.areaDraft.name, count: store.value.draw.circles.length };
    entry = { ...initial.resources.entry, mapSessionKey: "b".repeat(64) };
    await effects.refreshCatalog(true);
    const replacement = { name: store.value.areaDraft.name, plan: store.value.planDraft.name, count: store.value.draw.circles.length, rooms: store.value.selection.roomIds, areaId: store.value.selection.areaId };
    effects.dispose();
    return { unknown, replacement, count: initial.draw.circles.length };
  });
  expect(result.unknown).toEqual({ name: "Old frame", count: result.count });
  expect(result.replacement).toEqual({ name: "", plan: "", count: 0, rooms: [], areaId: null });
});

for (const dispose of [false, true]) {
  test(`preserves both owners' rapid preference changes before ${dispose ? "disposal" : "debounce"}`, async ({ page }) => {
    await loadQualityModules(page);
    await page.clock.install();
    await page.evaluate(async (dispose) => {
      const { PreferenceStore } = await import("/quality-modules.js");
      const preferences = new PreferenceStore();
      preferences.schedule({ ...preferences.load("first-user"), view: "three" });
      preferences.schedule({ ...preferences.load("second-user"), quality: "maximum" });
      if (dispose) preferences.dispose();
    }, dispose);
    if (!dispose) await page.clock.runFor(300);
    const stored = await page.evaluate(() => ({
      first: JSON.parse(localStorage.getItem("matic-map-studio:v4:first-user") || "null"),
      second: JSON.parse(localStorage.getItem("matic-map-studio:v4:second-user") || "null"),
    }));
    expect(stored.first?.view).toBe("three");
    expect(stored.second?.quality).toBe("maximum");
  });
}

for (const change of ["user", "robot"]) {
  test(`immediately replaces an aborted forced catalog after ${change} changes`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (change) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      const nextEntry = change === "robot"
        ? { ...initial.resources.entry, entryId: "other", mapSessionKey: "b".repeat(64) }
        : initial.resources.entry;
      let calls = 0;
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, {
        catalog: (signal) => {
          calls += 1;
          if (calls === 1) return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
          return Promise.resolve([nextEntry]);
        }, scene: aborted, pose: aborted, history: aborted, plans: aborted, areas: aborted, dispose() {},
      });
      const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
      effects.sync(projection);
      const first = effects.refreshCatalog(true);
      effects.sync({ ...projection, userKey: change === "user" ? "two" : "one",
        entryKey: nextEntry.entryId,
        vacuumEntityId: change === "robot" ? "vacuum.other" : projection.vacuumEntityId,
        robots: change === "robot" ? [{ entryId: "other", label: "Other robot" }] : projection.robots });
      await first;
      const result = { calls, status: store.value.resources.catalog.status,
        entryId: store.value.resources.entry?.entryId };
      effects.dispose();
      return result;
    }, change);
    expect(result.calls).toBeGreaterThanOrEqual(2);
    expect(result.status).toBe("ready");
    expect(result.entryId).toBe(change === "robot" ? "other" : "synthetic-entry");
  });
}

test("a rejected pose session cannot be resurrected by a same-floor catalog refresh @safety", async ({ page }) => {
  await loadQualityModules(page);
  await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState, workspacePoseConnection } = await import("/quality-modules.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore(initial);
    window.poseRecoveryCatalogs = 0;
    const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
    const connection = workspacePoseConnection();
    const effects = new EffectController(store, {
      catalog: async () => { window.poseRecoveryCatalogs += 1; return [initial.resources.entry]; },
      scene: aborted, history: aborted, plans: aborted, areas: aborted, dispose() {},
    }, connection);
    window.poseRecoveryStore = store;
    window.poseRecoveryEffects = effects;
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    for (let i = 0; i < 300 && !connection.subscribed(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    connection.push({ position: initial.resources.pose.value.position, map_session_key: "d".repeat(64) });
  });
  await expect.poll(() => page.evaluate(() => window.poseRecoveryCatalogs)).toBeGreaterThanOrEqual(2);
  const result = await page.evaluate(() => ({ exactPose: window.poseRecoveryStore.value.map.exactPose, pose: window.poseRecoveryStore.value.resources.pose.value }));
  expect(result).toEqual({ exactPose: false, pose: null });
  await page.evaluate(() => window.poseRecoveryEffects.dispose());
});
