// A plan run's custom areas in Home's list of the running clean
// (PRO-77, docs/queue-changes.md).
import { expect, test } from "@playwright/test";
import { loadGallery, patchState } from "./map_studio_v4_gallery_fixture.mjs";
import { setupEffects } from "./manual_preview_harness.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const recordActions = (page) => page.evaluate(() => {
  window.__queueActions = [];
  document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
});

const change = (queue, name) => queue.getByRole("button", { name: `Change ${name}`, exact: true });

const actions = (page) => page.evaluate(() => window.__queueActions.map(({ scope, ...action }) => action));

test.describe("a plan run's areas in the running clean", () => {
  test("lists what is done, the area being cleaned, then the run's later room and area", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await expect(queue.getByRole("list", { name: "This clean", exact: true }).getByRole("listitem")).toHaveText([
      /Kitchen\s*Done/u,
      /Entryway\s*Cleaning now · Custom area · Vacuum · Optimal/u,
      /Office\s*Vacuum · Quick/u,
      /Hall rug\s*Custom area · Mop/u,
    ]);
    await expect(gallery.getByRole("region", { name: "Robot status and action" })).toContainText("Cleaning Entryway");
    // The robot takes no room into its queue while it cleans an area, so a finished room has no menu.
    await expect(change(queue, "Kitchen")).toHaveCount(0);
    await expect(queue.getByRole("button", { name: "Add a room" })).toHaveCount(0);
  });

  test("a repeated area has a menu for the pass under way and one for its next pass", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const resource = state.resources.queue;
      const queue = resource.value;
      const waiting = { ...queue.steps[0], position: "waiting", cleaningMode: "mop" };
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        queue: { ...resource, value: { ...queue, steps: [...queue.steps, waiting] } } } });
    });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    const passes = change(queue, "Entryway");
    const actions = queue.getByRole("group", { name: "Change Entryway" }).getByRole("button");
    await passes.last().click();
    await expect(passes.first()).toHaveAttribute("aria-expanded", "false");
    await expect(passes.last()).toHaveAttribute("aria-expanded", "true");
    await expect(actions).toHaveText(["Clean next"]);
    await expect(queue.getByRole("combobox")).toHaveCount(0);
    await passes.first().click();
    await expect(actions).toHaveText(["Skip"]);
    // A refused change shows on the pass it came from.
    await patchState(gallery, { notice: { tone: "error", key: "v4_notice_queue_last_area",
      fallback: "Nothing comes after this area. Stop the clean instead.", target: { kind: "area", id: "area-entry" } } });
    const rows = queue.getByRole("listitem").filter({ hasText: "Entryway" });
    await expect(rows.first()).toContainText("Nothing comes after this area.");
    await expect(rows.last()).not.toContainText("Nothing comes after this area.");
  });

  test("offers repeat only for the active area and move only for later steps", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await change(queue, "Entryway").click();
    const current = queue.getByRole("group", { name: "Change Entryway" }).getByRole("button");
    await expect(current).toHaveText(["Skip", "Clean again"]);
    await expect(queue.getByRole("combobox", { name: "Cleaning mode" }).locator("option:checked")).toHaveText("Vacuum");
    await current.first().click();

    await change(queue, "Hall rug").click();
    await expect(queue.locator('[aria-current="step"]')).toContainText("Entryway");
    await expect(current).toHaveCount(0);
    const waiting = queue.getByRole("group", { name: "Change Hall rug" }).getByRole("button");
    await expect(waiting).toHaveText(["Skip", "Clean next"]);
    await waiting.nth(1).click();
    await expect(queue.getByRole("combobox")).toHaveCount(0);

    // A room in a later part is changed like any other room. It is next already.
    await change(queue, "Office").click();
    const later = queue.getByRole("group", { name: "Change Office" }).getByRole("button");
    await expect(later).toHaveText(["Skip"]);
    await later.click();

    expect(await actions(page)).toEqual([
      { id: "change-queue", change: "skip_room", kind: "area", targetId: "area-entry", name: "Entryway" },
      { id: "change-queue", change: "clean_room_next", kind: "area", targetId: "area-rug", name: "Hall rug" },
      { id: "change-queue", change: "skip_room", kind: "room", targetId: "room-c", name: "Office" },
    ]);
  });

  test("advancing the same area retires the focused action", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    const advance = (waiting) => gallery.evaluate((element, add) => {
      const state = element.getWorkspaceSnapshot();
      const resource = state.resources.queue;
      const current = resource.value.steps[0];
      const steps = add ? [current, { ...current, position: "waiting" }] : [current];
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        queue: { ...resource, value: { ...resource.value, steps } } } });
    }, waiting);
    await advance(true);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await change(queue, "Entryway").first().click();
    await queue.getByRole("button", { name: "Skip", exact: true }).focus();
    await advance(false);
    await expect(queue.getByRole("listitem")).toHaveCount(2);
    await page.keyboard.press("Enter");
    expect(await actions(page)).toEqual([]);
  });

  test("Clean again sends the current pass settings even when the original area used different ones", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    await change(gallery, "Entryway").click();
    await gallery.getByRole("combobox", { name: "Cleaning mode" }).selectOption("vacuum_and_mop");
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const resource = state.resources.queue;
      const [first, ...rest] = resource.value.steps;
      const current = { ...first, cleaningMode: "mop", coverageSetting: "quick" };
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        queue: { ...resource, value: { ...resource.value, steps: [current, ...rest] } } } });
    });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    // The changed pass drops the choice made for the old one.
    await expect(queue.getByRole("combobox", { name: "Cleaning mode" })).toHaveValue("mop");
    await queue.getByRole("button", { name: "Clean again" }).click();
    expect(await actions(page)).toMatchObject([{ targetId: "area-entry", cleaningMode: "mop", coverageSetting: "quick" }]);
  });

  test("an unrelated queue update preserves the focused action and its target", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await queue.getByRole("button", { name: "Change Hall rug" }).click();
    const skip = queue.getByRole("button", { name: "Skip", exact: true });
    await skip.focus();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const resource = state.resources.queue;
      const steps = resource.value.steps.filter((step) => step.name !== "Office");
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        queue: { ...resource, value: { ...resource.value, steps } } } });
    });
    await expect(queue.getByRole("listitem")).toHaveCount(3);
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    expect(await actions(page)).toMatchObject([{ targetId: "area-rug", change: "skip_room" }]);
  });

  for (const name of ["Hall rug", "Entryway"]) test(`removing ${name} cannot redirect focused Skip`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await queue.getByRole("button", { name: `Change ${name}` }).click();
    await queue.getByRole("button", { name: "Skip", exact: true }).focus();
    await gallery.evaluate((element, removed) => {
      const state = element.getWorkspaceSnapshot();
      const resource = state.resources.queue;
      const steps = resource.value.steps.filter((step) => step.name !== removed);
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        queue: { ...resource, value: { ...resource.value, steps } } } });
    }, name);
    await expect(queue.getByRole("button", { name: "Skip", exact: true })).toHaveCount(0);
    await page.keyboard.press("Enter");
    expect(await actions(page)).toEqual([]);
    await queue.getByRole("button", { name: "Change Office" }).click();
    await expect(queue.getByRole("button", { name: "Skip", exact: true })).toBeVisible();
  });

  test("changes no row until the change is confirmed", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await recordActions(page);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await change(queue, "Entryway").click();
    await queue.getByRole("group", { name: "Change Entryway" }).getByRole("button", { name: "Skip" }).click();
    await patchState(gallery, { queuePending: true });
    await expect(queue.getByRole("status")).toHaveText("Waiting for the robot to confirm…");
    await expect(queue.getByRole("listitem")).toHaveCount(4);
    await expect(queue.getByRole("button", { name: "Skip" })).toHaveAttribute("aria-disabled", "true");
    await queue.getByRole("button", { name: "Skip" }).click({ force: true });
    expect(await actions(page)).toHaveLength(1);
  });

  test("shows only the status while Smart Stop finishes the area", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await patchState(gallery, {
      smartStop: { runId: "gallery-run", target: "Entryway", kind: "area", phase: "finishing_area" },
    });
    await expect(gallery.getByRole("region", { name: "Robot status and action" })).toContainText("Finishing Entryway");
    await expect(gallery.getByRole("region", { name: "This clean", exact: true })).toHaveCount(0);
  });

  test("offers a plan's areas on a floor with no named rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    const withoutRooms = (element, keepAreas) => {
      const state = element.getWorkspaceSnapshot();
      const { plans, queue } = state.resources;
      const { target, ...lastRun } = state.lastRun;
      element.replaceWorkspaceState({ ...state, lastRun,
        resources: { ...state.resources,
          plans: { ...plans, value: { ...plans.value, rooms: [] } },
          queue: { ...queue, value: { ...queue.value, areas: keepAreas ? queue.value.areas : [], past: [],
            steps: queue.value.steps.filter((step) => keepAreas && step.kind === "area") } } } });
    };
    await gallery.evaluate(withoutRooms, true);
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await expect(queue.getByRole("listitem")).toHaveText([/Entryway/u, /Hall rug/u]);
    await change(queue, "Entryway").click();
    await expect(queue.getByRole("group", { name: "Change Entryway" }).getByRole("button"))
      .toHaveText(["Skip", "Clean again"]);
    // With no room and no area, there is nothing to change.
    await gallery.evaluate(withoutRooms, false);
    await expect(queue).toHaveCount(0);
  });

  test("lists the robot's queue, then the plan's later parts", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-live-queue" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const queue = state.resources.queue.value;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: { ...state.resources.queue,
        value: { ...queue, areas: [{ id: "area-rug", name: "Hall rug", cleaningMode: "mop", coverageSetting: "standard" }],
          steps: [...queue.steps, { kind: "area", id: "area-rug", name: "Hall rug", position: "waiting",
            source: "executor", cleaningMode: "mop", coverageSetting: "standard" }] } } } });
    });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await expect.poll(() => queue.getByRole("listitem").evaluateAll((items) => items.map((item) => item.dataset.queueSource)))
      .toEqual(["robot", "robot", "executor"]);
    await change(queue, "Kitchen").click();
    await expect(queue.getByRole("group", { name: "Change Kitchen" }).getByRole("button"))
      .toHaveText(["Skip", "Clean again"]);
  });

  test("a finished room can be cleaned again, and a room that left the queue says it waits for its result", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-live-queue" });
    await recordActions(page);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const queue = state.resources.queue.value;
      const past = (id, name, confirmed) => ({ kind: "room", id, name, confirmed, cleaningMode: "vacuum", coverageSetting: "quick" });
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: { ...state.resources.queue,
        value: { ...queue, past: [past("room-c", "Office", true), past("room-d", "Bedroom", false)] } } } });
    });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await expect(queue.getByRole("listitem")).toHaveText([
      /Office\s*Done/u, /Bedroom\s*Waiting for its result/u, /Kitchen\s*Cleaning now/u, /Living room/u]);
    await expect(queue.locator("[data-done]")).toHaveCount(1);
    await change(queue, "Office").click();
    await queue.getByRole("group", { name: "Change Office" }).getByRole("button").click();
    expect(await actions(page)).toEqual([{ id: "change-queue", change: "clean_room_again", kind: "room",
      targetId: "room-c", name: "Office", cleaningMode: "vacuum", coverageSetting: "quick" }]);
    // Somewhere the map has no room for, what is done stays.
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const { value } = state.resources.queue;
      element.replaceWorkspaceState({ ...state, currentArea: "Porch", resources: { ...state.resources, queue: { ...state.resources.queue,
        value: { ...value, source: "unavailable", currentRoomId: null, steps: [], past: value.past.filter(({ confirmed }) => confirmed) } } } });
    });
    await expect(queue.getByRole("listitem")).toHaveText([/Office\s*Done/u]);
    await expect(queue).toContainText("Home Assistant can't confirm which rooms are next.");
  });

  test("a refused change shows its reason on its row, not as a notice", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue" });
    await patchState(gallery, { notice: { tone: "error", key: "v4_notice_queue_area_not_queued",
      fallback: "That area isn't waiting in this clean.", target: { kind: "area", id: "area-rug" } } });
    const queue = gallery.getByRole("region", { name: "This clean", exact: true });
    await expect(queue.getByRole("listitem").filter({ hasText: "Hall rug" })).toContainText("That area isn't waiting in this clean.");
    await expect(gallery.locator("[data-notice-slot]")).toHaveCount(0);
    await expect(gallery.locator("[data-notice-toast]")).toBeHidden();
    await expect(gallery.locator('.ms-sr-only[role="alert"]')).toHaveText("That area isn't waiting in this clean.");
    // A clean that is finishing has no list, so the notice says it.
    const { smartStop } = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    const spoken = gallery.locator("[data-notice-slot], [data-notice-toast]").filter({ visible: true });
    await patchState(gallery, { smartStop: { runId: "gallery-run", target: null, kind: "area", phase: "finishing_area" } });
    await expect(queue).toHaveCount(0);
    await expect(spoken).toContainText("That area isn't waiting in this clean.");
    await patchState(gallery, { smartStop });
    await expect(spoken).toHaveCount(0);
    // Without a live map the list is held back, so the notice says it.
    const { map } = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    await patchState(gallery, { map: { ...map, available: false } });
    await expect(queue.getByRole("listitem")).toHaveCount(0);
    await expect(spoken).toContainText("That area isn't waiting in this clean.");
    await patchState(gallery, { map });
    await expect(spoken).toHaveCount(0);
    // A read that names no stop leaves only the notice to say it, once.
    const { resources } = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    await patchState(gallery, { resources: { ...resources, queue: { ...resources.queue,
      value: { ...resources.queue.value, source: "unavailable", steps: [] } } } });
    await expect(spoken).toContainText("That area isn't waiting in this clean.");
    await expect(queue).not.toContainText("That area isn't waiting in this clean.");
    await patchState(gallery, { resources });
    await expect(spoken).toHaveCount(0);
    // Away from Home the list is out of sight, so the notice says it.
    await patchState(gallery, { workflow: "plans" });
    await expect(spoken).toContainText("That area isn't waiting in this clean.");
  });

  test("a refusal that comes with the panel collapsed shows on the map @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-area-queue", narrow: true });
    await expect(gallery.locator(".mobile-sheet")).toHaveAttribute("data-detent", "half");
    await gallery.getByRole("button", { name: "Collapse panel", exact: true }).first().press("Enter");
    await patchState(gallery, { notice: { tone: "error", key: "v4_notice_queue_area_not_queued",
      fallback: "That area isn't waiting in this clean.", target: { kind: "area", id: "area-rug" } } });
    await expect(gallery.locator("[data-notice-toast]")).toContainText("That area isn't waiting in this clean.");
  });
});

const REFUSALS = [
  ["queue_area_running", "v4_notice_queue_area_running", "That area is being cleaned now."],
  ["queue_area_not_queued", "v4_notice_queue_area_not_queued", "That area isn't waiting in this clean."],
  ["queue_area_already_queued", "v4_notice_queue_area_already_queued", "That area is already waiting in this clean."],
  ["queue_room_already_queued", "v4_notice_queue_room_already_queued", "That room is already waiting in this clean."],
  ["queue_last_area", "v4_notice_queue_last_area", "Nothing comes after this area. Stop the clean instead."],
  ["queue_area_starting", "v4_notice_queue_area_starting", "That area is still starting. Try again once the robot is cleaning it."],
];

test("an area change sends the area's ID and says what happened or why it was refused", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async (refusals) => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const state = h.store.value;
    h.store.replace({ ...state, resources: { ...state.resources, queue: {
      status: "ready", problem: null, value: { entryId: state.selection.entryId, runId: "run-a", source: "executor",
        observedAt: 100, currentRoomId: null, areas: [
          { id: "area-rug", name: "Hall rug", cleaningMode: "mop", coverageSetting: "standard" },
        ], steps: [{ kind: "area", id: "area-rug", name: "Hall rug", position: "current", source: "executor",
          cleaningMode: "mop", coverageSetting: "standard" }] },
    } } });
    const snapshot = h.store.value.resources.queue.value;
    h.effectsDependencies.queue = async () => ({...snapshot, observedAt:Date.now()/1000});
    const area = { id: "change-queue", kind: "area", targetId: "area-rug", name: "Hall rug" };
    await h.effects.executeAction({ ...area, change: "skip_room", scope: h.queueScope() });
    const skipped = h.store.value.notice;
    // A name the queue no longer shows sends nothing.
    await h.effects.executeAction({ ...area, name: "Old rug", change: "skip_room", scope: h.queueScope() });
    const notices = [];
    for (const [key] of refusals) {
      h.serviceError = Object.assign(new Error("refused"), { translation_domain: "matic_robot", translation_key: key });
      await h.effects.executeAction({ ...area, change: "clean_room_again", cleaningMode: "vacuum", scope: h.queueScope() });
      notices.push(h.store.value.notice);
    }
    h.effects.dispose();
    return { skipped, notices, calls: h.calls.map(([domain, service, data]) => [domain, service, data]) };
  }, REFUSALS);

  expect(result.skipped).toEqual({ tone: "success", key: "v4_notice_queue_skipped", fallback: "{room} skipped.",
    placeholders: { room: "Hall rug" } });
  expect(result.notices).toEqual(REFUSALS.map(([, key, fallback]) =>
    ({ tone: "error", key, fallback, target: { kind: "area", id: "area-rug" } })));
  expect(result.calls).toEqual([
    ["matic_robot", "skip_room", { room: "area-rug" }],
    ...REFUSALS.map(() => ["matic_robot", "clean_room_again", { room: "area-rug", cleaning_mode: "vacuum" }]),
  ]);
});

test("the panel reads a plan run's areas and sends a change to one", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "typescript",
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
      plans: [], selected_plan: null },
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } } });
  await page.evaluate(() => {
    window.__queueReply = { entry_id: "synthetic-entry", run_id: null, source: "executor",
      current_room_id: null,
      steps: [{ kind: "area", id: "area-rug", name: "Hall rug", position: "current", source: "executor",
        cleaning_mode: "mop", coverage_setting: "standard" }],
      areas: [{ id: "area-rug", name: "Hall rug", cleaning_mode: "mop", coverage_setting: "standard" }] };
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(fixture.panelTag);
  const queue = panel.getByRole("region", { name: "This clean", exact: true });
  await expect(queue.getByRole("list", { name: "This clean", exact: true })).toContainText("Hall rug");
  await queue.getByRole("listitem").getByRole("button", { name: "Change Hall rug" }).click();
  await queue.getByRole("group", { name: "Change Hall rug" }).getByRole("button", { name: "Skip" }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls
    .filter(({ service }) => service === "skip_room").map(({ data }) => data))).toEqual([{ room: "area-rug", queue_revision:"r"+"a".repeat(64) }]);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().notice?.key))
    .toBe("v4_notice_queue_skipped");
});

test("packaged queue keeps per-room drafts and only sends settings on Apply", async ({page}) => {
  const rooms = [{ room_id:"room-a", name:"Kitchen" }, { room_id:"room-b", name:"Living room" }];
  const fixture = await installPanelFixture(page, {moduleSource:"packaged",
    initialPlanCatalog:{ rooms, plans:[], selected_plan:null },
    initialRobotStates: { "vacuum.synthetic": { state:"cleaning", attributes:{matic_entry_id:"synthetic-entry"} } } });
  await page.evaluate(rooms => {
    window.__queueReply = { entry_id:"synthetic-entry",run_id:null,source:"robot",current_room_id:"room-a",
      steps:rooms.map(({room_id, name}, i) => ({kind:"room", id:room_id, name, position:i?"waiting":"current",
        source:"robot",cleaning_mode:i?"mop":"vacuum",coverage_setting:"heavy_duty"})), areas:[] };
    document.body.append(window.__panelFixture.createPanel());
  }, rooms);
  const panel = page.locator(fixture.panelTag);
  const queue = panel.getByRole("region", { name: "This clean", exact: true });
  const choose = name => queue.getByRole("button",{name:"Change "+name}).click();
  await choose("Living room");
  const mode = queue.getByRole("combobox",{name:"Cleaning mode"});
  await expect(mode).toHaveValue("mop");
  await mode.selectOption("vacuum_and_mop");
  await expect(queue.getByRole("listitem").last()).toContainText("Mop");
  await choose("Kitchen");
  await expect(mode).toHaveValue("vacuum");
  await choose("Living room");
  await expect(mode).toHaveValue("vacuum_and_mop");
  const calls = () => page.evaluate(() => window.__panelFixture.serviceCalls);
  expect(await calls()).toEqual([]);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await queue.getByRole("button",{name:"Apply settings"}).click();
  await expect(queue.getByRole("status")).toContainText("Waiting for the robot");
  expect(await calls()).toMatchObject([{service:"clean_room_again", data:{room:"room-b",cleaning_mode:"vacuum_and_mop"}}]);
  await page.evaluate(() => {
    window.__queueReply.steps[1].cleaning_mode="vacuum_and_mop";
    window.__panelFixture.releaseService();
  });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().notice?.key)).toBe("v4_queue_sent");
  await expect(queue.getByRole("listitem").last()).toContainText("Vacuum and mop");
});

for (const skip of [false, true]) for (const outcome of ["success", "rejected", "lost"]) {
  test(`packaged mixed queue ${skip ? "Skip" : "Clean next"} — ${outcome}`, async ({page}) => {
    const fixture = await installPanelFixture(page, {moduleSource:"packaged",
      initialPlanCatalog:{rooms:[{room_id:"office",name:"Hallway"}],plans:[],selected_plan:null},
      initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
    await page.clock.install();
    await page.evaluate(() => {
      const step = (id,name,kind,position) => ({id,name,kind,position,source:"executor",cleaning_mode:"vacuum",coverage_setting:"standard"});
      const steps = [step("entry","Entryway","area","current"),step("office","Hallway","room","waiting"),step("rug","Hall rug","area","waiting")];
      window.__queueReply = {entry_id:"synthetic-entry",run_id:null,source:"executor",current_room_id:null,steps,
        areas:steps.filter(item => item.kind === "area").map(({id,name,cleaning_mode,coverage_setting}) => ({id,name,cleaning_mode,coverage_setting}))};
      document.body.append(window.__panelFixture.createPanel());
    });
    const panel = page.locator(fixture.panelTag);
    const queue = panel.getByRole("region",{name: "This clean", exact: true});
    await queue.getByRole("button",{name:skip ? "Change Hallway" : "Change Hall rug"}).click();
    await page.evaluate(() => window.__panelFixture.deferNextService());
    const next = queue.getByRole("button",{name:skip ? "Skip" : "Clean next"});
    await next.click();
    await expect(queue.getByRole("status")).toContainText("Waiting for the robot");
    await expect(queue.getByRole("status")).toContainText(skip ? "Hallway · Skip" : "Hall rug · Clean next");
    await next.click({force:true});
    const sent = () => page.evaluate(() => window.__panelFixture.serviceCalls);
    expect(await sent()).toMatchObject([{service:skip ? "skip_room" : "clean_room_next",data:{room:skip ? "office" : "rug",queue_revision:"r"+"a".repeat(64)}}]);
    const notice = () => panel.evaluate(el => el.getWorkspaceSnapshot().notice?.key);
    if (outcome === "lost") {
      await page.clock.fastForward(51000);
      await expect.poll(notice).toBe("v4_notice_queue_unconfirmed");
      await expect(queue.getByRole("button",{name:"I checked the queue"})).toBeVisible();
      await expect(next).toBeDisabled();
    }
    if (outcome === "rejected") {
      await page.evaluate(skip => window.__panelFixture.rejectService(0,{translation_domain:"matic_robot",translation_key:skip ? "queue_room_not_queued" : "queue_area_not_queued"}),skip);
      await expect.poll(notice).toBe(skip ? "v4_notice_queue_not_queued" : "v4_notice_queue_area_not_queued");
      await expect(next).toBeEnabled();
      await expect(queue.getByRole("listitem").nth(1)).toContainText("Hallway");
    } else {
      await page.evaluate(skip => {
        const steps = window.__queueReply.steps;
        if (skip) steps.splice(1,1); else [steps[1],steps[2]] = [steps[2],steps[1]];
        window.__panelFixture.releaseService();
      },skip);
      await expect.poll(notice).toBe(skip ? "v4_notice_queue_skipped" : "v4_notice_queue_next");
      await expect(queue.getByRole("listitem").nth(1)).toContainText("Hall rug");
      await expect(queue.getByRole("button",{name:"I checked the queue"})).toHaveCount(0);
    }
    expect(await sent()).toHaveLength(1);
  });
}

test("packaged queue never reconstructs a skipped visit from a stale or partial response", async ({page}) => {
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    initialPlanCatalog:{rooms:[{room_id:"office",name:"Office"},{room_id:"hall",name:"Hallway"}],plans:[],selected_plan:null},
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.clock.install();
  await page.evaluate(() => {
    const steps = ["Office","Hallway"].map((name,i)=>({id:i?"hall":"office",name,kind:"room",source:"robot",
      position:i?"waiting":"current",cleaning_mode:"vacuum",coverage_setting:"standard"}));
    window.__queueReply = {entry_id:"synthetic-entry",run_id:null,source:"robot",current_room_id:"office",areas:[],steps};
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  const queue = panel.getByRole("region",{name: "This clean", exact: true});
  await queue.getByRole("button",{name:"Change Hallway"}).click();
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await queue.getByRole("button",{name:"Skip",exact:true}).click();
  await page.evaluate(() => {
    window.__beforeSkip = structuredClone(window.__queueReply);
    window.__queueReply.steps.pop();
    window.__afterSkip = structuredClone(window.__queueReply);
    window.__panelFixture.releaseService();
  });
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  for (const problem of ["error","partial","stale","unavailable"]) {
    await page.evaluate(p => {
      window.__queueReply = p==="error" ? null : p==="stale" ? {...window.__beforeSkip,observed_at:Date.now()/1000-60}
        : {...window.__afterSkip,source:p==="partial"?"current_room":"unavailable"};
    },problem);
    await page.clock.fastForward(2200);
    await expect(queue).toContainText("Home Assistant can't confirm which rooms are next");
    await expect(queue).not.toContainText("Checking the queue");
    await expect(queue.getByRole("listitem")).toHaveCount(0);
    await expect(queue.getByRole("button")).toHaveCount(0);
    await expect(panel.locator(".now-bar").first()).not.toContainText(/rooms left|100%|rooms done/);
    await page.evaluate(() => window.__queueReply = window.__afterSkip);
    await page.clock.fastForward(2200);
    await expect(queue.getByRole("listitem")).toHaveCount(1);
    await expect(queue.getByRole("listitem")).toContainText("Office");
  }
  await page.evaluate(() => { window.__holdQueue = true; });
  await page.clock.fastForward(2200);
  await expect.poll(() => page.evaluate(() => Boolean(window.__releaseQueue))).toBe(true);
  await page.clock.fastForward(13000);
  await expect(queue).toContainText("Home Assistant can't confirm which rooms are next");
    await expect(queue).not.toContainText("Checking the queue");
  await expect(queue.getByRole("button")).toHaveCount(0);
  await page.evaluate(() => { window.__holdQueue = false; window.__releaseQueue(); });
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toHaveLength(1);
});

test("a late Skip from another run cannot change the current run's notice or repeat the request", async ({page}) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    const run = runId => ({runId, outcome:"running",roomCount:2,completedRoomCount:0});
    h.store.replace({...h.store.value,activity:"cleaning",lastRun:run("before")});
    await h.waitQueueController();
    h.holdService = true;
    const action = {id:"change-queue",change:"skip_room",kind:"room",targetId:"room-a",name:"Kitchen",scope:h.queueScope()};
    const first = h.effects.executeAction(action);
    for(let i=0;i<30 && !h.releaseService;i++) await new Promise(resolve => setTimeout(resolve,1));
    h.store.replace({...h.store.value,lastRun:run("after")});
    await h.effects.executeAction(action);
    h.releaseService();
    await first;
    const {queuePending,notice,resources} = h.store.value;
    h.effects.dispose();
    return [h.calls.length,queuePending,notice?.key ?? null,resources.queue.value?.runId];
  });
  expect(result).toEqual([1,false,null,"after"]);
});
