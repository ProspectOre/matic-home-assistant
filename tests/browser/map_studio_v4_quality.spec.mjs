import { expect, test } from "@playwright/test";
import { openPlanPicker, openPlanRooms } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";
import { loadQualityModules } from "./map_studio_v4_quality_fixture.mjs";

test("keeps checkbox state attached to its room when selected rows move", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: "Create a plan", exact: true }).click();
  await openPlanRooms(gallery);
  const rows = gallery.getByRole("list", { name: "Rooms", exact: true }).getByRole("listitem");
  await rows.last().getByRole("checkbox").click();
  await expect(rows.first()).toHaveAttribute("data-selected", "true");
  const assertConsistent = async () => {
    expect(await rows.evaluateAll((items) => items.map((item) => ({
      selected: item.dataset.selected === "true",
      checked: item.querySelector("input").checked,
    })).filter((item) => item.selected !== item.checked))).toEqual([]);
  };
  await assertConsistent();
  await rows.last().getByRole("checkbox").click();
  await assertConsistent();
  await rows.first().getByRole("checkbox").click();
  await assertConsistent();
});

for (const [colorScheme, header] of [["light", false], ["dark", false], ["light", true], ["dark", true]]) {
  test(`keeps the ${colorScheme} header readable with ${header ? "host header colors" : "default colors"}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/map-studio-v4-audit");
    const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
    await expect(gallery.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible();
    if (header) await gallery.evaluate((element) => {
      element.style.setProperty("--app-header-background-color", "#075985");
      element.style.setProperty("--app-header-text-color", "#ffffff");
    });
    if (header) await expect(gallery.locator(".app-bar > .ms-btn").first()).toHaveCSS("color", "rgb(255, 255, 255)");
    const ratios = await gallery.locator(".app-bar").evaluate((bar) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      const luminance = (color) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const background = luminance(getComputedStyle(bar).backgroundColor);
      return [...bar.querySelectorAll("h1, button")].map((element) => {
        const foreground = luminance(getComputedStyle(element).color);
        return { name: element.getAttribute("aria-label") || element.textContent.trim(),
          ratio: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) };
      });
    });
    expect(ratios.length).toBeGreaterThan(1);
    for (const result of ratios) expect(result.ratio, result.name).toBeGreaterThanOrEqual(4.5);
  });
}

test("save-plan preserves room IDs and never drops a missing target", async ({ page }) => {
  await loadQualityModules(page);
  const sent = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const rooms = [
      { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" },
      { roomId: "room-no-longer-listed", cleaningMode: "mop", coverageSetting: "standard" },
    ];
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore({
      ...initial, planDraft: { ...initial.planDraft, name: "Exact targets", rooms, dirty: true },
    });
    const calls = [];
    const effects = new EffectController(store, { service: async (...args) => calls.push(args), dispose() {} });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
      robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    try {
      await effects.executeAction("save-plan");
      return calls[0]?.[2]?.rooms.map((room) => room.room);
    } finally { effects.dispose(); }
  });
  expect(sent).toEqual(["room-a", "room-no-longer-listed"]);
});

async function cleanWithRefreshedRooms(page, roomCount) {
  await loadQualityModules(page);
  return page.evaluate(async count => {
    const { EffectController, WorkspaceStore, createGalleryState, withGalleryRoomPreview } = await import("/quality-modules.js");
    const targets = [
      { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" },
      { roomId: "room-b", cleaningMode: "mop", coverageSetting: "standard" },
    ];
    const base = createGalleryState("ready");
    const initial = withGalleryRoomPreview({ ...base, workflow: "rooms", selection: {
      ...base.selection, roomSettings: targets, roomIds: targets.map((room) => room.roomId),
    } });
    const accepted = initial.manualRoomPreview.value.preview;
    const store = new WorkspaceStore(initial);
    const calls = [];
    const effects = new EffectController(store, {
      previewRoomSequence: async () => ({ ...accepted, previewToken: "c".repeat(64),
        rooms: accepted.rooms.slice(0, count), entries: accepted.entries.slice(0, count) }),
      service: async (...args) => calls.push(args), dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
      robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    try {
      await effects.executeAction("clean-rooms");
      return {
        sent: calls.map((call) => call[2].entries.map((entry) => entry.room)),
        notice: store.value.notice?.key,
        accepted: accepted.rooms.map((room) => room.roomId),
        current: store.value.manualRoomPreview.value?.preview.rooms.map((room) => room.roomId),
      };
    } finally { effects.dispose(); }
  }, roomCount);
}

test("clean-rooms sends every valid selected room in order", async ({ page }) => {
  const result = await cleanWithRefreshedRooms(page, 2);
  expect(result.sent).toEqual([["room-a", "room-b"]]);
});

test("clean-rooms does not start a partial sequence when a selected room disappears @safety", async ({ page }) => {
  expect(await cleanWithRefreshedRooms(page, 1)).toEqual({
    sent: [], notice: "v4_notice_room_preview_changed", accepted: ["room-a", "room-b"], current: ["room-a"],
  });
});

test("a new session on the same floor waits for its scene even when pose arrives first @safety", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState, workspacePoseConnection } = await import("/quality-modules.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore(initial);
    const next = { ...initial.resources.entry, mapSessionKey: "c".repeat(64) };
    let releaseScene;
    const connection = workspacePoseConnection();
    const effects = new EffectController(store, {
      catalog: async () => [next],
      scene: () => new Promise(resolve => { releaseScene = () => resolve({ revision: next.mapRevision, floorCoherent: true, scene: { ...initial.resources.scene.value, replacement: true } }); }),
      history: async () => initial.resources.history.value,
      plans: async () => initial.resources.plans.value,
      areas: async () => initial.resources.areas.value,
      dispose() {},
    }, connection);
    try {
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.refreshCatalog(true);
      for (let i = 0; i < 300 && (!releaseScene || !connection.subscribed()); i++) await new Promise(resolve => setTimeout(resolve, 10));
      connection.push({ position: initial.resources.pose.value.position, map_session_key: next.mapSessionKey });
      const paused = { retained: store.value.resources.scene.value === initial.resources.scene.value,
        readOnly: store.value.floor.readOnly, poseReady: store.value.map.exactPose };
      releaseScene();
      for (let i = 0; i < 20 && store.value.floor.readOnly; i++) await new Promise(resolve => setTimeout(resolve, 0));
      return { paused, recovered: { readOnly: store.value.floor.readOnly,
        replaced: store.value.resources.scene.value?.replacement === true } };
    } finally { effects.dispose(); }
  });
  expect(result).toEqual({ paused: { retained: true, readOnly: true, poseReady: true },
    recovered: { readOnly: false, replaced: true } });
});

for (const context of ["disposed", "robot", "user"]) {
  for (const rejected of [false, true]) {
    test(`ignores a late ${rejected ? "failed" : "successful"} plan save after context becomes ${context}`, async ({ page }) => {
      await loadQualityModules(page);
      const result = await page.evaluate(async ({ context, rejected }) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
        const initial = createGalleryState("ready");
        const store = new WorkspaceStore({ ...initial, planDraft: { ...initial.planDraft, dirty: true } });
        let finish;
        const effects = new EffectController(store, {
          catalog: async () => { throw new DOMException("Aborted", "AbortError"); },
          service: () => new Promise((resolve, reject) => { finish = () => rejected ? reject(new Error("Late failure")) : resolve(); }),
          dispose() {},
        });
        const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
        effects.sync(projection);
        const pending = effects.savePlan();
        // The write is in flight once the lazily loaded save reaches the service.
        for (let i = 0; i < 20 && !finish; i++) await new Promise((resolve) => setTimeout(resolve, 0));
        if (context === "disposed") effects.dispose();
        else effects.sync({ ...projection, ...(context === "robot" ? { entryKey: "other-entry", vacuumEntityId: "vacuum.other" } : { userKey: "two" }) });
        await Promise.resolve(); await Promise.resolve();
        store.replace({ ...store.value, command: "idle", notice: null, planDraft: { ...store.value.planDraft, name: "New context draft", dirty: true } });
        const before = JSON.stringify({ command: store.value.command, notice: store.value.notice, draft: store.value.planDraft });
        finish(); await pending;
        const after = JSON.stringify({ command: store.value.command, notice: store.value.notice, draft: store.value.planDraft });
        effects.dispose();
        return before === after;
      }, { context, rejected });
      expect(result).toBe(true);
    });
  }

}

// The writes module loads on the first save. A save owns its mutation from the
// moment it is asked for, so a context change before the module arrives
// cancels it before anything is sent; a hidden page no longer admits it.
for (const context of ["disposed", "robot", "user", "floor", "pagehide"]) {
  test(`drops a plan save whose context becomes ${context} while the writes load`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (context) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, planDraft: { ...initial.planDraft, dirty: true } });
      const calls = [];
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, { catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted, history: aborted, plans: aborted,
        service: async (...args) => { calls.push(args); }, dispose() {} });
      const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
      effects.sync(projection);
      if (context === "floor") {
        // History is lazy; simulate its already-admitted catalog so this test
        // exercises a real floor transition while the write module loads.
        store.replace({ ...store.value, resources: { ...store.value.resources, history: initial.resources.history } });
      }
      const pending = effects.savePlan();
      if (context === "disposed") effects.dispose();
      else if (context === "floor") {
        await effects.selectFloor("saved-1");
        if (store.value.selection.floorId !== "saved-1") throw new Error("floor transition was not admitted");
      }
      else if (context === "pagehide") window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      else effects.sync({ ...projection, ...(context === "robot" ? { entryKey: "other-entry", vacuumEntityId: "vacuum.other" } : { userKey: "two" }) });
      await pending;
      const outcome = { calls: calls.length, command: store.value.command, saving: store.value.notice?.key === "v4_notice_saving" };
      effects.dispose();
      return outcome;
    }, context);
    expect(result).toEqual({ calls: 0, command: "idle", saving: false });
  });
}

// Navigation must invalidate only admitted transitions and only writes that
// have not yet been transmitted. These fixtures keep the history catalog ready.
for (const navigation of ["invalid-floor", "dirty-floor", "invalid-history", "dirty-history", "saved-history", "return-live"]) {
  test(`navigation ${navigation} preserves the correct pending-write ownership`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (navigation) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("ready"), calls = [];
      const store = new WorkspaceStore({ ...initial, planDraft: { ...initial.planDraft, dirty: true } });
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, { catalog: async () => [initial.resources.entry], scene: aborted,
        pose: aborted, history: aborted, plans: async () => initial.resources.plans.value,
        service: async (...args) => { calls.push(args); }, dispose() {} });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
        robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      store.replace({ ...store.value, resources: { ...store.value.resources, history: initial.resources.history },
        ...(navigation.startsWith("dirty") ? { workflow: "draw", draw: { ...store.value.draw, dirty: true } } : {}) });
      const pending = effects.savePlan();
      if (navigation.endsWith("floor")) await effects.selectFloor(navigation === "invalid-floor" ? "missing-floor" : "saved-1");
      else await effects.selectHistory(navigation === "invalid-history" ? "missing-snapshot" : navigation === "return-live" ? null : "saved-one");
      await pending;
      const value = { calls: calls.length, floor: store.value.selection.floorId, historyId: store.value.selection.historyId };
      effects.dispose();
      return value;
    }, navigation);
    if (navigation === "saved-history") expect(result).toEqual({ calls: 0, floor: "saved-1", historyId: "saved-one" });
    else if (navigation === "return-live") expect(result).toEqual({ calls: 0, floor: "current", historyId: null });
    else expect(result).toEqual({ calls: 1, floor: "current", historyId: null });
  });
}

for (const navigation of ["floor", "history"]) {
  test(`a transmitted plan save retains its acknowledgement across a valid ${navigation} change`, async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async (navigation) => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore({ ...initial, planDraft: { ...initial.planDraft, dirty: true } });
    let finish, calls = 0, settled = null;
    const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
    const effects = new EffectController(store, { catalog: async () => [initial.resources.entry], scene: aborted,
      pose: aborted, history: aborted, plans: async () => initial.resources.plans.value,
      service: () => { calls += 1; return new Promise((resolve) => { finish = resolve; }); }, dispose() {} });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
      robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    store.replace({ ...store.value, resources: { ...store.value.resources, history: initial.resources.history } });
    const pending = effects.savePlan((saved) => { settled = saved; });
    for (let i = 0; i < 50 && !finish; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    if (!finish) throw new Error("plan save was not transmitted");
    if (navigation === "floor") await effects.selectFloor("saved-1");
    else await effects.selectHistory("saved-one");
    if (store.value.selection.floorId !== "saved-1") throw new Error("floor transition was not admitted");
    finish(undefined);
    await pending;
    const value = { calls, settled, floor: store.value.selection.floorId };
    effects.dispose();
    return value;
  }, navigation);
  expect(result).toEqual({ calls: 1, settled: true, floor: "saved-1" });
  });
}

test("floor change cancels a plan toggle while its catalog preflight is held", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("ready"), calls = [];
    const store = new WorkspaceStore();
    let finishRead, readSignal, holdRead = false;
    const effects = new EffectController(store, { catalog: async () => [initial.resources.entry],
      scene: async (_url, revision) => ({ revision, floorCoherent: true, scene: initial.resources.scene.value }),
      pose: async () => initial.resources.pose.value, history: async () => initial.resources.history.value,
      plans: (_url, signal) => holdRead ? new Promise((resolve) => { finishRead = resolve; readSignal = signal; }) : Promise.resolve(initial.resources.plans.value),
      service: async (...args) => { calls.push(args); }, dispose() {} });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
      robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    store.replace({ ...store.value, workflow: "plan", planView: "run", planDraft: { ...initial.planDraft, dirty: false },
      resources: { ...store.value.resources, history: initial.resources.history, plans: initial.resources.plans } });
    holdRead = true;
    const pending = effects.setPlanEnabled(false);
    for (let i = 0; i < 50 && !finishRead; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    if (!finishRead) throw new Error("plan preflight did not begin");
    await effects.selectFloor("saved-1");
    if (store.value.selection.floorId !== "saved-1") throw new Error("floor transition was not admitted");
    finishRead(initial.resources.plans.value);
    await pending;
    const value = { calls: calls.length, floor: store.value.selection.floorId, readAborted: readSignal.aborted, command: store.value.command };
    effects.dispose();
    return value;
  });
  expect(result).toEqual({ calls: 0, floor: "saved-1", readAborted: true, command: "idle" });
});

// A plan write gives back its resource once Home Assistant answers, so the
// next plan write can start while the first one reloads the catalog.
for (const [first, second] of [["save", "delete"], ["reset", "reset"]]) {
  test(`a plan ${second} asked for while a ${first} reloads the catalog is sent`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async ({ first, second }) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore({ ...initial, workflow: "plan", planDraft: { ...initial.planDraft, dirty: first === "save" } });
      const calls = [];
      const effects = new EffectController(store, { service: async (_domain, service) => { calls.push(service); }, dispose() {} });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      const reloads = [];
      effects.loadPlans = () => new Promise((resolve) => { reloads.push(() => resolve(null)); });
      const planId = store.value.selection.planId;
      const write = (kind, roomId) => kind === "save" ? effects.savePlan() : kind === "delete" ? effects.deletePlan()
        : effects.executeAction({ id: "reset-room-cadence", planId, roomId, mode: "mop" });
      const writing = write(first, "room-a");
      for (let i = 0; i < 20 && !reloads.length; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      const next = write(second, "room-b");
      for (let i = 0; i < 20 && reloads.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      for (const reload of reloads) reload();
      await Promise.all([writing, next]);
      effects.dispose();
      return calls;
    }, { first, second });
    const services = { save: "save_plan", delete: "delete_plan", reset: "reset_room_cadence" };
    expect(result).toEqual([services[first], services[second]]);
  });
}

test("debounced preferences stay with the user who changed them", async ({ page }) => {
  await loadQualityModules(page);
  await page.clock.install();
  await page.evaluate(async () => {
    const { PreferenceStore } = await import("/quality-modules.js");
    const preferences = new PreferenceStore();
    const initial = preferences.load("first-user");
    preferences.schedule({ ...initial, view: "three" });
    preferences.load("second-user");
  });
  await page.clock.runFor(300);
  const stored = await page.evaluate(() => ({
    first: JSON.parse(localStorage.getItem("matic-map-studio:v4:first-user") || "null"),
    second: localStorage.getItem("matic-map-studio:v4:second-user"),
  }));
  expect(stored.first?.view).toBe("three");
  expect(stored.second).toBeNull();
});

for (const colorScheme of ["light", "dark"]) {
  for (const surface of ["primary", "transition"]) {
    test(`${colorScheme} ${surface} text has readable contrast`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto("/map-studio-v4-review");
      if (surface === "primary") {
        await openPlanPicker(page.locator("matic-map-studio-gallery-v0-4-0"));
        await page.getByRole("button", { name: /^Daily clean/ }).click();
      }
      else await page.getByRole("button", { name: "transition", exact: true }).click();
      const element = page.locator(surface === "primary" ? ".action-bar .ms-btn--primary" : ".map-message");
      await expect(element).toBeVisible();
      const ratios = await element.evaluate((element) => {
        const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d");
        const light = (color) => {
          context.fillStyle = color; context.fillRect(0, 0, 1, 1);
          const c = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
          return c[0] * .2126 + c[1] * .7152 + c[2] * .0722;
        };
        const bg = light(getComputedStyle(element).backgroundColor);
        return [element, ...element.querySelectorAll("strong, span")].map((item) => {
          const fg = light(getComputedStyle(item).color);
          return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
        });
      });
      for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
    });
  }
}

for (const action of ["saveArea", "deleteArea"]) {
  for (const rejected of [false, true]) {
    test(`${action} ignores late ${rejected ? "failure" : "success"} after switching user`, async ({ page }) => {
      await loadQualityModules(page);
      const result = await page.evaluate(async ({ action, rejected }) => {
        const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
        const initial = createGalleryState("draw-saved");
        const store = new WorkspaceStore(initial);
        let finish;
        let writes = 0;
        let reads = 0;
        const effects = new EffectController(store, {
          [action]: () => { writes++; return new Promise((resolve, reject) => {
            finish = () => rejected ? reject(new Error("Late failure")) : resolve("entryway");
          }); },
          areas: async () => { reads++; return initial.resources.areas.value; },
          dispose() {},
        });
        const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
        effects.sync(projection);
        const pending = effects[action]();
        for (let i = 0; i < 20 && !finish; i++) await new Promise((resolve) => setTimeout(resolve, 0));
        await effects[action]();
        effects.sync({ ...projection, userKey: "two" });
        await Promise.resolve(); await Promise.resolve();
        store.replace({ ...store.value, notice: null });
        const before = JSON.stringify(store.value);
        finish(); await pending;
        const unchanged = JSON.stringify(store.value) === before;
        effects.dispose();
        return { unchanged, reads, writes };
      }, { action, rejected });
      expect(result).toEqual({ unchanged: true, reads: 0, writes: 1 });
    });
  }
}

// A delete that would leave a plan empty deletes nothing and names those plans.
test("an area delete refused by its plans names them and keeps the area", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const remove = async (conflict) => {
      const initial = createGalleryState("draw-saved");
      const store = new WorkspaceStore(initial);
      let areaReads = 0;
      const effects = new EffectController(store, {
        deleteArea: async () => conflict,
        areas: async () => { areaReads += 1; return initial.resources.areas.value; },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.deleteArea();
      const outcome = { notice: store.value.notice, areaId: store.value.selection.areaId === initial.selection.areaId, areaReads };
      effects.dispose();
      return outcome;
    };
    return {
      one: await remove({ plans: ["Rug only"] }),
      several: await remove({ plans: ["Rug only", "Spots"] }),
      malformed: await Promise.all([{}, { plans: [] }, { plans: [""] }, { plans: [7] }, null].map(async (body) => (await remove(body)).notice?.key)),
    };
  });
  expect(result.one).toEqual({
    notice: {
      tone: "error",
      key: "v4_notice_area_in_plans_one",
      fallback: "Can't delete this area because it's all that {plans} cleans. Edit or delete that plan first.",
      placeholders: { plans: "\"Rug only\"" },
    },
    areaId: true,
    areaReads: 0,
  });
  expect(result.several.notice).toMatchObject({ key: "v4_notice_area_in_plans", placeholders: { plans: "\"Rug only\" and \"Spots\"" } });
  expect(result.malformed).toEqual(Array(5).fill("v4_notice_area_delete_failed"));
});

// As while a write is pending, a second write asked for while the first one's
// module loads is refused; the first is never cancelled.
test("an area delete asked for while an area save loads is refused", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("draw-saved");
    const store = new WorkspaceStore(initial);
    const writes = [];
    const effects = new EffectController(store, {
      saveArea: async () => { writes.push("save"); return "entryway"; },
      deleteArea: async () => { writes.push("delete"); },
      areas: async () => initial.resources.areas.value,
      dispose() {},
    });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await Promise.all([effects.saveArea(), effects.deleteArea()]);
    const outcome = { writes, notice: store.value.notice?.key };
    effects.dispose();
    return outcome;
  });
  expect(result).toEqual({ writes: ["save"], notice: "v4_notice_area_saved" });
});

for (const scenario of ["draw", "history", "runs"]) {
for (const change of ["user", "robot", "access", "removed"]) {
  test(`clears private ${scenario} state when ${change} changes`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async ({ change, scenario }) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState(scenario);
      const store = new WorkspaceStore(initial);
      const effects = new EffectController(store, { catalog: async () => { throw new DOMException("Aborted", "AbortError"); }, dispose() {} });
      const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
      effects.sync(projection);
      effects.sync({ ...projection, ...(change === "user" ? { userKey: "two" } : change === "robot" ? { entryKey: "other" } : { host: { ...initial.host, ...(change === "removed" ? { robotCount: 0 } : { administrator: false }) } }) });
      const result = { circles: store.value.draw.circles, undo: store.value.draw.undo, areaName: store.value.areaDraft.name, planName: store.value.planDraft.name, rooms: store.value.selection.roomSettings, workflow: store.value.workflow, dataMode: store.value.dataMode, label: store.value.floor.displayName, readOnly: store.value.floor.readOnly, trail: store.value.trail };
      effects.dispose();
      return result;
    }, { change, scenario });
    expect(result).toEqual({ circles: [], undo: [], areaName: "", planName: "", rooms: [], workflow: "none", dataMode: "live", label: "Current floor", readOnly: false, trail: null });
  });
}

}

// Area review steps back to Your areas, and Your areas to the chooser.
test("Back returns from area review to Your areas, then to the task chooser", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await gallery.evaluate(async (element) => {
    const module = await import("/map_studio_v4-review/review.js");
    element.replaceWorkspaceState({ ...module.createGalleryState("ready"), workflow: "areaReview" });
  });
  await gallery.getByRole("button", { name: "Back to Your areas", exact: true }).click();
  await expect(gallery.getByRole("heading", { level: 2, name: "Your areas" })).toBeVisible();
  await spaceTab(gallery, "Home").click();
  await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
});

test("a changed live floor clears drafts and retains the previous map read only @safety", async ({ page }) => {
  await loadQualityModules(page);
  const result = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
    const initial = createGalleryState("draw-saved");
    const store = new WorkspaceStore({ ...initial, precisionOpen: true, dialog: "confirmDeleteArea", fullMap: true });
    const next = { ...initial.resources.entry, selectedFloorOrdinal: 9, mapFloorOrdinal: 9, mapSessionKey: "next-floor" };
    const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
    const effects = new EffectController(store, { catalog: async () => [next], scene: aborted, pose: aborted, history: aborted, plans: aborted, dispose() {} });
    effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
    await effects.refreshCatalog(true);
    const result = { circles: store.value.draw.circles, planName: store.value.planDraft.name, areaName: store.value.areaDraft.name, sceneRetained: store.value.resources.scene.value === initial.resources.scene.value, readOnly: store.value.floor.readOnly, label: store.value.floor.displayName, exactPose: store.value.map.exactPose, rooms: store.value.selection.roomSettings, workflow: store.value.workflow, precisionOpen: store.value.precisionOpen, dialog: store.value.dialog, fullMap: store.value.fullMap };
    effects.dispose();
    return result;
  });
  expect(result).toEqual({ circles: [], planName: "", areaName: "", sceneRetained: true, readOnly: true, label: "House", exactPose: false, rooms: [], workflow: "none", precisionOpen: false, dialog: null, fullMap: false });
});

test("a newly rendered narrow floor selector matches the saved map", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await gallery.evaluate(async (element) => {
    const module = await import("/map_studio_v4-review/review.js");
    const state = module.createGalleryState("history");
    element.replaceWorkspaceState({ ...state, workflow: "none", selection: { ...state.selection, floorId: "saved-1" } });
  });
  await expect(gallery.getByRole("combobox", { name: "Choose floor", exact: true })).toHaveValue("saved-1");
});

for (const outcome of ["success", "failure", "settle-timer"]) {
  test(`floor change invalidates old motion ${outcome}`, async ({ page }) => {
    await loadQualityModules(page);
    await page.clock.install();
    const result = await page.evaluate(async (outcome) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("area-review-new");
      const store = new WorkspaceStore(initial);
      let finish;
      const next = { ...initial.resources.entry, selectedFloorOrdinal: 9, mapFloorOrdinal: 9, mapSessionKey: "next-floor" };
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const reviews = [], previews = [], calls = [];
      const effects = new EffectController(store, {
        catalog: async () => [next], scene: aborted, pose: aborted, history: aborted,
        plans: async () => initial.resources.plans.value,
        areas: async () => initial.resources.areas.value,
        reviewTransientArea: async (_path, area) => {
          reviews.push(area);
          return { areaRef: "r".repeat(43), name: "One-time area" };
        },
        previewRoomSequence: async () => {
          previews.push(true);
          return { entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "p".repeat(64),
            rooms: [], entries: [{ areaId: "one-time-area", name: "One-time area",
              cleaningMode: initial.areaDraft.cleaningMode, coverageSetting: initial.areaDraft.coverageSetting }], blocker: null };
        },
        service: (domain, service) => {
          calls.push([domain, service]);
          return new Promise((resolve, reject) => { finish = () => outcome === "failure" ? reject(new Error("Late failure")) : resolve(); });
        },
        dispose() {},
      });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      const pending = effects.executeAction("clean-area-once");
      for (let i = 0; i < 50 && !finish; i++) await Promise.resolve();
      if (!finish) throw new Error("reviewed one-time clean did not reach its asynchronous service");
      const started = { command: store.value.command, service: calls[0]?.[1] };
      if (outcome === "settle-timer") { finish(); await pending; }
      await effects.refreshCatalog(true);
      store.replace({ ...store.value, command: "starting", notice: { tone: "info", key: "v4_notice_new_floor_action", fallback: "New floor action" } });
      if (outcome !== "settle-timer") { finish(); await pending; }
      window.qualityMotion = { store, effects };
      return { started, reviews: reviews.length, previews: previews.length, serviceCalls: calls.length,
        command: store.value.command, pendingAction: store.value.pendingAction ?? null };
    }, outcome);
    expect(result).toEqual({ started: { command: "starting", service: "clean_room_sequence" },
      reviews: 1, previews: 1, serviceCalls: 1, command: "starting", pendingAction: null });
    await page.clock.fastForward(16000);
    expect(await page.evaluate(() => {
      const { store, effects } = window.qualityMotion;
      const result = { command: store.value.command, key: store.value.notice?.key,
        pendingAction: store.value.pendingAction ?? null };
      effects.dispose(); delete window.qualityMotion;
      return result;
    })).toEqual({ command: "starting", key: "v4_notice_new_floor_action", pendingAction: null });
  });
}

for (const sameOwner of [true, false]) {
  test(`reattached controllers ${sameOwner ? "retain the same owner's" : "clear another owner's"} draft`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (sameOwner) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("draw-saved");
      const store = new WorkspaceStore(initial);
      const backend = () => ({ catalog: async () => { throw new DOMException("Aborted", "AbortError"); }, dispose() {} });
      const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" };
      const first = new EffectController(store, backend());
      first.sync(projection); first.dispose();
      const second = new EffectController(store, backend());
      second.sync({ ...projection, userKey: sameOwner ? "one" : "two" });
      const result = { name: store.value.areaDraft.name, circles: store.value.draw.circles.length };
      second.dispose();
      return { ...result, originalCount: initial.draw.circles.length };
    }, sameOwner);
    expect(result.name).toBe(sameOwner ? "Entryway" : "");
    expect(result.circles).toBe(sameOwner ? result.originalCount : 0);
  });
}

for (const rejected of [false, true]) {
  test(`floor navigation retains a transmitted plan mutation until late ${rejected ? "failure" : "success"}`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (rejected) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("ready");
      const store = new WorkspaceStore(initial);
      let finish, calls = 0;
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, { catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted, history: aborted, plans: aborted,
        service: () => { calls += 1; return new Promise((resolve, reject) => { finish = () => rejected ? reject(new Error("Late failure")) : resolve(); }); }, dispose() {} });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      store.replace({ ...store.value, resources: { ...store.value.resources, history: initial.resources.history } });
      const pending = effects.savePlan();
      for (let i = 0; i < 20 && !finish; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      await effects.selectFloor("saved-1");
      if (store.value.selection.floorId !== "saved-1") throw new Error("floor transition was not admitted");
      const saved = { command: store.value.command, notice: store.value.notice };
      await effects.selectFloor("current");
      if (store.value.selection.floorId !== "current") throw new Error("live floor transition was not admitted");
      const live = { command: store.value.command, notice: store.value.notice };
      finish(); await pending;
      const final = { command: store.value.command, notice: store.value.notice };
      effects.dispose();
      return { saved, live, final, calls };
    }, rejected);
    expect(result.calls).toBe(1);
    expect(result.saved).toMatchObject({ command: "pending", notice: { key: "v4_notice_saving" } });
    expect(result.live).toMatchObject({ command: "pending", notice: { key: "v4_notice_saving" } });
    expect(result.final).toMatchObject({ command: "idle", notice: { key: rejected ? "v4_notice_plan_save_failed" : "v4_notice_plan_saved" } });
  });
}

for (const sameFloor of [true, false]) {
  test(`revalidation preserves drafts until ${sameFloor ? "the same" : "a different"} floor is verified`, async ({ page }) => {
    await loadQualityModules(page);
    const result = await page.evaluate(async (sameFloor) => {
      const { EffectController, WorkspaceStore, createGalleryState } = await import("/quality-modules.js");
      const initial = createGalleryState("draw-saved");
      const store = new WorkspaceStore({ ...initial, areaDraft: { ...initial.areaDraft, name: "Edited outline", dirty: true }, planDraft: { ...initial.planDraft, name: "Edited plan", dirty: true } });
      let entry = { ...initial.resources.entry, mapFloorOrdinal: null, mapFloorCoherent: false };
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, { catalog: async () => [entry], scene: aborted, pose: aborted, history: aborted, plans: aborted, areas: async () => initial.resources.areas.value, dispose() {} });
      effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
      await effects.refreshCatalog(true);
      const unknown = { name: store.value.areaDraft.name, count: store.value.draw.circles.length, available: store.value.map.available };
      entry = sameFloor ? initial.resources.entry : { ...initial.resources.entry, selectedFloorOrdinal: 9, mapFloorOrdinal: 9, mapSessionKey: "new-floor" };
      await effects.refreshCatalog(true);
      if (sameFloor) {
        store.replace({ ...store.value, map: initial.map, coherence: "current" });
        await effects.loadAreas();
      }
      const restored = { name: store.value.areaDraft.name, plan: store.value.planDraft.name, count: store.value.draw.circles.length };
      effects.dispose();
      return { unknown, restored, count: initial.draw.circles.length };
    }, sameFloor);
    expect(result.unknown).toEqual({ name: "Edited outline", count: result.count, available: true });
    expect(result.restored).toEqual(sameFloor ? { name: "Edited outline", plan: "Edited plan", count: result.count } : { name: "", plan: "", count: 0 });
  });
}

test("Escape from the plan editor returns to the picker", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await page.keyboard.press("Escape");
  await expect(gallery.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
});

// Discarding a saved plan's edits returns to its Run
// view; Escape from Run then goes to the picker.
test("discarding plan edits through Escape returns to the plan, then the picker", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
  await gallery.getByRole("textbox", { name: "Plan name" }).fill("Unsaved change");
  await page.keyboard.press("Escape");
  // One title for every draft.
  const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(gallery.getByRole("heading", { name: "Daily clean", level: 2 })).toBeVisible();
  await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveCount(0);
  expect(await gallery.evaluate((element) => {
    const { workflow, planView, planDraft } = element.getWorkspaceSnapshot();
    return { workflow, planView, dirty: planDraft.dirty };
  })).toEqual({ workflow: "plan", planView: "run", dirty: false });
  // Escape is the shell's key: wait for the discard's focus move (a frame
  // later, and WebKit does not focus a clicked button) to land inside it.
  await expect.poll(() => page.evaluate(() => document.activeElement?.localName)).toBe("matic-map-studio-gallery-v0-4-0");
  await page.keyboard.press("Escape");
  await expect(gallery.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
});
