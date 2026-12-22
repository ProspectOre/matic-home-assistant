// Matic Map for a Home Assistant user who is not an administrator: status,
// Stop, Pause and Resume, Clean everything, the saved plans and the room map,
// all through Home Assistant states and actions. Plans editing, areas,
// photos, saved maps and robot settings are not shown at all.
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const VACUUM = { entity_id: "vacuum.synthetic_robot" };
const calls = (gallery) => gallery.evaluate((element) => element.householdCalls.map(({ domain, service, data, target }) => ({ domain, service, data, target })));
const BUSY = "You can start a new clean when it's done.";

test("a docked robot offers Clean everything, each saved plan and the room map, and nothing an administrator edits", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await expect(gallery.locator(".now-title")).toHaveText("Docked");
  const map = gallery.getByRole("img", { name: "Room map with the robot's position" });
  await expect(map).toBeVisible();
  // Only the room map; the 3D photo map stays an administrator's.
  expect(await map.getAttribute("src")).toMatch(/^\/api\/camera_proxy\/camera\.synthetic_robot_map\?token=synthetic&/u);
  await expect(gallery.getByRole("heading", { name: "Shortcuts", level: 2 })).toBeVisible();
  for (const name of ["Plans", "Activity", "Photos", "Choose rooms", "Clean an area"]) {
    await expect(gallery.getByRole("button", { name, exact: true }), name).toHaveCount(0);
    await expect(gallery.getByRole("tab", { name, exact: true }), name).toHaveCount(0);
  }
  await expect(gallery.getByRole("button", { name: /Settings|Robot settings/u })).toHaveCount(0);
  await expect(gallery.getByRole("tablist")).toHaveCount(0);
  await expect(gallery.getByText("Ask a Home Assistant administrator to change plans, photos or robot settings.")).toBeVisible();

  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([{ domain: "vacuum", service: "start", data: {}, target: VACUUM }]);
  await gallery.getByRole("button", { name: "Run Kitchen after dinner", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "start", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "run_selected_plan", data: { plan: "Kitchen after dinner" }, target: VACUUM },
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

test("a paused robot offers Resume", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-paused" });
  await gallery.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM },
  ]);
});

test("a refused Stop says so where it was pressed and lets the user press it again", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await gallery.evaluate((element) => { element.householdFails = true; });
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect(gallery.getByRole("alert")).toHaveText("Check whether the robot stopped.");
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
});

test("without the room map camera the view says what to do and keeps the controls", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-map-off" });
  await expect(gallery.getByRole("img")).toHaveCount(0);
  await expect(gallery.getByRole("status")).toHaveText(/ask a Home Assistant administrator to check the robot's Map camera/u);
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
});

test("controls keep 44 px targets on a phone", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning", narrow: true });
  for (const button of await gallery.getByRole("button").all()) {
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
    { domain: "vacuum", service: "start", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
  // Home Assistant never answers: after 20 seconds the controls come back and say so.
  await page.clock.runFor(20_000);
  await expect(gallery.getByRole("alert")).toHaveText("Check whether the robot stopped.");
  await expect(stop).toHaveCount(0);
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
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

test("the room map is read again while the robot needs help and once when work ends", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  const map = gallery.getByRole("img", { name: "Room map with the robot's position" });
  const frame = async () => new URL(await map.getAttribute("src"), "http://x").searchParams.get("time");
  const set = (activity) => gallery.evaluate((element, value) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: value, robotRun: null });
  }, activity);
  const before = await frame();
  await set("docked");
  await expect.poll(frame).not.toBe(before);
  const docked = await frame();
  await page.clock.runFor(10_000);
  expect(await frame()).toBe(docked);
  await set("problem");
  await page.clock.runFor(10_000);
  await expect.poll(frame).not.toBe(docked);
});

test("@safety the household view follows plan and camera changes that leave the robot's state alone", async ({ page }) => {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const change = (options, picture) => panel.evaluate((element, [names, token]) => {
    const { states, entities } = element.hass;
    element.hass = {
      ...element.hass,
      user: { ...element.hass.user, is_admin: false },
      entities: { ...entities,
        "select.synthetic_plan": { device_id: "synthetic-device", platform: "matic_robot", translation_key: "saved_cleaning_plan" },
        "vacuum.synthetic": { device_id: "synthetic-device", platform: "matic_robot" } },
      states: { ...states,
        "select.synthetic_plan": { state: names[0] ?? "", attributes: { options: names } },
        "camera.synthetic_map": { state: "idle", attributes: {
          matic_entry_id: "synthetic-entry", source: "local_room_map", entity_picture: `/api/camera_proxy/camera.synthetic_map?token=${token}` } } },
    };
  }, [options, picture]);
  await change(["Weekday"], "one");
  await expect(panel.getByRole("button", { name: "Run Weekday", exact: true })).toBeVisible();
  const map = panel.getByRole("img", { name: "Room map with the robot's position" });
  await expect(map).toHaveAttribute("src", /token=one/u);
  await change(["Weekday", "Kitchen after dinner"], "two");
  await expect(panel.getByRole("button", { name: "Run Kitchen after dinner", exact: true })).toBeVisible();
  await expect(map).toHaveAttribute("src", /token=two/u);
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
