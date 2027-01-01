// The Clean bar (docs/cleaning.md#one-time-cleaning): Home's ways to start a clean,
// under the Now bar. Clean everything runs the managed room sequence over
// every room on the robot's floor (ruling C-1); Choose rooms opens the
// composer, and Clean an area opens a one-time map drawing.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY = "matic-map-studio-gallery-v0-4-0";
const WIRE = JSON.parse(readFileSync(new URL("./fixtures/backend_wire.json", import.meta.url), "utf8"));
const BUSY = "You can start a new clean when it's done.";
const OFF_FLOOR = "Show the robot's current floor to clean everything.";

// The walkthrough stage frame fills the viewport, as the panel does in HA.
async function stage(page, viewport, hash = "steps=ready") {
  await page.setViewportSize(viewport);
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  const gallery = page.locator(GALLERY);
  // What the panel would execute: the stage has no backend.
  await page.evaluate(() => {
    window.__actions = [];
    document.addEventListener("matic-workspace-action", (event) => window.__actions.push(event.detail.id), { capture: true });
  });
  return gallery;
}

// Replaces the stage's state with `change(state)` merged in.
const patch = (gallery, change, value) => gallery.evaluate((element, [kind, applied]) => {
  const state = element.getWorkspaceSnapshot();
  const next = kind === "host" ? { host: { ...state.host, ...applied } }
    : { ...applied, selection: { ...state.selection, ...applied.selection } };
  element.replaceWorkspaceState({ ...state, ...next });
}, [change, value]);

const bar = (root) => root.getByRole("group", { name: "Ways to clean", exact: true });
const cleanEverything = (root) => bar(root).getByRole("button", { name: "Clean everything", exact: true });
const chooseRooms = (root) => bar(root).getByRole("button", { name: "Choose rooms", exact: true });
const cleanArea = (root) => bar(root).getByRole("button", { name: "Clean an area", exact: true });
const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
const homeReason = (root) => root.locator("matic-map-shell-v4").locator("#home-reason");
const follows = (first, second) => first.evaluate((element, other) =>
  Boolean(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), second);

test("the last clean's ending never replaces the robot's status", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=home-daily-summary");
  const status = nowBar(gallery);
  const lastClean = gallery.locator(".last-clean");
  await expect(lastClean).toContainText("Low battery · 1 of 3 rooms");
  const { runs, ...resources } = await gallery.evaluate(element => element.getWorkspaceSnapshot().resources);
  const [latest] = runs.value.runs;
  const show = (value, lastRun = null, status = "ready") => patch(gallery, "state", { lastRun,
    resources: { ...resources, runs: { ...runs, status, value } } });
  const list = (...listed) => ({ ...runs.value, runs: listed });
  const recorded = { runId: "newer", outcome: "partial", completedRoomCount: 1, roomCount: 3 };
  for (const [text, ...args] of [
    [/Stopped from Home Assistant · 1 of 3 rooms/, list({ ...latest, ending: "stopped" })],
    // Home Assistant's own record of a clean the history does not list yet.
    [/Didn't finish · 1 of 3 rooms done/, list(latest), recorded],
    [/Low battery/, list({ ...latest, id: "newer" }), recorded],
    // It lost its end when Home Assistant restarted, and the robot has cleaned since.
    [/Low battery/, list({ ...latest, id: "since" }, { ...latest, id: "newer", endedAt: null, outcome: "unknown", ending: "unknown" }), recorded],
    // Without the history a later clean can't be ruled out, so the line says whose clean it was.
    [/^\s*Last clean from Home Assistant · Didn't finish · 1 of 3 rooms done/, null, recorded, "error"],
    // The robot's own history couldn't be read, so only Home Assistant's cleans are listed.
    [/^\s*Last clean from Home Assistant · Low battery/, { ...list(latest), robotHistory: false }],
    [/^\s*Last clean from Home Assistant · Didn't finish/, { ...list(latest), robotHistory: false }, recorded],
    [/^\s*Last clean · Couldn't load/, { ...list(), robotHistory: false }],
    // A full list has dropped the recorded clean for being older.
    [/Low battery/, list(...Array.from({ length: 100 }, (_, index) => ({ ...latest, id: `robot-${index}` }))), recorded],
    // Home's first read hasn't started.
    [/^\s*Last clean · Loading…\s*$/, null, null, "idle"],
    // A newer clean without a result hides the older one's.
    [/^\s*Last clean · Loading…\s*$/, list({ ...latest, id: "now", endedAt: null, outcome: "running", ending: "running" }, latest)],
    // One that is over but never got an end or a result says so.
    [/^\s*Last clean · Result not reported/, list({ ...latest, id: "now", endedAt: null, outcome: "unknown", ending: "unknown" }, latest)],
    [/^\s*Last clean · Loading…\s*$/, null, null, "loading"],
    [/None yet/, list()],
  ]) {
    await show(...args);
    await expect(lastClean).toHaveText(text);
    await expect(status.locator(".now-title")).toHaveText("Docked");
    await expect(status).toContainText("92% battery");
    await expect(status.locator(".battery-ring")).toBeVisible();
  }
  // Offline, nothing was read yet, so nothing failed; a read that did fail says so.
  await patch(gallery, "host", { robotConnected: false });
  await show(null, null, "idle");
  await expect(lastClean).toHaveCount(0);
  await show(null, null, "error");
  await expect(lastClean).toHaveText(/Couldn't load/);
});

test("beside a short map the status stays in view while the panel scrolls past the last clean", async ({ page }) => {
  const gallery = await stage(page, { width: 844, height: 390 }, "steps=home-daily-summary");
  await expect(gallery.locator("button.last-clean")).toBeVisible();
  const status = nowBar(gallery);
  const moved = await gallery.locator(".inspector").evaluate((inspector) => {
    inspector.append(Object.assign(document.createElement("div"), { style: "flex: none; block-size: 1000px" }));
    inspector.scrollTop = 400;
    return inspector.scrollTop;
  });
  expect(moved).toBe(400);
  await expect(status).toBeInViewport({ ratio: 1 });
});

test("the idle battery indicator follows the reported charge and clears with missing data", async ({ page }) => {
  const gallery = await stage(page, { width: 1280, height: 800 });
  const status = nowBar(gallery);
  const ring = status.locator(".battery-ring");
  const resources = await gallery.evaluate(element => element.getWorkspaceSnapshot().resources);
  const { runs } = resources;
  await patch(gallery, "state", { resources: { ...resources,
    runs: { ...runs, value: { ...runs.value, runs: [] } } } });
  for (const batteryPercent of [0, 100]) {
    await patch(gallery, "state", { batteryPercent });
    await expect(status).toContainText(`${batteryPercent}% battery`);
    await expect(ring).toHaveAttribute("aria-hidden", "true");
    await expect(ring.locator("circle[stroke-dasharray]")).toHaveAttribute("stroke-dasharray", `${batteryPercent} 100`);
  }
  await patch(gallery, "state", { batteryPercent: null });
  await expect(ring).toHaveCount(0);
  await expect(status).not.toContainText("battery");
});

for (const [label, viewport] of [["phone", { width: 390, height: 844 }], ["wide", { width: 1280, height: 800 }]]) {
  test(`the Clean bar sits under the Now bar with three ways to start (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await stage(page, viewport);
    await expect(bar(gallery)).toBeVisible();
    await expect(bar(gallery).getByRole("button").nth(0)).toHaveText("Clean everything");
    await expect(bar(gallery).getByRole("button").nth(1)).toHaveText("Choose rooms");
    await expect(bar(gallery).getByRole("button").nth(2)).toHaveText("Clean an area");
    for (const button of [cleanEverything(gallery), chooseRooms(gallery), cleanArea(gallery)]) {
      await expect(button).not.toHaveAttribute("aria-disabled", /.*/);
      await expect(button).toHaveClass(/ms-btn/);
    }
    expect(await follows(nowBar(gallery), await bar(gallery).elementHandle())).toBe(true);
    // Shortcuts sit under the bar.
    expect(await follows(bar(gallery), await gallery.getByRole("group", { name: "Shortcuts" }).elementHandle())).toBe(true);
    await expect(gallery.getByRole("heading", { name: "More ways to clean" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: /^Clean rooms/ })).toHaveCount(0);
    await expect(gallery.getByRole("group", { name: "Cleaning choices" })).toHaveCount(0);
    await cleanEverything(gallery).click();
    await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["clean-everything"]);
  });

  test(`Choose rooms opens the composer (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await stage(page, viewport);
    await chooseRooms(gallery).click();
    await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("rooms");
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms", exact: true })).toBeVisible();
    // Cancel returns focus to the button that opened it.
    await gallery.getByRole("button", { name: /^Back to / }).click();
    await expect(chooseRooms(gallery)).toBeFocused();
  });

  test(`Clean an area opens the saved areas, and New area a blank drawing (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await stage(page, viewport);
    await cleanArea(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
    await gallery.getByRole("button", { name: "New area", exact: true }).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Draw an area", exact: true })).toBeVisible();
    await expect.poll(() => gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, origin: state.areaOrigin, areaId: state.areaDraft.id };
    })).toEqual({ workflow: "draw", origin: "home", areaId: null });
    await gallery.getByRole("button", { name: /^Back to / }).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
    await gallery.getByRole("button", { name: /^Back to / }).click();
    await expect(cleanArea(gallery)).toBeFocused();
    expect((await gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow))).toBe("none");
  });
}

test("Repeat needs an explicit robot session even when Last clean has a thumbnail", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 });
  const run = { id: "robot-run", source: "home_assistant", startedAt: "2026-12-01T08:00:00Z",
    endedAt: "2026-12-01T08:30:00Z", planName: null, outcome: "finished", ending: "finished",
    rooms: [{ name: "Kitchen", result: "completed" }], areas: [], trail: null, thumbnail: "robot-run" };
  await patch(gallery, "state", { resources: { ...(await gallery.evaluate((element) => element.getWorkspaceSnapshot().resources)),
    runs: { status: "ready", value: { entryId: "synthetic-entry", mapSessionKey: null, robotHistory: true, runs: [run] }, problem: null } } });
  const repeat = gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: /^Repeat last clean/ });
  await expect(repeat).toHaveCount(0);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    const repeatTarget = { id: "robot-01234567890123456789", endedAt: "2026-12-01T08:30:00Z", rooms: ["Kitchen"] };
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value, repeatTarget } } } });
  });
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Kitchen");
  await expect(repeat).toHaveText(/Repeat last clean\s*Kitchen/);
  await expect(gallery.getByRole("button", { name: /^Last clean/ })).toHaveText(/Finished · 1 of 1 room · Dec\s1/);
  await expect(gallery.locator(".now-title")).toHaveText("Docked");
  await repeat.click();
  await gallery.locator("[data-repeat-option]").first().click();
  await expect.poll(() => page.evaluate(() => window.__actions)).toContain("repeat-clean");
});

test("a cleaning history that failed to load is retried from the last clean's line", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 });
  const resources = await gallery.evaluate((element) => element.getWorkspaceSnapshot().resources);
  await patch(gallery, "state", { resources: { ...resources,
    runs: { ...resources.runs, status: "error", value: null } } });
  const loadHistory = gallery.getByRole("button", { name: /^Last clean · Couldn't load/ });
  await expect(loadHistory).toBeVisible();
  await loadHistory.click();
  await expect.poll(() => page.evaluate(() => window.__actions)).toContain("load-runs");
});

// Every room id of the robot's floor, from the catalog Home Assistant sends.
async function loadEffectHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { toggleRoom } from "./frontend/map-studio-v4/room-selection"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/clean-bar-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

const runCleanEverything = (page, { blocker = null, plansReady = false, defaults, leaveBeforeLoad = false, inspect = false } = {}) => page.evaluate(async ({ blocker, plansReady, defaults, leaveBeforeLoad, inspect }) => {
  const { EffectController, WorkspaceStore, createGalleryState } = await import("/clean-bar-test.js");
  const ready = createGalleryState("ready");
  const catalog = { ...ready.resources.plans.value, cleaningDefaults: defaults ?? ready.resources.plans.value.cleaningDefaults };
  // Idle Home without pinned plans has not read the plan catalog.
  const initial = { ...ready, workflow: "none", homePins: { status: "ready", pins: [] },
    resources: { ...ready.resources, plans: plansReady ? ready.resources.plans : { ...ready.resources.plans, status: "idle", value: null } } };
  const store = new WorkspaceStore(initial);
  const previews = [];
  const calls = [];
  const effects = new EffectController(store, {
    catalog: async () => [initial.resources.entry],
    history: async () => initial.resources.history.value,
    scene: async () => { throw new DOMException("Aborted", "AbortError"); },
    pose: async () => { throw new DOMException("Aborted", "AbortError"); },
    plans: async () => catalog,
    previewRoomSequence: async (_entityId, rooms, override) => {
      previews.push({ rooms, override });
      return {
        entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
        rooms: rooms.map((room) => ({ roomId: room.room, name: room.room, cleaningMode: "vacuum_and_mop", coverageSetting: "standard", cadenceReasons: [] })),
        blocker,
      };
    },
    service: async (domain, service, data) => { calls.push({ domain, service, data }); },
    dispose() {},
  });
  effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "clean-" + plansReady, entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
  try {
    // The room list is read fresh, which needs a current map.
    await effects.refreshCatalog(true);
    const done = inspect
      ? effects.actOnInspectedRoom({ type: "clean-inspected-room", roomId: catalog.rooms[0].roomId })
      : effects.executeAction("clean-everything");
    if (leaveBeforeLoad) {
      store.dispatch({ type: "open-workflow", workflow: "rooms" });
      store.dispatch({ type: "open-workflow", workflow: "none" });
    }
    await done;
    return { roomIds: catalog.rooms.map((room) => room.roomId), previews, calls, notice: store.value.notice?.key ?? null };
  } finally { effects.dispose(); }
}, { blocker, plansReady, defaults, leaveBeforeLoad, inspect });

const startPendingCleanEverything = (page, stage = "preview") => page.evaluate(async (stage) => {
  const { EffectController, WorkspaceStore, createGalleryState } = await import("/clean-bar-test.js");
  const ready = createGalleryState("ready");
  const initial = { ...ready, workflow: "none", homePins: { status: "ready", pins: [] } };
  const store = new WorkspaceStore(initial);
  let resolvePreview;
  let markPreviewStarted;
  let resolvePlans;
  let markPlansStarted;
  const previewStarted = new Promise((resolve) => { markPreviewStarted = resolve; });
  const plansStarted = new Promise((resolve) => { markPlansStarted = resolve; });
  const pendingPreview = new Promise((resolve) => { resolvePreview = resolve; });
  const pendingPlans = new Promise((resolve) => { resolvePlans = resolve; });
  const calls = [];
  let previewSignal;
  const effects = new EffectController(store, {
    catalog: async () => [initial.resources.entry],
    history: async () => initial.resources.history.value,
    scene: async () => { throw new DOMException("Aborted", "AbortError"); },
    pose: async () => { throw new DOMException("Aborted", "AbortError"); },
    plans: async () => {
      if (stage === "plans") {
        markPlansStarted();
        await pendingPlans;
      }
      return initial.resources.plans.value;
    },
    previewRoomSequence: async (_entityId, _rooms, _override, signal) => {
      previewSignal = signal;
      markPreviewStarted();
      return pendingPreview;
    },
    service: async (domain, service, data) => { calls.push({ domain, service, data }); },
    dispose() {},
  });
  effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
  await effects.refreshCatalog(true);
  const done = effects.executeAction("clean-everything");
  if (stage === "plans") await plansStarted;
  else await previewStarted;
  window.__pendingCleanEverything = {
    store, effects, done, calls, signal: () => previewSignal,
    resolvePlans: () => resolvePlans(),
    resolvePreview: () => resolvePreview({
      entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
      rooms: initial.resources.plans.value.rooms.map((room) => ({ roomId: room.roomId, name: room.name, cleaningMode: "vacuum_and_mop", coverageSetting: "standard", cadenceReasons: [] })),
      blocker: null,
    }),
  };
  return true;
}, stage);

test("Select all lets a household leave out one room before starting a clean @mobile", async ({ page }) => {
  const gallery = await stage(page, { width: 320, height: 740 });
  await bar(gallery).getByRole("button", { name: "Choose rooms" }).click();
  const boxes = gallery.getByRole("list", { name: "Rooms to clean" }).getByRole("checkbox");
  await expect(boxes.first()).toBeVisible();
  const count = await boxes.count();
  expect(count).toBeGreaterThan(2);
  const selectAll = gallery.getByRole("button", { name: "Select all", exact: true });
  await selectAll.click();
  await expect(boxes.and(gallery.getByRole("checkbox", { checked: true }))).toHaveCount(count);
  await boxes.first().uncheck();
  await expect(boxes.and(gallery.getByRole("checkbox", { checked: true }))).toHaveCount(count - 1);
  await expect(selectAll).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__actions)).not.toContain("clean-rooms");
});

const runCleanAreaOnce = (page) => page.evaluate(async () => {
  const { EffectController, WorkspaceStore, createGalleryState } = await import("/clean-bar-test.js");
  const ready = createGalleryState("ready");
  const initial = {
    ...ready,
    workflow: "areaReview",
    areaOrigin: "home",
    areaDraftFloorToken: "f".repeat(64),
    resources: { ...ready.resources, areas: {
      status: "ready",
      value: { ...ready.resources.areas.value, floorToken: "f".repeat(64) },
      problem: null,
    } },
    areaDraft: { ...ready.areaDraft, cleaningMode: "mop", coverageSetting: "heavy_duty", smartStop: true },
    draw: { ...ready.draw, circles: [{ x: 1.25, y: 2.5, radius: 0.4 }] },
  };
  const store = new WorkspaceStore(initial);
  const events = [];
  const reviews = [];
  const previews = [];
  const calls = [];
  const effects = new EffectController(store, {
    catalog: async () => [initial.resources.entry],
    history: async () => initial.resources.history.value,
    scene: async () => { throw new DOMException("Aborted", "AbortError"); },
    pose: async () => { throw new DOMException("Aborted", "AbortError"); },
    plans: async () => initial.resources.plans.value,
    reviewTransientArea: async (_path, value) => {
      events.push("review");
      reviews.push(value);
      return { areaRef: "synthetic-transient-area", name: value.name };
    },
    previewRoomSequence: async (_entityId, entries, override) => {
      events.push("preview");
      previews.push({ entries, override });
      return {
        entryId: initial.selection.entryId, floorToken: "f".repeat(64), previewToken: "b".repeat(64),
        rooms: [], entries: [{ kind: "area", areaId: "synthetic-area", name: "One-time area",
          cleaningMode: "mop", coverageSetting: "heavy_duty" }], missionBoundaries: [], blocker: null,
      };
    },
    service: async (domain, service, data) => { events.push("service"); calls.push({ domain, service, data }); },
    dispose() {},
  });
  effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic",
    robots: initial.robots, language: "en", userKey: "test", entryKey: initial.selection.entryId,
    vacuumEntityId: "vacuum.synthetic" });
  try {
    await effects.executeAction("clean-area-once");
    return { events, reviews, previews, calls };
  } finally { effects.dispose(); }
});

test("Clean everything previews then cleans every room on the floor once", async ({ page }) => {
  await loadEffectHarness(page);
  for (const plansReady of [false, true]) {
    const { roomIds, previews, calls, notice } = await runCleanEverything(page, { plansReady });
    expect(roomIds.length).toBeGreaterThan(1);
    // Older catalogs decode to the panel's established vacuum and standard defaults.
    const sent = roomIds.map((room) => ({ room, cleaning_mode: "vacuum", coverage_setting: "standard" }));
    expect(previews).toEqual([{ rooms: sent, override: false }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ domain: "matic_robot", service: "clean_room_sequence" });
    expect(calls[0].data.rooms).toEqual(sent);
    expect(calls[0].data).toMatchObject({ return_to_base: true, use_room_schedule: true, override_room_schedule: false, preview_token: "b".repeat(64) });
    expect(notice).toBeNull();
  }
});

for (const [label, inspect] of [["Clean everything", false], ["the inspected room's Clean action", true]]) {
  test(`leaving and returning Home before preflight retires ${label}`, async ({ page }) => {
    await loadEffectHarness(page);
    const { previews, calls } = await runCleanEverything(page, { plansReady: true, leaveBeforeLoad: true, inspect });
    expect(previews).toEqual([]);
    expect(calls).toEqual([]);
  });
}

test("a pending Home clean stays retired after leaving and returning Home", async ({ page }) => {
  await loadEffectHarness(page);
  await startPendingCleanEverything(page);
  const transitions = await page.evaluate(() => {
    const { store, resolvePreview } = window.__pendingCleanEverything;
    const visited = [];
    store.subscribe((state) => visited.push(state.workflow));
    store.dispatch({ type: "open-workflow", workflow: "rooms" });
    store.dispatch({ type: "open-workflow", workflow: "none" });
    resolvePreview();
    return visited;
  });
  await page.evaluate(() => window.__pendingCleanEverything.done);
  const calls = await page.evaluate(() => window.__pendingCleanEverything.calls);
  expect(transitions.slice(-3)).toEqual(["none", "rooms", "none"]);
  expect(calls).toEqual([]);
  expect(await page.evaluate(() => window.__pendingCleanEverything.signal().aborted)).toBe(true);
});

test("leaving Home during the room catalog read retires its pending clean", async ({ page }) => {
  await loadEffectHarness(page);
  await startPendingCleanEverything(page, "plans");
  const result = await page.evaluate(async () => {
    const { store, resolvePlans, done } = window.__pendingCleanEverything;
    store.dispatch({ type: "open-workflow", workflow: "rooms" });
    store.dispatch({ type: "open-workflow", workflow: "none" });
    resolvePlans();
    await done;
    return window.__pendingCleanEverything.calls;
  });
  expect(result).toEqual([]);
  expect(await page.evaluate(() => window.__pendingCleanEverything.signal())).toBeUndefined();
});

test("a fresh composer uses robot defaults and tab switches keep the selected-room draft", async ({ page }) => {
  await loadEffectHarness(page);
  const settings = await page.evaluate(async () => {
    const { WorkspaceStore, createGalleryState } = await import("/clean-bar-test.js");
    const ready = createGalleryState("ready");
    const plans = ready.resources.plans;
    const defaults = { cleaningMode: "mop", coverageSetting: "heavy_duty" };
    const store = new WorkspaceStore({ ...ready, resources: { ...ready.resources,
      plans: { ...plans, value: { ...plans.value, cleaningDefaults: defaults } } } });
    const read = () => [store.value.selection.cleaningMode, store.value.selection.coverageSetting];
    store.dispatch({ type: "open-workflow", workflow: "rooms" });
    const initial = read();
    const roomId = plans.value.rooms[0].roomId;
    store.dispatch({ type: "transition", selection: { ...store.value.selection,
      roomIds: [roomId], roomSettings: [{ roomId, cleaningMode: "mop", coverageSetting: "heavy_duty" }] } });
    store.dispatch({ type: "set-clean-settings", cleaningMode: "vacuum", coverageSetting: "quick" });
    const edited = { settings: read(), rooms: [...store.value.selection.roomIds],
      roomSettings: store.value.selection.roomSettings.map(({ roomId, cleaningMode, coverageSetting }) => ({ roomId, cleaningMode, coverageSetting })) };
    store.dispatch({ type: "open-space", space: "plans" });
    store.dispatch({ type: "open-space", space: "home" });
    const returned = { settings: read(), rooms: [...store.value.selection.roomIds] };
    store.dispatch({ type: "open-workflow", workflow: "none" });
    store.dispatch({ type: "open-workflow", workflow: "rooms" });
    return { initial, edited, returned, reopened: read(), rooms: store.value.selection.roomIds.length };
  });
  expect(settings).toEqual({
    initial: ["mop", "heavy_duty"],
    edited: { settings: ["vacuum", "quick"], rooms: ["room-a"],
      roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick" }] },
    returned: { settings: ["vacuum", "quick"], rooms: ["room-a"] },
    reopened: ["mop", "heavy_duty"], rooms: 0,
  });
});

test("Clean everything sends this robot's configured defaults to preview and execution", async ({ page }) => {
  await loadEffectHarness(page);
  const defaults = { cleaningMode: "mop", coverageSetting: "heavy_duty" };
  const { roomIds, previews, calls } = await runCleanEverything(page, { defaults });
  const rooms = roomIds.map((room) => ({ room, cleaning_mode: "mop", coverage_setting: "heavy_duty" }));
  expect(previews).toEqual([{ rooms, override: false }]);
  expect(calls).toHaveLength(1);
  expect(calls[0].data.rooms).toEqual(rooms);
});

test("an unsaved custom area is reviewed and previewed before it is cleaned", async ({ page }) => {
  await loadEffectHarness(page);
  const { events, reviews, previews, calls } = await runCleanAreaOnce(page);
  expect(events).toEqual(["review", "preview", "service"]);
  expect(reviews).toEqual([{
    floorToken: "f".repeat(64),
    name: "One-time area",
    circles: [{ x: 1.25, y: 2.5, radius: 0.4 }],
    cleaningMode: "mop",
    coverageSetting: "heavy_duty",
  }]);
  expect(previews).toEqual([{
    entries: [{ area_ref: "synthetic-transient-area", name: "One-time area", cleaning_mode: "mop",
      coverage_setting: "heavy_duty", smart_stop: true }],
    override: false,
  }]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ domain: "matic_robot", service: "clean_room_sequence",
    data: { entries: previews[0].entries, use_room_schedule: false, override_room_schedule: false,
      return_to_base: true, preview_token: "b".repeat(64) } });
});

test("Clean everything that the preview refuses cleans nothing and says why once", async ({ page }) => {
  await loadEffectHarness(page);
  const { previews, calls, notice } = await runCleanEverything(page, { blocker: "plan_rooms_held" });
  expect(previews).toHaveLength(1);
  expect(calls).toEqual([]);
  expect(notice).toBe("v4_notice_clean_everything_blocked");
});

test("Clean everything from the packaged panel with nothing pinned", async ({ page }) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged",
    initialPlanCatalog: { ...WIRE.plans, plans: [] } });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await expect(cleanEverything(panel)).toBeEnabled();
  await expect(cleanEverything(panel)).not.toHaveAttribute("aria-disabled", /.*/);
  await cleanEverything(panel).click();
  const rooms = WIRE.plans.rooms.map((room) => room.room_id);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service }) => service)))
    .toEqual(["clean_room_sequence"]);
  const { roomPreviews, serviceCalls } = await page.evaluate(() => ({
    roomPreviews: window.__panelFixture.roomPreviews,
    serviceCalls: window.__panelFixture.serviceCalls,
  }));
  const sent = rooms.map((room) => ({ room, ...WIRE.plans.cleaning_defaults }));
  expect(roomPreviews).toHaveLength(1);
  expect(roomPreviews[0]).toMatchObject({
    entries: sent,
    use_room_schedule: true,
    override_room_schedule: false,
  });
  expect(serviceCalls).toHaveLength(1);
  expect(serviceCalls[0].data.rooms).toEqual(sent);
  expect(serviceCalls[0].data).toMatchObject({ return_to_base: true, use_room_schedule: true });
});

test("the clean under way takes the Clean bar's place, which is held offline and hidden without access", async ({ page }) => {
  const gallery = await stage(page, { width: 1280, height: 800 }, "steps=cleaning");
  await expect(gallery.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
  await expect(bar(gallery)).toHaveCount(0);
  // The pinned shortcut waits, and says why beside it.
  await expect(homeReason(gallery)).toHaveText(BUSY);
  await expect(gallery.getByRole("button", { name: "Run Daily clean" })).toHaveAccessibleDescription(BUSY);
  // Stop stays one tap away.
  await expect(nowBar(gallery).getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();

  await patch(gallery, "host", { robotConnected: false });
  await expect(gallery.getByRole("heading", { name: "Home", level: 2 })).toBeAttached();
  for (const choice of await bar(gallery).getByRole("button").all()) await expect(choice).toHaveAttribute("aria-disabled", "true");
  await patch(gallery, "host", { robotConnected: true, administrator: false });
  await expect(bar(gallery)).toHaveCount(0);
});

test("Clean everything is held off the robot's floor", async ({ page }) => {
  const gallery = await stage(page, { width: 1280, height: 800 });
  // A saved floor shown on Home: the map isn't the robot's current floor.
  await patch(gallery, "state", { dataMode: "history", selection: { floorId: "saved-floor" } });
  await expect(bar(gallery)).toBeVisible();
  await expect(homeReason(gallery)).toHaveText(OFF_FLOOR);
  await expect(gallery.getByText(OFF_FLOOR)).toHaveCount(1);
  for (const button of [cleanEverything(gallery), chooseRooms(gallery)]) {
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(OFF_FLOOR);
  }
  await cleanEverything(gallery).dispatchEvent("click");
  expect(await page.evaluate(() => window.__actions)).toEqual([]);
  // A limited map leaves the one clean that needs no map, beside a recovery action.
  await patch(gallery, "state", { dataMode: "live", coherence: "degraded", selection: { floorId: "current" } });
  await expect(bar(gallery).getByRole("button")).toHaveText(["Clean everything"]);
  await expect(nowBar(gallery)).toContainText("Map is read-only");
  await expect(gallery.getByRole("button", { name: "Check map again" })).toBeEnabled();
});

for (const [label, viewport] of [["320 px", { width: 320, height: 568 }], ["400% zoom", { width: 320, height: 256 }]]) {
  test(`the Clean bar fits at ${label}`, async ({ page }) => {
    const gallery = await stage(page, viewport);
    const resources = await gallery.evaluate((element) => element.getWorkspaceSnapshot().resources);
    await patch(gallery, "state", {
      optionalUiReady: true,
      resources: { ...resources, runs: { status: "ready", value: {
        entryId: "synthetic-entry", mapSessionKey: "a".repeat(64), robotHistory: true,
        repeatTarget: { id: "robot-01234567890123456789", endedAt: "2026-12-01T08:30:00Z", rooms: ["Kitchen"] },
        runs: [{ id: "recent-run", source: "home_assistant", startedAt: "2026-12-01T08:00:00Z",
          endedAt: "2026-12-01T08:30:00Z", planName: null, outcome: "finished", ending: "finished",
          rooms: [{ name: "Kitchen", result: "completed" }], areas: [], trail: null, thumbnail: "recent-run" }],
      }, problem: null } },
    });
    const repeat = bar(gallery).getByRole("button", { name: /^Repeat last clean/ });
    await expect(repeat).toBeVisible();
    await expect(repeat).toBeEnabled();
    const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
    const sheet = gallery.locator(".mobile-sheet");
    while (await sheet.count() && await sheet.getAttribute("data-detent") !== "full" && await expand.isEnabled()) await expand.press("Enter");
    await bar(gallery).scrollIntoViewIfNeeded();
    const fit = await bar(gallery).evaluate((group) => {
      const box = group.getBoundingClientRect();
      return {
        overflow: group.scrollWidth - group.clientWidth,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        buttons: [...group.querySelectorAll(":scope > button")].map((button) => {
          const own = button.getBoundingClientRect();
          return { clipped: button.scrollWidth - button.clientWidth, start: own.left - box.left, end: box.right - own.right };
        }),
      };
    });
    expect(fit.overflow).toBeLessThanOrEqual(0);
    expect(fit.page).toBeLessThanOrEqual(0);
    for (const button of fit.buttons) {
      expect(button.clipped).toBeLessThanOrEqual(0);
      expect(button.start).toBeGreaterThanOrEqual(-0.5);
      expect(button.end).toBeGreaterThanOrEqual(-0.5);
    }
    await expect(bar(gallery).getByRole("button").nth(0)).toHaveText("Clean everything");
    await expect(bar(gallery).getByRole("button").nth(1)).toHaveText("Choose rooms");
    await expect(bar(gallery).getByRole("button").nth(2)).toHaveText("Clean an area");
  });
}

test("Home fits one shortcut without a redundant heading and keeps the group named", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 });
  const group = gallery.getByRole("group", { name: "Shortcuts", exact: true });
  await expect(group.getByRole("button", { name: "Run Daily clean", exact: true })).toBeVisible();
  await expect(gallery.getByRole("heading", { name: "Shortcuts" })).toHaveCount(0);
  const sheet = gallery.locator('.mobile-sheet[data-detent="half"]');
  await expect.poll(async () => (await sheet.boundingBox())?.height).toBeLessThan(380);
  const body = sheet.locator(".sheet-body");
  expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test("three Home shortcuts clear the navigation bar on a phone", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=home-shortcuts");
  const shortcuts = gallery.locator(".home-shortcuts .saved-row");
  await expect(shortcuts).toHaveCount(3);
  const nav = gallery.getByRole("navigation", { name: "Spaces" });
  await expect.poll(async () => {
    const last = await shortcuts.last().boundingBox();
    return (await nav.boundingBox()).y - last.y - last.height;
  }).toBeGreaterThanOrEqual(7); // half a rem on Home Assistant's 14px root
  // The half-height sheet is just tall enough for three, so nothing is left to scroll.
  expect(await gallery.locator(".sheet-body").evaluate((body) => body.scrollHeight - body.clientHeight)).toBe(0);
  const reorder = gallery.getByRole("button", { name: "Reorder shortcuts" });
  expect((await reorder.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await reorder.press("Enter");
  await expect(gallery.getByRole("button", { name: "Done reordering shortcuts" })).toBeVisible();
});

test("the first Home shortcut is discoverable without scrolling on a landscape phone @mobile", async ({ page }) => {
  const gallery = await stage(page, { width: 844, height: 390 });
  const section = gallery.getByRole("group", { name: "Ways to clean" });
  await expect(section.getByRole("button")).toHaveCount(4);
  const run = gallery.getByRole("button", { name: "Run Daily clean", exact: true });
  await expect(run).toBeInViewport({ ratio: 1 });
  expect(await run.evaluate(button => {
    const box = button.getBoundingClientRect();
    return button.contains(button.getRootNode().elementFromPoint(box.right - 20, box.top + box.height / 2));
  })).toBe(true);
  await run.focus();
  await expect(run).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.__actions)).toContain("run-plan");
});
