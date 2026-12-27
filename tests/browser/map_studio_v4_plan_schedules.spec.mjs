// The plans Home Assistant starts (plan_schedule_view.py): beside the robot's
// own schedules in Plans, and on the plan's own page.
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { robotButton, spaceTab } from "./map_studio_v4_space_nav.mjs";

const plansTab = (panel) => spaceTab(panel, "Plans");

const plan = (id, name) => ({
  id, name, enabled: true, run_behavior: "intelligent",
  rooms: [{ room_id: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }],
  room_order: ["room-a"], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
  next_run_preview: {
    preview_token: "e".repeat(64), blocker: null, mission_boundaries: [],
    entries: [{ kind: "room", room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
  },
});
const PLANS = [plan("daily", "Daily clean"), plan("weekend", "Weekend refresh")];
const scheduled = (changes) => ({ id: "p1", revision: "v1", plan_id: "daily", plan_enabled: true, enabled: true, weekdays: ["friday"], minute: 1110, timezone: null,
  waiting: null, last: null, ...changes });
const KITCHEN = { id: "0a", revision: "1", kind: "cleaning", name: "Kitchen", enabled: true, editable: true, weekdays: ["saturday"], minute: 480,
  timezone: null, cleaning_mode: "vacuum", rooms: ["Kitchen"], room_count: 1 };

// A Friday, 8:30 AM where every schedule here runs.
const NOW = "2026-12-25T08:30:00Z";
test.use({ timezoneId: "UTC" });

const openPlans = async (page, { plans = [scheduled({})], robot = [KITCHEN], before = () => {} } = {}) => {
  await page.clock.setFixedTime(new Date(NOW));
  const { panelTag } = await installPanelFixture(page, { initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: PLANS } });
  await page.evaluate(before);
  await page.evaluate(async ({ tag, plans, robot, choices }) => {
    window.__planSchedules = plans;
    window.__schedules = robot;
    window.__schedulePlans = choices;
    document.body.append(window.__panelFixture.createPanel());
    await customElements.whenDefined(tag);
  }, { tag: panelTag, plans, robot, choices: PLANS.map(({ id, name }) => ({ id, name })) });
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await plansTab(panel).click();
  return { panel, section: panel.locator("matic-schedules-v4") };
};
const openSchedules = async (page, options) => {
  const opened = await openPlans(page, options);
  await opened.section.getByRole("button", { name: /^Schedules/ }).click();
  await expect(opened.section.getByRole("heading", { name: "Schedules" })).toBeFocused();
  return opened;
};
const openPlan = async (page, options) => {
  const opened = await openPlans(page, options);
  await opened.panel.getByRole("button", { name: /^Daily clean/ }).first().click();
  await expect(opened.section.getByRole("heading", { name: "Schedule" })).toBeVisible();
  return opened;
};
const edits = (page) => page.evaluate(() => window.__scheduleEdits ?? []);

test("plans and the robot's own schedules share the next clean, the week and one Add @mobile", async ({ page }) => {
  const { section } = await openSchedules(page);
  const next = section.getByRole("region", { name: "Next clean" });
  await expect(next.locator("strong")).toHaveText(/^Today at 6:30\sPM$/);
  await expect(next).toContainText("Daily clean · Plan");
  const days = next.getByRole("list", { name: "This week" }).getByRole("listitem");
  await expect(days.nth(4)).toContainText("Daily clean");
  await expect(days.nth(5)).toContainText("Kitchen");
  await expect(section).toContainText("Home Assistant starts plans, so it has to be running then.");
  await expect(section).toContainText("The robot runs rooms and refills by itself");

  await section.getByRole("button", { name: "Add" }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  await expect(form.getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-pressed", "true");
  await form.getByRole("combobox", { name: "Plan", exact: true }).selectOption({ label: "Weekend refresh" });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choose at least one day.");
  await form.getByRole("button", { name: "Weekends" }).click();
  await form.getByLabel("Time").fill("10:00");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was added.");
  await expect(section.getByRole("switch", { name: "Weekend refresh" })).toHaveAccessibleDescription(/^Weekends at 10:00\sAM Plan$/);

  await section.getByRole("switch", { name: "Daily clean" }).click();
  await expect(next.locator("strong")).toHaveText(/^Tomorrow at 8:00\sAM$/);
  await section.getByRole("button", { name: "Change Weekend refresh" }).click();
  await section.getByRole("combobox", { name: "Plan", exact: true }).selectOption({ label: "Daily clean" });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");
  await section.getByRole("button", { name: "Change Daily clean" }).last().click();
  await section.locator("[data-remove]").click();
  await section.getByRole("group", { name: "Remove this schedule? Daily clean stays in your plans." }).getByRole("button", { name: "Remove schedule" }).click();
  await expect(section.getByRole("status")).toHaveText("Daily clean was removed.");
  expect(await edits(page)).toEqual([
    ["POST", { plan_id: "weekend", weekdays: ["saturday", "sunday"], minute: 600 }],
    ["PUT", { id: "p1", revision: "v1", enabled: false }],
    ["PUT", { id: "p9", revision: "v1", plan_id: "daily", weekdays: ["saturday", "sunday"], minute: 600 }],
    ["DELETE", { id: "p9", revision: "v1+" }],
  ]);
});

test("a plan's page schedules that plan, and Back returns to it @mobile", async ({ page }) => {
  const { panel, section } = await openPlan(page, { plans: [] });
  await section.getByRole("button", { name: /^Run on a schedule/ }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  await expect(section.getByRole("heading", { name: "New schedule" })).toBeFocused();
  // Its own heading and Save stand in for the plan's.
  await expect(panel.getByRole("button", { name: "Done", exact: true })).toBeHidden();
  await expect(panel.getByRole("heading", { name: "Daily clean" })).toBeHidden();
  await expect(form.getByRole("combobox", { name: "Plan", exact: true })).toHaveCount(0);
  await section.getByRole("button", { name: "Back to Daily clean" }).click();
  await expect(panel.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: /^Run on a schedule/ })).toBeFocused();

  await section.getByRole("button", { name: /^Run on a schedule/ }).click();
  await form.getByRole("button", { name: "Weekdays" }).click();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was added.");
  expect(await edits(page)).toEqual([["POST", { plan_id: "daily", weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday"], minute: 540 }]]);
  await expect(section.getByRole("switch", { name: /^Weekdays at 9:00\sAM$/ })).toHaveAttribute("aria-checked", "true");
  await expect(section.getByRole("button", { name: "Add another time" })).toBeVisible();

  await section.getByRole("button", { name: /^Change Weekdays at/ }).click();
  await page.goBack();
  await expect(panel.getByRole("heading", { name: "Daily clean" })).toBeVisible();
  await expect(section.getByRole("button", { name: /^Change Weekdays at/ })).toBeFocused();
});

for (const [changes, text] of [
  [{ waiting: "robot_busy" }, "Waiting: the robot is busy."],
  [{ plan_enabled: false }, "This plan is paused, so it won't start."],
  [{ last: { at: "2026-12-18T18:30:00Z", result: "skipped", reason: "missed" } }, /^Skipped Fri,? 6:30\sPM\. Home Assistant wasn't running\.$/],
  [{ last: { at: "2026-12-18T18:30:00Z", result: "skipped", reason: "not_started" } }, /^Skipped Fri,? 6:30\sPM\. The plan couldn't start\.$/],
  [{ last: { at: "2026-12-18T18:30:00Z", result: "skipped", reason: "unconfirmed" } }, /^Home Assistant couldn't confirm the start at Fri,? 6:30\sPM\. Activity shows if it ran\.$/],
  [{ last: { at: "2026-12-18T18:30:00Z", result: "started", reason: null } }, null],
  [{ enabled: false, last: { at: "2026-12-18T18:30:00Z", result: "skipped", reason: "missed" } }, null],
  [{ enabled: false, last: { at: "2026-12-18T18:30:00Z", result: "skipped", reason: "plan_replaced" } }, /^Turned off: an older version saved this plan again\. Check the plan, then turn this on\.$/],
]) {
  test(`a plan's schedule says what happened: ${JSON.stringify(changes)}`, async ({ page }) => {
    const { section } = await openPlan(page, { plans: [scheduled(changes)] });
    await expect(section.getByRole("switch")).toHaveCount(1);
    const trouble = section.locator(".trouble");
    if (text === null) await expect(trouble).toHaveCount(0);
    else await expect(trouble).toHaveText(text);
  });
}

test("plans can still be scheduled while the robot can't be read", async ({ page }) => {
  const { section } = await openSchedules(page, { before: () => { window.__schedulesUnread = true; } });
  await expect(section.getByRole("status")).toContainText("Couldn't read the robot's schedules.");
  await expect(section.getByRole("switch", { name: "Daily clean" })).toBeVisible();
  await expect(section.getByRole("button", { name: "Try again" })).toBeVisible();
  await section.getByRole("button", { name: "Add" }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  await expect(form.getByRole("button", { name: "Rooms", exact: true })).toHaveAttribute("aria-disabled", "true");
  await form.getByRole("button", { name: "Monday" }).click();
  await page.evaluate(() => { window.__planScheduleRefusal = [500, "Internal Server Error"]; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Couldn't save this change. Try again.");
  await page.evaluate(() => { window.__planScheduleRefusal = [409, "schedule_limit"]; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toContainText("Remove one first.");
  // What was entered is still there.
  await expect(form.getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "true");
});

test("a failed read of the plans' schedules leaves the robot's own", async ({ page }) => {
  const { section } = await openSchedules(page, { before: () => { window.__planSchedulesUnread = true; } });
  await expect(section.getByRole("status")).toHaveText("Couldn't read the schedules. Try again.");
  await expect(section.getByRole("switch", { name: "Kitchen" })).toBeVisible();
  await page.evaluate(() => { window.__planSchedulesUnread = false; });
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("switch", { name: "Daily clean" })).toBeVisible();
});

test("a typed name outlasts a look at another kind, and the Plans tab leaves every page", async ({ page }) => {
  const { panel, section } = await openSchedules(page);
  await section.getByRole("button", { name: "Add" }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  await form.getByRole("button", { name: "Rooms", exact: true }).click();
  await form.getByLabel("Name (optional)").fill("After dinner");
  await form.getByRole("button", { name: "Water refill" }).click();
  await form.getByRole("button", { name: "Rooms", exact: true }).click();
  await expect(form.getByLabel("Name (optional)")).toHaveValue("After dinner");
  await plansTab(panel).click();
  await section.getByRole("group", { name: "This schedule has unsaved changes." }).getByRole("button", { name: "Discard" }).click();
  await section.getByRole("button", { name: "Change Daily clean" }).click();
  await plansTab(panel).click();
  await expect(section.getByRole("button", { name: /^Schedules/ })).toBeVisible();
});

test("what a plan waits for shows just after the minute it was due, without opening it again", async ({ page }) => {
  // The page opens half a minute before Home Assistant decides.
  await page.clock.install({ time: new Date("2026-12-25T08:29:30Z") });
  const { section } = await openPlan(page);
  await page.evaluate(() => { window.__planSchedules[0].waiting = "rooms_occupied"; });
  await page.clock.pauseAt(new Date("2026-12-25T08:30:04Z"));
  await expect(section.getByRole("switch")).toHaveCount(1);
  await expect(section).not.toContainText("Waiting");
  await page.clock.runFor(2_000);
  await expect(section).toContainText("Waiting: its rooms are occupied.");
  // The plan starts at the next minute.
  await page.evaluate(() => { window.__planSchedules[0].waiting = null; });
  await page.clock.runFor(60_000);
  await expect(section).not.toContainText("Waiting");
});

test("the Plans tab leaves a plan's schedule form for the list, and asks about a draft first @mobile", async ({ page }) => {
  const { panel, section } = await openPlan(page);
  const add = section.getByRole("button", { name: "Add another time" });
  const create = panel.getByRole("button", { name: "Create a plan" });
  await add.click();
  const form = section.getByRole("form", { name: "New schedule" });
  await form.getByRole("button", { name: "Monday" }).click();
  for (const leave of [() => plansTab(panel).click(), () => spaceTab(panel, "Photos").click(), () => robotButton(panel).click()]) {
    await leave();
    const ask = section.getByRole("group", { name: "This schedule has unsaved changes." });
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(form.getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "true");
  }
  await plansTab(panel).click();
  await section.getByRole("button", { name: "Discard" }).click();
  await add.click();
  await expect(form).toBeVisible();
  await plansTab(panel).click();
  await expect(create).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
});

test("a plan's page reads its schedules again after a failed read", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  const { section } = await openPlan(page, { before: () => { window.__planSchedulesUnread = true; } });
  const unread = section.getByText("Couldn't read the schedules. Try again.");
  await expect(unread).toBeVisible();
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(unread).toBeVisible();
  // It clears by itself too, at the next minute's read.
  await page.evaluate(() => { window.__planSchedulesUnread = false; });
  await page.clock.runFor(61_000);
  await expect(section.getByRole("switch")).toHaveCount(1);
  await expect(unread).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("a form for a schedule that was removed elsewhere closes and says so", async ({ page }) => {
  const { section } = await openPlan(page);
  await section.getByRole("button", { name: /^Change / }).click();
  const form = section.getByRole("form");
  await form.getByRole("button", { name: "Monday" }).click();
  await page.evaluate(() => { window.__planSchedules.length = 0; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("This schedule changed since you opened it.")).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(section.getByRole("button", { name: /^Run on a schedule/ })).toBeVisible();
});

test("a stale switch reloads the new target before another edit", async ({ page }) => {
  const { section } = await openSchedules(page);
  const first = section.getByRole("switch", { name: "Daily clean" });
  await expect(first).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window.__planSchedules[0], { revision: "v2", plan_id: "weekend" });
  });
  await first.click();
  await expect(section.getByText("This schedule changed since you opened it.")).toBeVisible();
  const replacement = section.getByRole("switch", { name: "Weekend refresh" });
  await expect(replacement).toHaveAttribute("aria-checked", "true");
  await replacement.click();
  await expect(replacement).toHaveAttribute("aria-checked", "false");
  expect(await edits(page)).toEqual([
    ["PUT", { id: "p1", revision: "v1", enabled: false }],
    ["PUT", { id: "p1", revision: "v2", enabled: false }],
  ]);
});
