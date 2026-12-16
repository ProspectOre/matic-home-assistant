// The Now bar (docs/redesign/structure.md): one place for the robot's status
// and for Pause, Resume and Stop, in the wide inspector, at the top of the
// phone sheet at every detent and as the Full map pill.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { installPanelFixture, openPlanPicker, openPlanRooms } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";
const ACTIVE_HISTORY = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));
const KITCHEN = { id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] };

async function loadGallery(page, scenario, narrow) {
  if (!narrow) await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ tag, scenario, narrow }) => {
    await import("/map_studio_v4-review/review.js");
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = scenario;
    gallery.narrow = narrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
    // What the panel would execute: the gallery has no backend.
    window.__actions = [];
    document.addEventListener("matic-workspace-action", (event) => window.__actions.push(event.detail.id));
  }, { tag: GALLERY_TAG, scenario, narrow });
  return page.locator(GALLERY_TAG);
}

const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);

const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
const stopButton = (root) => nowBar(root).locator("button.ms-btn--danger").first();

for (const narrow of [false, true]) {
  test(`Stop is in the Now bar at peek, half, full and in full map${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, "cleaning", narrow);
    await expect(nowBar(gallery)).toHaveCount(1);
    await expect(nowBar(gallery).locator(".now-title")).toHaveText("Cleaning");
    if (narrow) {
      const sheet = gallery.locator(".mobile-sheet");
      const collapse = gallery.getByRole("button", { name: "Collapse panel", exact: true });
      const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
      while (await collapse.isEnabled()) await collapse.press("Enter");
      for (const detent of ["peek", "half", "full"]) {
        await expect(sheet).toHaveAttribute("data-detent", detent);
        await expect(stopButton(gallery)).toBeVisible();
        await expect(stopButton(gallery)).toHaveClass(/ms-btn--danger/);
        if (detent !== "full") await expand.press("Enter");
      }
    } else {
      await expect(stopButton(gallery)).toBeVisible();
      await expect(stopButton(gallery)).toHaveClass(/ms-btn--danger/);
    }
    // The screen's own primary is never Stop.
    await expect(gallery.locator(".action-bar").getByRole("button", { name: /Stop/ })).toHaveCount(0);
    await gallery.getByRole("button", { name: "Full map", exact: true }).click();
    await expect(nowBar(gallery)).toHaveCount(1);
    await expect(nowBar(gallery).getByRole("button")).toHaveText(["Pause", "Stop", "Exit full map"]);
    await stopButton(gallery).click();
    await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["stop"]);
    await expect(gallery.getByRole("button", { name: "Exit full map", exact: true })).toBeVisible();
  });
}

test("Pause and Stop wrap together, so Stop never sits alone under the status @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "cleaning", true);
  // The phone sheet at the full viewport width, as on a phone.
  await gallery.evaluate((element) => Object.assign(element.shadowRoot.querySelector(".stage").style, { blockSize: "100vh", minBlockSize: "0", maxInlineSize: "none" }));
  await expect(gallery.locator(".mobile-sheet")).toBeVisible();
  const sweep = async (pair) => {
    await expect(nowBar(gallery).getByRole("button")).toHaveText(pair);
    // Phone widths, since where the row breaks depends on the width left beside the status.
    for (let width = 320; width <= 480; width += 8) {
      await page.setViewportSize({ width, height: 844 });
      const { bar, inner, a, b } = await nowBar(gallery).evaluate((element) => {
        const [first, second] = [...element.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
        const style = getComputedStyle(element);
        return { bar: element.getBoundingClientRect().toJSON(), a: first.toJSON(), b: second.toJSON(),
          inner: element.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd) };
      });
      const where = `${pair[0]} + ${pair[1]} at ${width}px`;
      // Both stay whole inside the bar.
      for (const box of [a, b]) expect(box.x >= bar.x && box.x + box.width <= bar.x + bar.width + 0.5, where).toBe(true);
      // Together on one row when they fit there; stacked only when the pair alone is wider than the bar.
      if (a.width + b.width + 8 <= inner) expect(a.y, where).toBe(b.y);
    }
  };
  await sweep(["Pause", "Stop"]);
  // Smart Stop's longer label beside Pause.
  await patchState(gallery, { currentArea: "Kitchen", lastRun: { runId: "run-123", outcome: "running", roomCount: 3, completedRoomCount: 0,
    smartStopEnabled: true, target: { kind: "room", id: "room-kitchen", name: "Kitchen" } } });
  await sweep(["Pause", "Finish after this room"]);
});

test("Choose rooms keeps its own action while cleaning", async ({ page }) => {
  const gallery = await loadGallery(page, "rooms-ready", false);
  const selection = await gallery.evaluate((element) => element.getWorkspaceSnapshot().selection);
  await patchState(gallery, { activity: "cleaning", selection: { ...selection, roomIds: selection.roomIds.slice(0, 2), roomSettings: selection.roomSettings.slice(0, 2) } });
  const primary = gallery.locator(".action-bar").getByRole("button", { name: "Clean 2 rooms", exact: true });
  await expect(primary).toHaveAttribute("aria-disabled", "true");
  await expect(primary).toHaveAccessibleDescription("Can't change rooms until the robot finishes or stops.");
  await expect(stopButton(gallery)).toBeEnabled();
});

test("the Now bar stays live on a saved map", async ({ page }) => {
  const gallery = await loadGallery(page, "history", false);
  await expect(nowBar(gallery).locator(".now-title")).toHaveText("Saved map");
  await expect(nowBar(gallery).getByRole("button")).toHaveCount(0);
  await patchState(gallery, { activity: "cleaning" });
  await expect(nowBar(gallery).locator(".now-title")).toHaveText("Cleaning");
  await stopButton(gallery).click();
  await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["stop"]);
});

for (const scenario of ["access", "robot-offline"]) {
  test(`someone without access sees no actions and one reason: ${scenario}`, async ({ page }) => {
    const gallery = await loadGallery(page, scenario, false);
    await patchState(gallery, { activity: "cleaning" });
    const reason = scenario === "access" ? "Ask a Home Assistant administrator to open this map." : "Showing the last map. Check power and Wi-Fi.";
    await expect(nowBar(gallery).locator(".now-title")).toHaveText(scenario === "access" ? "Administrator access required" : "Robot offline");
    await expect(nowBar(gallery).getByRole("button")).toHaveCount(0);
    await expect(gallery.getByText(reason, { exact: true })).toHaveCount(1);
    await expect(gallery.locator(".action-bar").getByRole("button")).toHaveCount(0);
  });
}

async function openPanel(page, states = {}, initialPlanCatalog = undefined) {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: [KITCHEN], initialPlanCatalog, initialRobotStates: {
    "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
    "sensor.synthetic_current_room": { state: "Kitchen", attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
    ...states,
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  return page.locator(fixture.panelTag);
}

// Change entity states the way Home Assistant does: a new states object.
const setStates = (page, change) => page.evaluate((change) => {
  const panel = document.querySelector(window.__panelFixture.panelTag);
  const states = structuredClone(panel.hass.states);
  if (change.vacuum) {
    states["vacuum.synthetic"].state = change.vacuum;
    states["vacuum.synthetic"].last_reported = new Date().toISOString();
  }
  if (change.run) Object.assign(states["sensor.synthetic_cleaning_history"].attributes.run, change.run);
  panel.hass = { ...panel.hass, states };
}, change);

const motionCalls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls
  .filter(({ domain }) => domain === "vacuum" || domain === "matic_robot")
  .map(({ domain, service, data, target }) => ({ domain, service, data, target })));

test("Pause calls vacuum.pause and then offers Resume", async ({ page }) => {
  const panel = await openPanel(page);
  await expect(nowBar(panel).getByRole("button")).toHaveText(["Pause", "Stop"]);
  await nowBar(panel).getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(() => motionCalls(page)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: { entity_id: "vacuum.synthetic" } },
  ]);
  await setStates(page, { vacuum: "paused" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Paused in Kitchen");
  await expect(nowBar(panel).getByRole("button")).toHaveText(["Resume", "Stop"]);
});

test("pausing a plan run keeps the plan", async ({ page }) => {
  const panel = await openPanel(page, {
    "sensor.synthetic_cleaning_history": { state: "ready", attributes: structuredClone(ACTIVE_HISTORY) },
  });
  const runId = () => panel.evaluate((element) => element.getWorkspaceSnapshot().lastRun?.runId ?? null);
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Cleaning");
  await nowBar(panel).getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(async () => (await motionCalls(page)).length).toBe(1);
  // A paused part holds: the run stays running and its rooms stay its own.
  await setStates(page, { vacuum: "paused" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Paused in Kitchen");
  await nowBar(panel).getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(() => motionCalls(page)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: { entity_id: "vacuum.synthetic" } },
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: { entity_id: "vacuum.synthetic" } },
  ]);
  expect(await runId()).toBe("partial-1");
  // The hold outlasted the plan's completion timeout and Home Assistant
  // ended the run while the robot still reports paused.
  await setStates(page, { vacuum: "paused", run: { outcome: "failed", completed_room_count: 1 } });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Last run did not finish");
  await expect(nowBar(panel).getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await expect(stopButton(panel)).toBeVisible();
});

test("Resume works on a saved map, as Pause does", async ({ page }) => {
  const gallery = await loadGallery(page, "history", false);
  await patchState(gallery, { activity: "paused" });
  const resume = nowBar(gallery).getByRole("button", { name: "Resume", exact: true });
  await expect(resume).not.toHaveAttribute("aria-disabled", "true");
  await resume.click();
  await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["resume"]);
});

test("Open this run in Full map leaves Full map for the run", async ({ page }) => {
  const gallery = await loadGallery(page, "full-map", false);
  await patchState(gallery, { activity: "docked", lastRun: { runId: "gallery-run", outcome: "partial", completedRoomCount: 1, roomCount: 3 } });
  await nowBar(gallery).getByRole("button", { name: "Open this run", exact: true }).click();
  await expect.poll(() => gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return { fullMap: state.fullMap, runId: state.selection.runId };
  })).toEqual({ fullMap: false, runId: "gallery-run" });
});

test("Discard from Open this run lands on the run", async ({ page }) => {
  const gallery = await loadGallery(page, "ready", false);
  const send = (detail) => gallery.locator("matic-map-shell-v4").evaluate((shell, sent) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail: sent, bubbles: true, composed: true })), detail);
  await send({ type: "open-workflow", workflow: "areas" });
  await send({ type: "open-workflow", workflow: "draw" });
  await send({ type: "patch-area-draft", patch: { name: "Hall" } });
  await patchState(gallery, { activity: "docked", lastRun: { runId: "gallery-run", outcome: "partial", completedRoomCount: 1, roomCount: 3 } });
  await nowBar(gallery).getByRole("button", { name: "Open this run", exact: true }).click();
  await gallery.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return { workflow: state.workflow, dialog: state.dialog, runId: state.selection.runId };
  })).toEqual({ workflow: "runs", dialog: null, runId: "gallery-run" });
});

test("Open this run from robot settings focuses the run's place, not the robot's name", async ({ page }) => {
  const gallery = await loadGallery(page, "ready", false);
  await patchState(gallery, { activity: "docked", lastRun: { runId: "gallery-run", outcome: "partial", completedRoomCount: 1, roomCount: 3 } });
  await gallery.locator(".robot-name").click();
  await expect(gallery.getByRole("heading", { level: 2, name: "Robot", exact: true })).toBeVisible();
  await nowBar(gallery).getByRole("button", { name: "Open this run", exact: true }).click();
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("runs");
  await expect(gallery.locator(".robot-name")).not.toBeFocused();
  await expect(gallery.getByRole("heading", { level: 2, name: "Activity", exact: true })).toBeFocused();
});

test("a disabled button gives the status and its detail as the reason", async ({ page }) => {
  const gallery = await loadGallery(page, "cleaning", false);
  // A Pause in flight keeps its button, disabled, until the robot reports paused.
  await patchState(gallery, { command: "starting" });
  const pause = nowBar(gallery).getByRole("button", { name: "Pause", exact: true });
  await expect(pause).toHaveAttribute("aria-disabled", "true");
  const title = await nowBar(gallery).locator(".now-title").textContent();
  const detail = await nowBar(gallery).locator(".now-detail").textContent();
  expect(detail.trim()).not.toBe("");
  await expect(pause).toHaveAccessibleDescription(`${title.trim()} ${detail.trim()}`);
});

test("a save while the robot cleans leaves Stop one tap away", async ({ page }) => {
  const panel = await openPanel(page, {}, {
    rooms: [
      { room_id: "room-kitchen", name: "Kitchen", boundary: [[0, 0], [6, 0], [6, 5], [0, 5]] },
      { room_id: "room-hall", name: "Hall", boundary: [[6, 0], [9, 0], [9, 5], [6, 5]] },
    ],
    selected_plan: "daily",
    plans: [{
      id: "daily", name: "Daily", enabled: true, run_behavior: "ordered",
      rooms: [
        { room_id: "room-kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" },
        { room_id: "room-hall", cleaning_mode: "vacuum", coverage_setting: "standard" },
      ],
      room_order: ["room-kitchen", "room-hall"], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
    }],
  });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Cleaning");
  await openPlanPicker(panel);
  await panel.getByRole("button", { name: /^Daily/ }).click();
  await panel.locator("matic-map-shell-v4").first().evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
    detail: { type: "set-plan-view", view: "edit" }, bubbles: true, composed: true,
  })));
  await openPlanRooms(panel);
  await panel.getByRole("list", { name: "Rooms", exact: true }).getByRole("checkbox").first().uncheck();
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("pending");
  await expect(nowBar(panel).getByRole("button", { name: "Pause", exact: true })).not.toHaveAttribute("aria-disabled", "true");
  await expect(stopButton(panel)).not.toHaveAttribute("aria-disabled", "true");
  await stopButton(panel).click();
  await expect.poll(async () => (await motionCalls(page)).map(({ service }) => service)).toEqual(["save_plan", "stop_intelligent_cleaning"]);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("settling");
  // The save finishing hands back only its own pending command, never the Stop's.
  await page.evaluate(() => window.__panelFixture.releaseService());
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().notice?.key ?? null)).not.toBe("v4_notice_saving");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("settling");
});

test("a robot switch forgets the run a pause held", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/now-bar-effects-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const held = await page.evaluate(async () => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import("/now-bar-effects-test.js");
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore(initial);
    const never = () => new Promise(() => {});
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry], history: never, scene: never, pose: never, plans: never,
      service: async () => {}, dispose() {},
    });
    const robot = (entryKey, lastRun) => effects.sync({ host: initial.host, activity: "paused", batteryPercent: 70,
      robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test", entryKey, vacuumEntityId: "vacuum.synthetic", lastRun });
    try {
      robot(initial.selection.entryId, { runId: "run-a", outcome: "running", completedRoomCount: 1, roomCount: 3 });
      const before = store.value.heldRunId;
      robot("other-robot", null);
      return [before, store.value.heldRunId];
    } finally { effects.dispose(); }
  });
  expect(held).toEqual(["run-a", null]);
});

test("Finish after this room appears only for the named active Smart Stop target", async ({ page }) => {
  const gallery = await loadGallery(page, "cleaning", false);
  const run = { runId: "run-123", outcome: "running", roomCount: 3, completedRoomCount: 0,
    smartStopEnabled: true, target: { kind: "room", id: "room-kitchen", name: "Kitchen" } };
  await patchState(gallery, { currentArea: "Kitchen", lastRun: run });
  const finish = nowBar(gallery).getByRole("button", { name: "Finish after this room", exact: true });
  await expect(finish).toBeVisible();
  await finish.click();
  expect(await page.evaluate(() => window.__actions)).toContain("stop");

  await patchState(gallery, { lastRun: { ...run, smartStopEnabled: false } });
  await expect(stopButton(gallery)).toBeVisible();
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this room", exact: true })).toHaveCount(0);

  await patchState(gallery, { lastRun: run, currentArea: "Hallway" });
  await expect(stopButton(gallery)).toBeVisible();
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this room", exact: true })).toHaveCount(0);

  await patchState(gallery, { lastRun: run, currentArea: "Kitchenette" });
  await expect(stopButton(gallery)).toBeVisible();
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this room", exact: true })).toHaveCount(0);
});

test("Stop label follows the server's threshold decision for the current room", async ({ page }) => {
  const gallery = await loadGallery(page, "cleaning", false);
  const run = { runId: "run-threshold", outcome: "running", roomCount: 2, completedRoomCount: 0,
    target: { kind: "room", id: "room-kitchen", name: "Kitchen" } };
  const cases = [
    { label: "below threshold", enabled: false, percent: 35, button: "Stop cleaning" },
    { label: "at threshold", enabled: true, percent: 50, button: "Finish after this room" },
    { label: "unknown estimate at 50%", enabled: false, percent: null, button: "Stop cleaning" },
    { label: "always finish with unknown estimate", enabled: true, percent: null, button: "Finish after this room" },
    { label: "disabled policy", enabled: false, percent: 100, button: "Stop cleaning" },
  ];
  for (const scenario of cases) {
    await patchState(gallery, { currentArea: "Kitchen", lastRun: { ...run,
      smartStopEnabled: scenario.enabled,
      ...(scenario.percent === null ? {} : { estimate: { roomId: "room-kitchen", room: "Kitchen", percent: scenario.percent } }),
    } });
    await expect(nowBar(gallery).getByRole("button", { name: scenario.button, exact: true }), scenario.label).toBeVisible();
    const alternate = scenario.button === "Stop cleaning" ? "Finish after this room" : "Stop cleaning";
    await expect(nowBar(gallery).getByRole("button", { name: alternate, exact: true }), scenario.label).toHaveCount(0);
  }
});

test("Finish after this area uses the named active area and immediate Stop stays separate", async ({ page }) => {
  const gallery = await loadGallery(page, "cleaning", false);
  await patchState(gallery, { currentArea: "Kitchen", lastRun: { runId: "run-area", outcome: "running",
    roomCount: 3, completedRoomCount: 0, smartStopEnabled: true,
    target: { kind: "area", id: "area-kitchen", name: "Kitchen" } } });
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this area", exact: true })).toBeVisible();
  await patchState(gallery, { smartStop: { runId: "run-area", target: "Kitchen", kind: "area", phase: "finishing_area" } });
  await expect(nowBar(gallery).getByRole("button", { name: "Stop now and dock", exact: true })).toBeVisible();
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this area", exact: true })).toHaveCount(0);
});

test("Smart Stop only shows progress belonging to its run", async ({ page }) => {
  const gallery = await loadGallery(page, "cleaning", false);
  const lastRun = { runId: "run-new", outcome: "running", roomCount: 1, completedRoomCount: 0,
    estimate: { roomId: "room-kitchen", room: "Kitchen", percent: 76 } };
  const smartStop = { runId: "run-new", target: "Kitchen", kind: "room", phase: "finishing_room" };
  await patchState(gallery, { currentArea: "Kitchen", lastRun, smartStop });
  await expect(nowBar(gallery)).toContainText("About 76% of this room");
  await patchState(gallery, { lastRun: { ...lastRun, runId: "run-old" } });
  await expect(nowBar(gallery)).not.toContainText("76%");
});

for (const early of [false, true]) {
  test(`packaged Pause with lost acknowledgement, early state ${early}`, async ({ page }) => {
    const panel = await openPanel(page);
    const pause = nowBar(panel).getByRole("button", { name: "Pause" });
    await expect(pause).toBeVisible();
    await page.clock.install();
    await page.evaluate(() => window.__panelFixture.deferNextService());
    await pause.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
    if (early) await setStates(page, { vacuum: "paused" });
    await page.clock.fastForward(21000);
    if (!early) {
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().notice?.tone)).toBe("error");
      // A lost reply and elapsed time alone do not authorize resending.
      await expect(pause).toBeDisabled();
      await panel.evaluate(el => el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(
        new CustomEvent("matic-workspace-action", {detail:{id:"pause"}, bubbles:true, composed:true})));
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().command)).toBe("failed");
      await expect(pause).toBeDisabled();
      expect(await motionCalls(page)).toHaveLength(1);
      await setStates(page, { vacuum: "cleaning" });
      await expect(pause).toBeEnabled();
      expect(await motionCalls(page)).toHaveLength(1);
      await pause.click();
      await expect.poll(() => motionCalls(page)).toHaveLength(2);
      await setStates(page, { vacuum: "paused" });
    }
    await page.evaluate(() => window.__panelFixture.releaseService());
    await expect(nowBar(panel).getByRole("button", { name: "Resume" })).toBeVisible();
    expect(await motionCalls(page)).toHaveLength(early ? 1 : 2);
    expect(await panel.evaluate(el => el.getWorkspaceSnapshot().notice?.tone)).not.toBe("error");
  });
}
