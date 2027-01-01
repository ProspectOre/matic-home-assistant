// Schedules, a page of Plans: the next clean and the week, each
// schedule's switch, and the form that adds, changes or removes one
// (schedule_edit_view.py for the robot's own; map_studio_v4_plan_schedules.spec.mjs
// has the plans').
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const plansTab = (panel) => spaceTab(panel, "Plans");

const EVERY_DAY = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const row = (changes) => ({
  id: "0a", revision: "1", kind: "cleaning", name: "Morning", enabled: true, editable: true, weekdays: EVERY_DAY, minute: 480,
  timezone: null, cleaning_mode: "vacuum", rooms: ["Kitchen", "Hall"], room_count: 2, ...changes,
});
const SCHEDULES = [
  row({}),
  row({ id: "0b", name: null, enabled: false, weekdays: ["monday", "friday"], minute: 1110, timezone: "Asia/Tokyo", cleaning_mode: null, rooms: ["Hall"], room_count: 3 }),
  row({ id: "0c", name: "Unknown", enabled: null, editable: false, rooms: [], room_count: 1 }),
];

// A Friday, 8:30 AM where every schedule without a time zone of its own runs.
const NOW = "2026-12-25T08:30:00Z";
test.use({ timezoneId: "UTC" });

const openSchedules = async (page, schedules = SCHEDULES, fixture = {}) => {
  await page.clock.setFixedTime(new Date(NOW));
  const { panelTag } = await installPanelFixture(page, fixture);
  await page.evaluate(async ({ tag, schedules }) => {
    window.__schedules = schedules;
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, { tag: panelTag, schedules });
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await plansTab(panel).click();
  const section = panel.locator("matic-schedules-v4");
  await section.getByRole("button", { name: /^Schedules/ }).click();
  await expect(section.getByRole("heading", { name: "Schedules" })).toBeFocused();
  return section;
};
const edits = (page) => page.evaluate(() => window.__scheduleEdits ?? []);

const REFILL = { id: "0d", revision: "1", kind: "refill", enabled: true, editable: true, weekdays: ["sunday"], minute: 925, timezone: null };

/** The bottom-most open page: its arrow goes one step back. */
const back = (section, name) => section.getByRole("button", { name: `Back to ${name}` });

test("the page leads with the next clean and the week @mobile", async ({ page }) => {
  const section = await openSchedules(page, [
    row({ name: "Kitchen", rooms: ["Kitchen"], room_count: 1, minute: 480 }),
    row({ id: "0b", name: "Deep clean", weekdays: ["friday"], minute: 1110, cleaning_mode: "vacuum_and_mop" }),
    row({ id: "0c", name: "Off", enabled: false, weekdays: ["friday"], minute: 540 }),
    { ...REFILL, weekdays: ["friday"], minute: 600 },
  ]);
  // This morning's run has started, the 9:00 one is off, and a refill cleans nothing.
  const next = section.getByRole("region", { name: "Next clean" });
  await expect(next.locator("strong")).toHaveText(/^Today at 6:30\sPM$/);
  await expect(next.getByText("Deep clean · Vacuum and mop · Kitchen, Hall")).toBeVisible();
  const days = next.getByRole("list", { name: "This week" }).getByRole("listitem");
  await expect(days).toHaveCount(7);
  await expect(days.nth(4)).toHaveAttribute("aria-current", "date");
  await expect(days.nth(4)).toHaveText(/^Fri\s*Kitchen\s*8:00\s*AM\s*Water refill\s*10:00\s*AM\s*Deep clean\s*6:30\s*PM\s*$/);
  await expect(days.nth(5)).toHaveText(/^Sat\s*Kitchen\s*8:00\s*AM\s*$/);
  // Every time in the week is on the clock Home Assistant shows, unless a line below says otherwise.
  await expect(next.getByText("Asia/Tokyo")).toHaveCount(0);
  // The name already says the room.
  await expect(section.getByRole("switch", { name: "Kitchen" })).toHaveAccessibleDescription(/^Every day at 8:00\sAM Vacuum$/);

  await section.getByRole("switch", { name: "Deep clean" }).click();
  await expect(next.locator("strong")).toHaveText(/^Tomorrow at 8:00\sAM$/);
  await back(section, "Plans").click();
  await expect(section.getByRole("button", { name: /^Schedules Next clean: Tomorrow at 8:00\sAM$/ })).toBeFocused();
});

test("the arrow, Escape and browser Back go one page back, and unsaved changes are asked about once", async ({ page }) => {
  const section = await openSchedules(page);
  const plans = page.getByRole("heading", { name: "Plans", exact: true });
  await expect(plans).toBeHidden();
  const title = section.getByRole("heading", { level: 3 });
  const edit = section.getByRole("button", { name: "Change Morning" });
  for (const leave of [() => back(section, "Schedules").click(), () => page.keyboard.press("Escape"), () => page.goBack()]) {
    await edit.click();
    await expect(title).toHaveText("Morning");
    await expect(title).toBeFocused();
    await leave();
    await expect(title).toHaveText("Schedules");
    await expect(edit).toBeFocused();
  }

  for (const leave of [() => page.goBack(), () => page.keyboard.press("Escape")]) {
    await edit.click();
    await section.getByRole("button", { name: "Monday" }).click();
    await leave();
    const question = section.getByRole("group", { name: "This schedule has unsaved changes." });
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(section.getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "false");
    await leave();
    await question.getByRole("button", { name: "Discard" }).click();
    await expect(title).toHaveText("Schedules");
  }
  expect(await edits(page)).toEqual([]);

  await edit.click();
  await section.getByRole("button", { name: "Monday" }).click();
  await page.goBack();
  await section.getByRole("group", { name: "This schedule has unsaved changes." }).getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");
  await expect(title).toHaveText("Schedules");
  expect(await edits(page)).toHaveLength(1);

  await page.goBack();
  await expect(plans).toBeVisible();
  await expect(section.getByRole("button", { name: /^Schedules/ })).toBeFocused();
});

for (const retry of [false, true]) {
  test(`@safety a photo link protects a dirty schedule (retry: ${retry})`, async ({ page }) => {
    if (retry) await page.route("**/chunks/space-link-*.js", route => route.abort(), { times: 1 });
    const section = await openSchedules(page, SCHEDULES, { moduleSource: "packaged" });
    await section.getByRole("button", { name: "Change Morning" }).click();
    const monday = section.getByRole("button", { name: "Monday" });
    await monday.click();
    await page.evaluate(() => {
      history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=q1");
      window.dispatchEvent(new Event("location-changed"));
    });
    if (retry) await page.getByRole("button", { name: "Try again" }).click();
    await section.getByRole("button", { name: "Keep editing" }).click();
    await expect(monday).toHaveAttribute("aria-pressed", "false");
    expect(await edits(page)).toEqual([]);
  });
}

test("schedules show their days, time and rooms, and a switch turns one off @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  const morning = section.getByRole("switch", { name: "Morning" });
  await expect(morning).toHaveAttribute("aria-checked", "true");
  await expect(morning).toHaveAccessibleDescription(/^Every day at 8:00\sAM Vacuum · Kitchen, Hall$/);
  const unnamed = section.getByRole("switch", { name: "Scheduled clean" });
  await expect(unnamed).toHaveAttribute("aria-checked", "false");
  await expect(unnamed).toHaveAccessibleDescription(/^Mon and Fri at 6:30\sPM \(Asia\/Tokyo\) 3 rooms$/);
  // One no edit can name, or whose state is unknown.
  await expect(section.getByRole("listitem").filter({ hasText: "Unknown Every day" })).toContainText("can only be changed in the Matic app");
  await expect(section.getByRole("switch")).toHaveCount(2);
  await expect(section.getByRole("button", { name: "Change Unknown" })).toHaveCount(0);

  await morning.click();
  await expect(morning).toHaveAttribute("aria-checked", "false");
  expect(await edits(page)).toEqual([["PUT", { id: "0a", revision: "1", enabled: false }]]);
  await morning.click();
  await expect(morning).toHaveAttribute("aria-checked", "true");
  expect((await edits(page))[1]).toEqual(["PUT", { id: "0a", revision: "1+", enabled: true }]);
});

test("removing a schedule asks first and says it can't be undone @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  await section.getByRole("button", { name: "Change Morning" }).click();
  const remove = section.locator("[data-remove]");
  await remove.click();
  const question = section.getByRole("group", { name: /^Remove Morning/ });
  await expect(question).toContainText("This can't be undone.");
  await expect(question.getByRole("button", { name: "Keep schedule" })).toBeFocused();
  await question.getByRole("button", { name: "Keep schedule" }).click();
  await expect(remove).toBeFocused();
  expect(await edits(page)).toEqual([]);

  await remove.click();
  await question.getByRole("button", { name: "Remove schedule" }).click();
  await expect(section.getByRole("status")).toHaveText("Morning was removed.");
  await expect(section.getByRole("switch", { name: "Morning" })).toHaveCount(0);
  await expect(section.getByRole("heading", { name: "Schedules" })).toBeFocused();
  expect(await edits(page)).toEqual([["DELETE", { id: "0a", revision: "1" }]]);
});

for (const [refusal, message] of [
  [[409, "schedule_changed"], "This schedule changed since you opened it. Nothing was sent. Check it below, then try again."],
  [[409, "schedule_app_only"], "This one can only be changed in the Matic app."],
  [[503, "robot_unavailable"], "This change wasn't sent. Check that the robot is online, then try again."],
  [[504, "schedule_unconfirmed"], "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again."],
  // A reply this page can't read leaves the outcome open.
  [[500, "Internal Server Error"], "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again."],
]) {
  test(`a ${refusal[1]} answer says what happened and shows the robot's own state`, async ({ page }) => {
    const section = await openSchedules(page);
    await page.evaluate((value) => { window.__scheduleRefusal = value; }, refusal);
    const morning = section.getByRole("switch", { name: "Morning" });
    await morning.click();
    await expect(section.getByRole("status")).toHaveText(message);
    await expect(morning).toHaveAttribute("aria-checked", "true");
    expect(await edits(page)).toHaveLength(1);
  });
}

test("the week says which times are another time zone's", async ({ page }) => {
  const section = await openSchedules(page, [row({}), row({ id: "0b", name: "Office", timezone: "Asia/Tokyo" })]);
  await expect(section.getByRole("region", { name: "Next clean" }).getByText("Office: Asia/Tokyo")).toBeVisible();
});

test("a removal that wasn't sent keeps the schedule open, with the focus on its button", async ({ page }) => {
  const section = await openSchedules(page);
  await page.evaluate(() => { window.__scheduleRefusal = [503, "robot_unavailable"]; });
  await section.getByRole("button", { name: "Change Morning" }).click();
  await section.locator("[data-remove]").click();
  await section.getByRole("group", { name: /^Remove Morning/ }).getByRole("button", { name: "Remove schedule" }).click();
  await expect(section.getByRole("status")).toHaveText("This change wasn't sent. Check that the robot is online, then try again.");
  await expect(section.locator("[data-remove]")).toBeFocused();
});

test("an empty list and a failed read say what to do", async ({ page }) => {
  const section = await openSchedules(page, []);
  await expect(section).toContainText("Nothing is scheduled yet.");
  await expect(section.getByRole("button", { name: "Add schedule" })).toBeVisible();
  await back(section, "Plans").click();
  await page.evaluate(() => { window.__schedulesUnread = true; });
  await section.getByRole("button", { name: /^Schedules/ }).click();
  await expect(section.getByRole("status")).toHaveText("Couldn't read the robot's schedules. Check that the robot is online, then try again.");
  await page.evaluate((rows) => { window.__schedulesUnread = false; window.__schedules = rows; }, SCHEDULES);
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("switch", { name: "Morning" })).toBeVisible();
  await page.evaluate((rows) => { window.__schedules = rows; }, [row({ enabled: false })]);
  await back(section, "Plans").click();
  await section.getByRole("button", { name: /^Schedules/ }).click();
  await expect(section).toContainText("Nothing scheduled");
});

test("a new cleaning schedule says what is missing, and takes its rooms' name unless given one @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  await section.getByRole("button", { name: "Add" }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  const save = section.getByRole("button", { name: "Save" });
  const problem = form.getByRole("alert");
  await save.click();
  // The refusal stands under the field it is about, and the focus goes there.
  await expect(problem).toHaveText("Choose at least one room.");
  await expect(form.getByLabel("Kitchen")).toBeFocused();
  await form.getByLabel("Hall").check();
  await expect(form.getByLabel("Name (optional)")).toHaveAttribute("placeholder", "Hall");
  await save.click();
  await expect(problem).toHaveText("Choose at least one day.");
  await form.getByRole("button", { name: "Weekdays" }).click();
  await form.getByRole("button", { name: "Wednesday" }).click();
  await expect(form.getByRole("button", { name: "Weekdays" })).toHaveAttribute("aria-pressed", "false");
  await form.getByLabel("Time").fill("");
  await save.click();
  await expect(problem).toHaveText("Enter a time.");
  await expect(form.getByLabel("Time")).toBeFocused();
  await expect(form.getByLabel("Time")).toHaveAccessibleDescription("Enter a time.");
  await form.getByLabel("Time").fill("20:05");
  await form.getByLabel("Cleaning mode").selectOption("mop");
  await expect(form.getByLabel("Vacuum coverage")).toHaveCount(0);
  await form.getByLabel("Cleaning mode").selectOption("vacuum_and_mop");
  await form.getByLabel("Vacuum coverage").selectOption("quick");
  expect(await edits(page)).toEqual([]);
  await save.click();
  await expect(section.getByRole("status")).toHaveText("The schedule was added.");
  const added = { kind: "cleaning", weekdays: ["monday", "tuesday", "thursday", "friday"], minute: 1205,
    rooms: ["r2"], cleaning_mode: "vacuum_and_mop", coverage_setting: "quick" };
  expect(await edits(page)).toEqual([["POST", { ...added, name: "Hall" }]]);
  await expect(section.getByRole("switch", { name: "Hall" })).toBeVisible();
  await expect(section.getByRole("button", { name: "Add" })).toBeFocused();

  await section.getByRole("button", { name: "Add" }).click();
  await expect(section.getByRole("status")).toHaveText("");
  await form.getByLabel("Hall").check();
  await form.getByRole("button", { name: "Every day" }).click();
  await form.getByLabel("Name (optional)").fill(" After dinner ");
  await form.getByLabel("Name (optional)").press("Enter");
  await expect(section.getByRole("switch", { name: "After dinner" })).toBeVisible();
  expect((await edits(page))[1][1]).toMatchObject({ name: "After dinner", minute: 540, weekdays: EVERY_DAY });
});

test("a cleaning schedule changes its name, rooms and mode, unless those can't be read @mobile", async ({ page }) => {
  const section = await openSchedules(page, [
    row({ id: "0e", name: "Dinner", rooms: ["Kitchen"], room_count: 1, room_ids: ["r1"], coverage_setting: "heavy_duty" }),
    row({ id: "0f", name: "Stains" }),
    row({ id: "10", name: "N".repeat(80) }),
  ]);
  await section.getByRole("button", { name: "Change Dinner" }).click();
  const form = section.getByRole("form");
  await expect(form.getByLabel("Name (optional)")).toHaveValue("Dinner");
  await expect(form.getByLabel("Kitchen")).toBeChecked();
  await expect(form.getByLabel("Vacuum coverage")).toHaveValue("heavy_duty");
  await form.getByLabel("Name (optional)").fill("Supper");
  await form.getByLabel("Kitchen").uncheck();
  await form.getByLabel("Hall").check();
  await form.getByLabel("Cleaning mode").selectOption("vacuum_and_mop");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");

  await section.getByRole("button", { name: "Change Stains" }).click();
  await expect(form).toContainText("rooms and cleaning mode can only be changed in the Matic app");
  await expect(form.getByLabel("Cleaning mode")).toHaveCount(0);
  await form.getByLabel("Name").fill("Spots");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("switch", { name: "Spots" })).toBeVisible();

  // A name longer than the form allows is not sent back.
  await section.getByRole("button", { name: /^Change N{80}$/ }).click();
  await form.getByLabel("Time").fill("09:00");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("switch", { name: /^N{80}$/ })).toHaveAccessibleDescription(/9:00/);
  expect(await edits(page)).toEqual([
    ["PUT", { id: "0e", revision: "1", weekdays: EVERY_DAY, minute: 480, name: "Supper", rooms: ["r2"], cleaning_mode: "vacuum_and_mop", coverage_setting: "heavy_duty" }],
    ["PUT", { id: "0f", revision: "1", weekdays: EVERY_DAY, minute: 480, name: "Spots" }],
    ["PUT", { id: "10", revision: "1", weekdays: EVERY_DAY, minute: 540 }],
  ]);
});

test("a name made from the rooms follows them", async ({ page }) => {
  const section = await openSchedules(page, [row({ name: "Kitchen", rooms: ["Kitchen"], room_count: 1, room_ids: ["r1"], coverage_setting: "quick" })]);
  await section.getByRole("button", { name: "Change Kitchen" }).click();
  await expect(section.getByLabel("Name (optional)")).toHaveValue("");
  await section.getByRole("form").getByLabel("Hall").check();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("switch", { name: "Kitchen and Hall" })).toBeVisible();
  expect((await edits(page))[0][1]).toMatchObject({ name: "Kitchen and Hall", rooms: ["r1", "r2"] });
});

test("a refill schedule is added, and moved without losing what was entered @mobile", async ({ page }) => {
  const section = await openSchedules(page, [REFILL]);
  await section.getByRole("button", { name: "Change Water refill" }).click();
  const form = section.getByRole("form", { name: "Change Water refill" });
  await expect(form.getByRole("button", { name: "Sunday" })).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByLabel("Time")).toHaveValue("15:25");
  await expect(form.getByLabel("Name")).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Rooms", exact: true })).toHaveCount(0);
  await form.getByRole("button", { name: "Tuesday" }).click();
  await form.getByLabel("Time").fill("00:30");
  await page.evaluate(() => { window.__scheduleRefusal = [503, "robot_unavailable"]; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("This change wasn't sent. Check that the robot is online, then try again.");
  await expect(form.getByLabel("Time")).toHaveValue("00:30");
  await page.evaluate(() => { window.__scheduleRefusal = null; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");
  await expect(section.getByRole("switch", { name: "Water refill" })).toHaveAccessibleDescription(/^Tue and Sun at 12:30\sAM$/);
  await expect(section.getByRole("button", { name: "Change Water refill" })).toBeFocused();
  expect((await edits(page))[1]).toEqual(["PUT", { id: "0d", revision: "1", weekdays: ["tuesday", "sunday"], minute: 30 }]);

  await section.getByRole("button", { name: "Add" }).click();
  const added = section.getByRole("form", { name: "New schedule" });
  await added.getByRole("button", { name: "Water refill" }).click();
  await expect(added.getByLabel("Kitchen")).toHaveCount(0);
  await added.getByRole("button", { name: "Weekends" }).click();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was added.");
  expect((await edits(page))[2]).toEqual(["POST", { kind: "refill", weekdays: ["saturday", "sunday"], minute: 540 }]);
});

test("an add that arrived late keeps what was entered", async ({ page }) => {
  const section = await openSchedules(page);
  await section.getByRole("button", { name: "Add" }).click();
  const form = section.getByRole("form", { name: "New schedule" });
  await form.getByRole("button", { name: "Water refill" }).click();
  await form.getByRole("button", { name: "Monday" }).click();
  await form.getByLabel("Time").fill("07:00");
  await page.evaluate(() => { window.__scheduleRefusal = [409, "schedule_arrived"]; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toContainText("is there after all, so nothing was sent");
  await expect(section.getByRole("status")).toBeInViewport();

  // The robot went offline: neither the save nor the read after it works.
  await page.evaluate(() => { window.__scheduleRefusal = [503, "robot_unavailable"]; window.__schedulesUnread = true; });
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toContainText("Couldn't read the robot's schedules");
  await expect(form.getByLabel("Time")).toHaveValue("07:00");
});

test("a schedule opens for a change only once its switch's change is read back", async ({ page }) => {
  const section = await openSchedules(page);
  await page.evaluate(() => { window.__holdSchedules = new Promise((resolve) => { window.__releaseSchedules = resolve; }); });
  await section.getByRole("switch", { name: "Morning" }).click();
  await expect.poll(() => edits(page)).toHaveLength(1);
  const open = section.getByRole("button", { name: "Change Morning" });
  await expect(open).toHaveAttribute("aria-disabled", "true");
  await open.click({ force: true });
  await expect(section.getByRole("form")).toHaveCount(0);

  await page.evaluate(() => window.__releaseSchedules());
  await open.click();
  await section.getByRole("textbox", { name: /^Name/ }).fill("Early");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");
  expect((await edits(page))[1]).toEqual(["PUT", expect.objectContaining({ id: "0a", revision: "1+", name: "Early" })]);
});

test("a time that can't be read is asked for, not made up", async ({ page }) => {
  const section = await openSchedules(page, [row({ minute: null })]);
  await section.getByRole("button", { name: "Change Morning" }).click();
  await expect(section.getByLabel("Time")).toHaveValue("");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("alert")).toHaveText("Enter a time.");
  expect(await edits(page)).toEqual([]);
});

test("the row in Plans follows the calendar once it moves on", async ({ page }) => {
  const section = await openSchedules(page);
  await back(section, "Plans").click();
  const plansRow = section.getByRole("button", { name: /^Schedules/ });
  await expect(plansRow).toContainText(/Tomorrow at 8:00\sAM/);
  await section.evaluate((element) => { element.next = { name: "Morning", startsAt: "2026-12-27T21:15:00Z", detail: null }; });
  await expect(plansRow).toContainText(/Sun.*9:15\sPM/);
});

test("a floor without a sink location says why no refill can be added", async ({ page }) => {
  await page.addInitScript(() => { window.__noSink = true; });
  const section = await openSchedules(page, [REFILL]);
  await expect(section.getByRole("region", { name: "Next water refill" }).locator("strong")).toHaveText(/^Sunday at 3:25\sPM$/);
  await section.getByRole("button", { name: "Add" }).click();
  await section.getByRole("button", { name: "Water refill" }).click();
  await expect(section).toContainText("first save this floor's sink location in the Matic app");
  await expect(section.getByRole("button", { name: "Save" })).toBeDisabled();
  await section.getByRole("button", { name: "Rooms", exact: true }).click();
  await expect(section.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("a robot with only suggestions offers those", async ({ page }) => {
  const section = await openSchedules(page, [row({ name: "Kitchen", enabled: false, suggested: true })]);
  await expect(section.getByRole("region", { name: "Next clean" })).toContainText("Use a suggested schedule below, or add your own.");
});

test("a suggested schedule runs only once someone uses it @mobile", async ({ page }) => {
  const suggestion = { enabled: false, suggested: true, weekdays: ["saturday"] };
  const section = await openSchedules(page, [
    row({ name: "Evening", minute: 1110 }),
    row({ id: "0b", name: "Kitchen", rooms: ["Kitchen"], room_count: 1, ...suggestion }),
    row({ id: "0c", name: "Hall", rooms: ["Hall"], room_count: 1, ...suggestion }),
  ]);
  const suggested = section.getByRole("region", { name: "Suggested" });
  await expect(suggested).toContainText("The robot doesn't run these until you use them.");
  await expect(suggested.getByRole("listitem")).toHaveCount(2);
  await expect(suggested).not.toContainText("runs these by itself");
  await expect(section.getByRole("switch")).toHaveCount(1);
  const week = section.getByRole("list", { name: "This week" });
  await expect(week).not.toContainText("Kitchen");

  const use = suggested.getByRole("button", { name: "Use Kitchen" });
  await expect(use).toHaveAccessibleDescription(/^Saturday at 8:00\sAM Vacuum$/);
  await use.click();
  await expect(section.getByRole("status")).toHaveText("Kitchen is now on.");
  await expect(section.getByRole("switch", { name: "Kitchen" })).toHaveAttribute("aria-checked", "true");
  await expect(section.getByRole("switch", { name: "Kitchen" })).toBeFocused();
  await expect(week).toContainText("Kitchen");

  // Another time can be chosen first; a removal says what it removes.
  await suggested.getByRole("button", { name: "Change Hall" }).click();
  await section.locator("[data-remove]").click();
  await section.getByRole("group", { name: /^Remove the suggestion Hall/ }).getByRole("button", { name: "Keep schedule" }).click();
  await section.getByLabel("Time").fill("09:30");
  await section.getByLabel("Name", { exact: true }).fill("Morning");
  await section.getByRole("button", { name: "Back to Schedules" }).click();
  await section.getByRole("group", { name: "This schedule has unsaved changes." }).getByRole("button", { name: "Save and turn on" }).click();
  await expect(section.getByRole("status")).toHaveText("Morning is now on.");
  await expect(suggested).toHaveCount(0);
  await expect(section.getByRole("switch", { name: "Morning" })).toHaveAttribute("aria-checked", "true");
  expect(await edits(page)).toEqual([
    ["PUT", { id: "0b", revision: "1", enabled: true }],
    ["PUT", expect.objectContaining({ id: "0c", revision: "1", weekdays: ["saturday"], minute: 570 })],
  ]);
});
