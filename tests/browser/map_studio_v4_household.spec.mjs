// Matic Map for a Home Assistant user who is not an administrator: status,
// Stop, Pause and Resume, Clean everything and the saved plans, all through
// Home Assistant states and actions, beside the live map to look at and
// follow. Plans editing, areas, photos, saved maps and robot settings are not
// shown at all.
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { mark, tokenColor } from "./message_mark.mjs";

const VACUUM = { entity_id: "vacuum.synthetic_robot" };
/** Home Assistant picks the rooms, so their routines and daily limits apply. */
const CLEAN_EVERYTHING = { domain: "matic_robot", service: "clean_room_sequence", data: { all_rooms: true, use_room_schedule: true }, target: VACUUM };
const calls = (gallery) => gallery.evaluate((element) => element.householdCalls.map(({ domain, service, data, target }) => ({ domain, service, data, target })));
const BUSY = "You can start a new clean when it's done.";

const MAP = "/api/matic_robot/household_map/synthetic-entry";
const SCENE = "/api/matic_robot/slam_scene/synthetic";
const liveMap = (gallery) => gallery.getByRole("img", { name: /^Live map for/u });
const reads = (gallery, path) => gallery.evaluate((element, wanted) => element.householdMap.reads.filter((read) => read === wanted).length, path);
const answer = (gallery, changes) => gallery.evaluate((element, next) => Object.assign(element.householdMap, next), changes);
const set = (gallery, changes) => gallery.evaluate((element, next) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...next });
}, changes);
/** The state the map canvas draws. */
const shown = (gallery) => gallery.locator("matic-map-canvas-v4").or(gallery.locator(".map-canvas")).first().evaluate(({ state }) => ({
  view: state.view, labels: state.labelsVisible, follow: state.followMode, coherence: state.coherence,
  exact: state.map.exactPose, revision: state.resources.scene.value?.revision ?? null, administrator: state.host.administrator,
}));

test("a docked robot offers Clean everything, each saved plan and the live map, and nothing an administrator edits", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await expect(gallery.locator(".now-title")).toHaveText("Docked");
  await expect(liveMap(gallery)).toBeVisible();
  await expect(liveMap(gallery)).toHaveAccessibleName(/The robot's position is confirmed\.$/u);
  await expect(gallery.getByRole("heading", { name: "Shortcuts", level: 3 })).toBeVisible();
  for (const name of ["Plans", "Activity", "Photos", "Choose rooms", "Clean an area"]) {
    await expect(gallery.getByRole("button", { name, exact: true }), name).toHaveCount(0);
    await expect(gallery.getByRole("tab", { name, exact: true }), name).toHaveCount(0);
  }
  await expect(gallery.getByRole("button", { name: /Settings|Robot settings/u })).toHaveCount(0);
  await expect(gallery.getByRole("tablist")).toHaveCount(0);
  await expect(gallery.getByText("Ask a Home Assistant administrator to change plans, photos or robot settings.")).toBeVisible();

  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([CLEAN_EVERYTHING]);
  await gallery.getByRole("button", { name: "Run Kitchen after dinner", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    CLEAN_EVERYTHING,
    { domain: "matic_robot", service: "run_selected_plan", data: { plan: "kitchen-plan" }, target: VACUUM },
  ]);
});

test("a clean that ended badly is named under the robot's status", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  const lastClean = gallery.locator(".last-clean");
  await expect(lastClean).toHaveCount(0);
  for (const [outcome, text] of [["partial", "Didn't finish"], ["unverified", "Result not reported"]]) {
    await gallery.evaluate((element, value) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(),
      lastRun: { runId: "synthetic-run", outcome: value, completedRoomCount: 1, roomCount: 3 } }), outcome);
    await expect(lastClean).toHaveText(`Last clean from Home Assistant · ${text} · 1 of 3 rooms done`);
    await expect(gallery.locator(".now-title")).toHaveText("Docked");
  }
});

test("a cleaning robot offers Pause and Stop, and holds new cleans with the reason", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await expect(gallery.locator(".now-title")).toHaveText("Cleaning");
  await expect(gallery.locator(".now-detail")).toHaveText("64% battery · 40% overall · about 25 min left");
  for (const name of ["Clean everything", "Run Weekday"]) {
    const button = gallery.getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(BUSY);
    await button.dispatchEvent("click");
  }
  expect(await calls(gallery)).toEqual([]);
  await gallery.getByRole("button", { name: "Pause", exact: true }).click();
  await gallery.getByRole("button", { name: "Stop cleaning", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});

test("an accepted Stop says Stopping until the robot no longer shows the clean @household", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  const title = gallery.locator(".now-title");
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect.poll(() => calls(gallery)).toHaveLength(1);
  await page.clock.runFor(6_000);
  await expect(title).toHaveText("Stopping");
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  await set(gallery, { activity: "returning" });
  await expect(title).toHaveText("Returning to the dock");
  await set(gallery, { activity: "docked" });
  await expect(title).toHaveText("Docked");
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveCount(0);
});

test("a Stop the robot never shows is unconfirmed, and one that finishes the room is not @household", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect.poll(() => calls(gallery)).toHaveLength(1);
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveText("Stop wasn't confirmed. The robot may still be moving.");
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect.poll(() => calls(gallery)).toHaveLength(2);
  await set(gallery, { smartStop: { runId: "synthetic-run", phase: "finishing_room", kind: "room", target: "Kitchen" } });
  await expect(gallery.locator(".now-title")).toHaveText("Finishing Kitchen");
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveCount(0);
});

test("an accepted Stop says nothing of a robot that is no longer shown @household", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  const select = (entryId, activity) => gallery.evaluate((element, [id, reported]) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, activity: reported, selection: { ...state.selection, entryId: id } });
  }, [entryId, activity]);
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect.poll(() => calls(gallery)).toHaveLength(1);
  await expect(gallery.locator(".now-title")).toHaveText("Stopping");
  await select("synthetic-other", "docked");
  await page.clock.runFor(20_000);
  await select("synthetic-entry", "cleaning");
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  await expect(stop).toBeEnabled();
});

test("a paused robot offers Resume", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-paused" });
  await gallery.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM },
  ]);
});

test("a run started here can be paused and resumed while the history sensor reports it running", async ({ page }) => {
  for (const [scenario, name, call] of [
    ["household-cleaning", "Pause", { domain: "vacuum", service: "pause", data: {}, target: VACUUM }],
    ["household-paused", "Resume", { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM }],
  ]) {
    const gallery = await loadGallery(page, { scenario });
    await set(gallery, { lastRun: { runId: "synthetic-run", outcome: "running", completedRoomCount: 0, roomCount: 3 } });
    const button = gallery.getByRole("button", { name, exact: true });
    await expect(button).toBeEnabled();
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
    await button.click();
    await expect.poll(() => calls(gallery)).toEqual([call]);
  }
});

test("a refused Stop says so where it was pressed and lets the user press it again", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await gallery.evaluate((element) => { element.householdFails = true; });
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect(gallery.getByRole("alert")).toHaveText("Stop wasn't confirmed. The robot may still be moving.");
  expect(await mark(gallery.getByRole("alert"))).toEqual({ color: await tokenColor(gallery.getByRole("alert"), "--ms-danger"), drawn: true });
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
});

test("Clean everything says when every room has reached its daily limit", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => { element.householdFails = { translation_key: "daily_room_limit_reached" }; });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await clean.click();
  await expect(gallery.getByText("Daily limit reached · Resets at midnight")).toBeVisible();
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
});

test("without the Map camera the view says what to do, keeps the controls and asks for no map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-map-off" });
  await expect(gallery.getByText("Map unavailable", { exact: true })).toBeVisible();
  await expect(liveMap(gallery)).toHaveCount(0);
  await expect(gallery.getByRole("status").filter({ hasText: "ask a Home Assistant administrator to check the robot's Map camera" })).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
  expect(await gallery.evaluate((element) => element.householdMap.reads)).toEqual([]);
});

test("controls keep 44 px targets on a phone", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning", narrow: true });
  await expect(liveMap(gallery)).toBeVisible();
  for (const button of await gallery.locator("button:not(.skip-link):visible, summary:visible").all()) {
    const box = await button.boundingBox();
    expect(box?.height, await button.textContent()).toBeGreaterThanOrEqual(44);
  }
});

test("@safety the panel shows a user who is not an administrator the household view and reads no administrator data", async ({ page }) => {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const household = panel.locator(`${fixture.panelTag}-home`);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads)).toBeGreaterThan(0);
  await expect(household).toHaveCount(0);

  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: false } };
  });
  await expect(household.locator(".now-title")).toHaveText("Docked");
  await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
  const reads = await page.evaluate(() => window.__panelFixture.catalogReads);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__panelFixture.catalogReads)).toBe(reads);

  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: true } };
  });
  await expect(household).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads)).toBeGreaterThan(reads);
});

test("Stop is offered while a start is unanswered, replaces it, and the wait is bounded", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => { element.householdHangs = true; });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await clean.click();
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  // The robot still reports docked, yet the start can be stopped.
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
  await stop.click();
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect.poll(() => calls(gallery)).toEqual([
    CLEAN_EVERYTHING,
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
  // Home Assistant never answers: after 20 seconds the controls come back and say so.
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveText("Stop wasn't confirmed. The robot may still be moving.");
  // The unanswered start may still reach the robot, so Stop remains available to retry.
  await expect(stop).toBeEnabled();
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
  await stop.click();
  await expect.poll(() => calls(gallery)).toEqual([
    CLEAN_EVERYTHING,
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});

test("an accepted start holds new starts until the robot reports it", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await clean.click();
  await expect.poll(() => calls(gallery)).toHaveLength(1);
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeVisible();
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: "cleaning" });
  });
  await gallery.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(() => calls(gallery)).toHaveLength(2);
});

test("a call in flight and its result stay with the robot it was sent to", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => { element.householdHangs = true; });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await clean.click();
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  const select = (entryId) => gallery.evaluate((element, id) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, selection: { ...state.selection, entryId: id } });
  }, entryId);
  await select("synthetic-other");
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toHaveCount(0);
  // The second robot's own start does not replace the first robot's.
  await clean.click();
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  await select("synthetic-entry");
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  // Neither answer arrives: each robot reports its own call, and only there.
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveCount(1);
  await select("synthetic-other");
  await expect(gallery.getByRole("alert")).toHaveCount(1);
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
});

test("an accepted start stays held for its robot while another is shown", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  const select = (entryId) => gallery.evaluate((element, id) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, selection: { ...state.selection, entryId: id } });
  }, entryId);
  await gallery.evaluate((element) => { element.householdHangs = true; });
  await clean.click();
  await select("synthetic-other");
  await gallery.evaluate((element) => { element.householdHangs = false; });
  await clean.click();
  await expect.poll(() => calls(gallery)).toHaveLength(2);
  await select("synthetic-entry");
  await expect(clean).toHaveAttribute("aria-disabled", "true");
});

test("Stop replaces a Pause or Resume that Home Assistant has not answered", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-paused" });
  await gallery.evaluate((element) => { element.householdHangs = true; });
  const resume = gallery.getByRole("button", { name: "Resume", exact: true });
  await resume.click();
  await expect(resume).toHaveAttribute("aria-disabled", "true");
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
  await stop.click();
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});

for (const scenario of ["household-plan-running", "household-areas-running"]) {
  test(`a saved plan running while the robot is docked offers Stop and holds new starts (${scenario})`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario });
    // The robot reports docked between legs; the status says the run goes on, as the administrator's does.
    await expect(gallery.locator(".now-title")).toHaveText("Run in progress");
    for (const name of ["Clean everything", "Run Weekday"]) {
      const button = gallery.getByRole("button", { name, exact: true });
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toHaveAccessibleDescription(BUSY);
    }
    await gallery.getByRole("button", { name: "Stop cleaning", exact: true }).click();
    await expect.poll(() => calls(gallery)).toEqual([
      { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
    ]);
  });
}

test("the robot's card on the map says a run goes on, as the Now bar does", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-plan-running" });
  await expect(liveMap(gallery)).toBeVisible();
  const canvas = gallery.locator(".map-canvas");
  await expect.poll(async () => {
    const at = await canvas.evaluate((element) => {
      const position = element.state.resources.pose.value?.pose?.position ?? element.state.resources.pose.value?.position;
      const point = position && element.rendererController?.mapToScreen({ x: position[0], y: position[1] });
      if (!point) return null;
      const box = element.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
      return { x: box.left + point.x, y: box.top + point.y };
    });
    if (at) await page.mouse.click(at.x, at.y);
    return canvas.locator(".inspect").allInnerTexts();
  }).toEqual([expect.stringMatching(/Robot[\s\S]*Run in progress/u)]);
});

test("a Smart Stop run says it finishes the room or area first", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, currentArea: "Kitchen", lastRun: {
      runId: "synthetic-run", outcome: "running", smartStopEnabled: true, completedRoomCount: 0, roomCount: 2,
      target: { kind: "room", id: "kitchen", name: "Kitchen" },
    } });
  });
  await expect(gallery.getByRole("button", { name: "Finish after this room", exact: true })).toBeVisible();
});

test("an administrator's unconfirmed start in this browser does not hold the household view", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), unconfirmedStart: true, command: "failed" });
  });
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).not.toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toHaveCount(0);
});

test("the map turns, switches to 2D and hides its room names as the administrators' does", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await expect(liveMap(gallery)).toBeVisible();
  expect(await shown(gallery)).toMatchObject({ view: "three", labels: true, administrator: false });
  const camera = () => gallery.locator(".map-canvas").evaluate(({ rendererController }) => rendererController.camera.yaw);
  const yaw = await camera();
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  await gallery.getByRole("button", { name: "Rotate left", exact: true }).click();
  await expect.poll(camera).not.toBe(yaw);
  await page.keyboard.press("Escape");
  const compass = gallery.getByRole("button", { name: "Straighten map", exact: true });
  await compass.click();
  await expect(compass).toHaveAttribute("aria-disabled", "true");
  await expect.poll(camera).toBeCloseTo(0, 5);

  await gallery.getByRole("button", { name: "Switch to 2D", exact: true }).click();
  await expect.poll(() => shown(gallery)).toMatchObject({ view: "top" });
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  // Zones, the trail, Wi-Fi and coverage are not theirs to read.
  await expect(gallery.locator("[data-layer-control]")).toHaveCount(1);
  await gallery.getByRole("button", { name: "Room names", exact: true }).click();
  await expect.poll(() => shown(gallery)).toMatchObject({ view: "top", labels: false });
  // The panel remembers both, as it does for an administrator.
  expect(await gallery.evaluate((element) => {
    const { view, labelsVisible } = element.getWorkspaceSnapshot();
    return { view, labelsVisible };
  })).toEqual({ view: "top", labelsVisible: false });
});

test("a room's card tells about the room and offers no motion", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await expect(liveMap(gallery)).toBeVisible();
  await expect.poll(() => gallery.locator(".map-canvas").evaluate((canvas) => {
    canvas.inspectRoom(canvas.state.resources.scene.value.metadata.rooms.find(({ name }) => name === "Kitchen").id);
    return canvas.renderRoot.querySelector(".inspect")?.textContent ?? "";
  })).toContain("Kitchen");
  await expect(gallery.getByRole("button", { name: "Clean", exact: true })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Go to room", exact: true })).toHaveCount(0);
});

test("Ride along follows the robot while it cleans and ends on its button", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  const ride = gallery.getByRole("button", { name: "Ride along", exact: true });
  await ride.click();
  await expect(ride).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => shown(gallery)).toMatchObject({ view: "three", follow: "ride" });
  // It holds through the next positions.
  const before = await reads(gallery, MAP);
  await expect.poll(() => reads(gallery, MAP)).toBeGreaterThan(before + 1);
  await expect(ride).toHaveAttribute("aria-pressed", "true");
  await ride.click();
  await expect.poll(() => shown(gallery)).toMatchObject({ follow: "off" });
});

test("Ride along waits out a map that can't be verified for a moment and ends on another floor", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await gallery.getByRole("button", { name: "Ride along", exact: true }).click();
  await expect.poll(() => shown(gallery)).toMatchObject({ follow: "ride" });
  await answer(gallery, { answer: { map_floor_coherent: false, pose: { map_floor_coherent: false, position: null } } });
  await expect.poll(() => shown(gallery)).toMatchObject({ coherence: "verifying", follow: "ride" });
  await answer(gallery, { answer: {} });
  await expect.poll(() => shown(gallery)).toMatchObject({ coherence: "current", exact: true, follow: "ride" });

  const session = "b".repeat(64);
  await answer(gallery, { answer: { map_session_key: session, pose: { map_session_key: session } } });
  await expect.poll(() => shown(gallery), { timeout: 10_000 }).toMatchObject({ coherence: "current", follow: "off" });
});

test("the position is read every second while the robot works and more slowly at rest; the map only when it changes", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await page.clock.runFor(500);
  await expect(liveMap(gallery)).toBeVisible();
  const during = async (milliseconds) => {
    const before = await reads(gallery, MAP);
    // Each answer arrives between ticks, as over a network.
    for (let at = 0; at < milliseconds; at += 250) await page.clock.runFor(250);
    return await reads(gallery, MAP) - before;
  };
  expect(await during(6_000)).toBeGreaterThanOrEqual(4);
  await set(gallery, { activity: "docked", robotRun: null });
  await page.clock.runFor(250);
  expect(await during(6_000)).toBeLessThanOrEqual(3);
  expect(await reads(gallery, SCENE)).toBe(1);

  await answer(gallery, { answer: { scene_revision: 8 } });
  await during(8_000);
  expect(await reads(gallery, SCENE)).toBe(2);
  expect(await shown(gallery)).toMatchObject({ revision: 8, coherence: "current" });
});

test("the robot leaves the map when its position goes stale or it changes floors", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await expect.poll(() => shown(gallery)).toMatchObject({ exact: true, coherence: "current" });
  await answer(gallery, { answer: { pose: { pose_age_seconds: null } } });
  await expect.poll(() => shown(gallery)).toMatchObject({ exact: false, coherence: "current" });
  await expect(liveMap(gallery)).toHaveAccessibleName(/The robot position is not shown\.$/u);

  // The other floor's map replaces this one once it is there.
  const session = "b".repeat(64);
  await answer(gallery, { answer: { map_floor_coherent: false, map_session_key: session, pose: { map_floor_coherent: false, position: null } } });
  await expect.poll(() => shown(gallery)).toMatchObject({ coherence: "verifying", exact: false });
  await answer(gallery, { answer: { map_session_key: session, pose: { map_session_key: session } } });
  await expect.poll(() => shown(gallery), { timeout: 10_000 }).toMatchObject({ coherence: "current", exact: true });
});

test("@safety a map an administrator closes leaves the screen", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await expect(liveMap(gallery)).toBeVisible();
  await answer(gallery, { status: 403 });
  await expect(gallery.getByRole("status").filter({ hasText: "ask a Home Assistant administrator to check the robot's Map camera" })).toBeVisible();
  await expect(gallery.getByText("Map unavailable", { exact: true })).toBeVisible();
  expect(await shown(gallery)).toMatchObject({ revision: null, exact: false });
  // The controls are Home Assistant's to allow, so they stay.
  await expect(gallery.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("a failed read keeps the map on screen and tries again", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await page.clock.runFor(500);
  await expect(liveMap(gallery)).toBeVisible();
  await answer(gallery, { status: 500 });
  const before = await reads(gallery, MAP);
  await page.clock.runFor(4_000);
  await expect.poll(() => reads(gallery, MAP)).toBe(before + 1);
  await expect(liveMap(gallery)).toBeVisible();
  await answer(gallery, { status: 200 });
  await page.clock.runFor(10_000);
  await expect.poll(() => reads(gallery, MAP)).toBeGreaterThan(before + 1);
});

test("a phone's panel opens and closes over the map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household", narrow: true });
  const sheet = gallery.getByRole("complementary", { name: "Cleaning panel" });
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await expect(sheet).toHaveAttribute("data-detent", "full");
  await gallery.locator(".sheet-scrim").press("Enter");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(gallery.locator(".now-title")).toBeVisible();
});

test("map help opens beside the map and closes on its button", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  const options = gallery.getByRole("button", { name: "Map options", exact: true });
  await options.click();
  await gallery.getByRole("button", { name: "Map controls", exact: true }).click();
  await expect(gallery.getByRole("dialog", { name: "How to move the map" })).toBeVisible();
  await gallery.getByRole("dialog", { name: "How to move the map" }).getByRole("button", { name: "Close", exact: true }).click();
  await expect(gallery.getByRole("dialog", { name: "How to move the map" })).toHaveCount(0);
});

test("@safety the household view follows plan and camera changes that leave the robot's state alone", async ({ page }) => {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const change = (options, camera, pausedPlans = []) => panel.evaluate((element, [names, mapCamera, paused]) => {
    const { states, entities } = element.hass;
    element.hass = {
      ...element.hass,
      user: { ...element.hass.user, is_admin: false },
      fetchWithAuth: (path) => {
        (window.__mapReads ??= []).push(path);
        return Promise.reject(new Error("synthetic outage"));
      },
      entities: { ...entities,
        ...Object.fromEntries(names.map((_name, index) => [`button.synthetic_plan_${index}`,
          { device_id: "synthetic-device", platform: "matic_robot", translation_key: "run_plan" }])),
        "vacuum.synthetic": { device_id: "synthetic-device", platform: "matic_robot" } },
      states: { ...states,
        ...Object.fromEntries(names.map((name, index) => [`button.synthetic_plan_${index}`,
          { state: "unknown", attributes: { plan_id: `synthetic-${name}`, plan_name: name, plan_enabled: !paused.includes(name) } }])),
        "camera.synthetic_map": { state: "idle", attributes: {
          matic_entry_id: "synthetic-entry", source: "local_room_map" } } },
    };
    if (!mapCamera) delete element.hass.states["camera.synthetic_map"];
  }, [options, camera, pausedPlans]);
  const mapReads = () => page.evaluate(() => window.__mapReads ?? []);
  await change(["Weekday"], false);
  await expect(panel.getByRole("button", { name: "Run Weekday", exact: true })).toBeVisible();
  await expect(panel.getByText(/check the robot's Map camera/u)).toBeVisible();
  expect(await mapReads()).toEqual([]);
  await change(["Weekday", "Kitchen after dinner"], true);
  await expect(panel.getByRole("button", { name: "Run Kitchen after dinner", exact: true })).toBeVisible();
  await expect(panel.getByText(/check the robot's Map camera/u)).toHaveCount(0);
  // The map is all this view ever asks the integration for.
  await expect.poll(mapReads).toEqual(["/api/matic_robot/household_map/synthetic-entry"]);
  // A paused plan can't run, so it isn't offered.
  await change(["Weekday", "Kitchen after dinner"], true, ["Weekday"]);
  await expect(panel.getByRole("button", { name: "Run Weekday", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Run Kitchen after dinner", exact: true })).toBeVisible();
});

test("a household view that cannot load says so and offers Try again", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/household-*.js", (route) => route.abort());
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => {
    const panel = window.__panelFixture.createPanel();
    panel.hass = { ...panel.hass, user: { ...panel.hass.user, is_admin: false } };
    document.body.append(panel);
  });
  const panel = page.locator(fixture.panelTag);
  await expect(panel.getByRole("alert")).toContainText("didn't load");
  await expect(panel.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
});

test("an accepted start without robot activity reports the timeout @household", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await clean.click();
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveText("The robot hasn't answered. Try again in a moment.");
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
  await gallery.getByRole("button", { name: "Stop cleaning", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    CLEAN_EVERYTHING,
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});

test("an uncertain start keeps Stop through refusal and clears when work is reported", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await page.clock.runFor(20_000);
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await gallery.evaluate((element) => { element.householdFails = true; });
  await stop.click();
  await expect(gallery.getByRole("alert")).toHaveText("Stop wasn't confirmed. The robot may still be moving.");
  await expect(stop).toBeEnabled();
  await set(gallery, { activity: "cleaning" });
  await expect(stop).toBeVisible();
  await set(gallery, { activity: "docked" });
  await expect(stop).toHaveCount(0);
});

test("a late start refusal clears only that start's uncertainty @household", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => {
    const shell = element.shadowRoot.querySelector(".shell");
    element.startRejects = [];
    shell.hass = {
      ...shell.hass,
      callService: () => new Promise((_resolve, reject) => element.startRejects.push(reject)),
    };
  });
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await clean.click();
  await page.clock.runFor(20_000);
  await expect(stop).toBeVisible();
  await clean.click();
  await page.clock.runFor(20_000);
  await gallery.evaluate((element) => element.startRejects[0](new Error("late refusal")));
  await expect(stop).toBeVisible();
  await gallery.evaluate((element) => element.startRejects[1](new Error("late refusal")));
  await expect(stop).toHaveCount(0);
});
