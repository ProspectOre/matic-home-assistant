// Robot settings' Matic app schedules: list them, turn one on or off, and
// remove one after a question (schedule_edit_view.py).
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const EVERY_DAY = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const row = (changes) => ({
  id: "0a", revision: "1", kind: "cleaning", name: "Morning", enabled: true, editable: true, weekdays: EVERY_DAY, minute: 480,
  timezone: null, cleaning_mode: "vacuum", rooms: ["Kitchen", "Hall"], room_count: 2, ...changes,
});
const SCHEDULES = [
  row({}),
  row({ id: "0b", name: null, enabled: false, weekdays: ["monday", "friday"], minute: 1110, timezone: "Asia/Tokyo", cleaning_mode: null, rooms: ["Hall"], room_count: 3 }),
  row({ id: "0c", name: "Suggested", enabled: null, editable: false, rooms: [], room_count: 1 }),
];

const openSchedules = async (page, schedules = SCHEDULES) => {
  const { panelTag } = await installPanelFixture(page);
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
  await panel.getByRole("banner").getByRole("button", { name: /^Settings / }).click();
  const section = panel.locator("matic-robot-schedules-v4");
  await section.getByRole("button", { name: /^Matic app schedules/ }).click();
  return section;
};
const edits = (page) => page.evaluate(() => window.__scheduleEdits ?? []);

test("schedules show their days, time and rooms, and a switch turns one off @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  const morning = section.getByRole("switch", { name: "Morning" });
  await expect(morning).toHaveAttribute("aria-checked", "true");
  await expect(morning).toHaveAccessibleDescription(/^Every day · 8:00\sAM · Vacuum · Kitchen, Hall$/);
  const unnamed = section.getByRole("switch", { name: "Scheduled clean" });
  await expect(unnamed).toHaveAttribute("aria-checked", "false");
  await expect(unnamed).toHaveAccessibleDescription(/^Mon, Fri · 6:30\sPM \(Asia\/Tokyo\) · 3 rooms$/);
  // One no edit can name, or whose state is unknown.
  await expect(section.getByRole("listitem").filter({ hasText: "Suggested" })).toContainText("can only be changed in the Matic app");
  await expect(section.getByRole("switch")).toHaveCount(2);
  await expect(section.getByRole("button", { name: "Remove Suggested" })).toHaveCount(0);

  await morning.click();
  await expect(morning).toHaveAttribute("aria-checked", "false");
  expect(await edits(page)).toEqual([["PUT", { id: "0a", revision: "1", enabled: false }]]);
  await morning.click();
  await expect(morning).toHaveAttribute("aria-checked", "true");
  expect((await edits(page))[1]).toEqual(["PUT", { id: "0a", revision: "1+", enabled: true }]);
});

test("removing a schedule asks first and says it can't be undone @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  const remove = section.getByRole("button", { name: "Remove Morning" });
  await remove.click();
  const question = section.getByRole("group", { name: "Remove schedule" });
  await expect(question).toContainText("This can't be undone.");
  await expect(question.getByRole("button", { name: "Keep schedule" })).toBeFocused();
  await question.getByRole("button", { name: "Keep schedule" }).click();
  await expect(remove).toBeFocused();
  expect(await edits(page)).toEqual([]);

  await remove.click();
  await question.getByRole("button", { name: "Remove schedule" }).click();
  await expect(section.getByRole("status")).toHaveText("Morning was removed.");
  await expect(remove).toHaveCount(0);
  await expect(section.getByRole("button", { name: /^Matic app schedules/ })).toBeFocused();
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

test("an empty list and a failed read say what to do", async ({ page }) => {
  const section = await openSchedules(page, []);
  await expect(section.getByRole("status")).toHaveText("The robot has no schedules.");
  const toggle = section.getByRole("button", { name: /^Matic app schedules/ });
  await toggle.click();
  await page.evaluate(() => { window.__schedulesUnread = true; });
  await toggle.click();
  await expect(section.getByRole("status")).toHaveText("Couldn't read the robot's schedules. Check that the robot is online, then try again.");
  await page.evaluate((rows) => { window.__schedulesUnread = false; window.__schedules = rows; }, SCHEDULES);
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("switch", { name: "Morning" })).toBeVisible();
});

const REFILL = { id: "0d", revision: "1", kind: "refill", enabled: true, editable: true, weekdays: ["sunday"], minute: 925, timezone: null };

test("a new cleaning schedule says what is missing, then sends what was chosen @mobile", async ({ page }) => {
  const section = await openSchedules(page);
  await section.getByRole("button", { name: "Add cleaning schedule" }).click();
  const form = section.getByRole("form", { name: "Add cleaning schedule" });
  const save = form.getByRole("button", { name: "Save" });
  const problem = form.getByRole("alert");
  await expect(form.getByLabel("Name")).toBeFocused();
  await save.click();
  await expect(problem).toHaveText("Enter a name.");
  // The refusal stands under the field it is about, and typing starts there.
  await expect(form.getByLabel("Name")).toBeFocused();
  await expect(form.getByLabel("Name")).toHaveAccessibleDescription("Enter a name.");
  await form.getByLabel("Name").fill(" After dinner ");
  await save.click();
  await expect(problem).toHaveText("Choose at least one day.");
  await form.getByRole("button", { name: "Friday" }).click();
  await form.getByRole("button", { name: "Monday" }).click();
  await save.click();
  await expect(problem).toHaveText("Enter a time.");
  await expect(form.getByLabel("Time")).toBeFocused();
  await form.getByLabel("Time").fill("20:05");
  await save.click();
  await expect(problem).toHaveText("Choose at least one room.");
  await form.getByLabel("Hall").check();
  await form.getByLabel("Cleaning mode").selectOption("mop");
  await expect(form.getByLabel("Vacuum coverage")).toHaveCount(0);
  await form.getByLabel("Cleaning mode").selectOption("vacuum_and_mop");
  await form.getByLabel("Vacuum coverage").selectOption("quick");
  expect(await edits(page)).toEqual([]);
  await save.click();
  await expect(section.getByRole("status")).toHaveText("The schedule was added.");
  expect(await edits(page)).toEqual([["POST", { kind: "cleaning", weekdays: ["monday", "friday"], minute: 1205,
    name: "After dinner", rooms: ["r2"], cleaning_mode: "vacuum_and_mop", coverage_setting: "quick" }]]);
  await expect(section.getByRole("switch", { name: "After dinner" })).toBeVisible();
  await expect(section.getByRole("button", { name: "Add cleaning schedule" })).toBeFocused();
});

test("a cleaning schedule changes its name, rooms and mode, unless those can't be read @mobile", async ({ page }) => {
  const section = await openSchedules(page, [
    row({ id: "0e", name: "Dinner", rooms: ["Kitchen"], room_count: 1, room_ids: ["r1"], coverage_setting: "heavy_duty" }),
    row({ id: "0f", name: "Stains" }),
    row({ id: "10", name: "N".repeat(80) }),
  ]);
  await section.getByRole("button", { name: "Change Dinner" }).click();
  const form = section.getByRole("form");
  await expect(form.getByLabel("Name")).toHaveValue("Dinner");
  await expect(form.getByLabel("Kitchen")).toBeChecked();
  await expect(form.getByLabel("Vacuum coverage")).toHaveValue("heavy_duty");
  await form.getByLabel("Name").fill("Supper");
  await form.getByLabel("Kitchen").uncheck();
  await form.getByLabel("Hall").check();
  await form.getByLabel("Cleaning mode").selectOption("vacuum_and_mop");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");

  await section.getByRole("button", { name: "Change Stains" }).click();
  await expect(form).toContainText("rooms and cleaning mode can only be changed in the Matic app");
  await expect(form.getByLabel("Cleaning mode")).toHaveCount(0);
  await form.getByLabel("Name").fill("Spots");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("switch", { name: "Spots" })).toBeVisible();

  // A name longer than the form allows is not sent back.
  await section.getByRole("button", { name: /^Change N{80}$/ }).click();
  await form.getByLabel("Time").fill("09:00");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("switch", { name: /^N{80}$/ })).toHaveAccessibleDescription(/9:00/);
  expect(await edits(page)).toEqual([
    ["PUT", { id: "0e", revision: "1", weekdays: EVERY_DAY, minute: 480, name: "Supper", rooms: ["r2"], cleaning_mode: "vacuum_and_mop", coverage_setting: "heavy_duty" }],
    ["PUT", { id: "0f", revision: "1", weekdays: EVERY_DAY, minute: 480, name: "Spots" }],
    ["PUT", { id: "10", revision: "1", weekdays: EVERY_DAY, minute: 540 }],
  ]);
});

test("a refill schedule is added, and moved without losing what was entered @mobile", async ({ page }) => {
  const section = await openSchedules(page, [REFILL]);
  await section.getByRole("button", { name: "Change Water refill" }).click();
  const form = section.getByRole("form", { name: "Change Water refill" });
  await expect(form.getByRole("button", { name: "Sunday" })).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByLabel("Time")).toHaveValue("15:25");
  await expect(form.getByLabel("Name")).toHaveCount(0);
  await form.getByRole("button", { name: "Tuesday" }).click();
  await form.getByLabel("Time").fill("00:30");
  await page.evaluate(() => { window.__scheduleRefusal = [503, "robot_unavailable"]; });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("This change wasn't sent. Check that the robot is online, then try again.");
  await expect(form.getByLabel("Time")).toHaveValue("00:30");
  await page.evaluate(() => { window.__scheduleRefusal = null; });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("The schedule was changed.");
  await expect(section.getByRole("switch", { name: "Water refill" })).toHaveAccessibleDescription(/^Tue, Sun · 12:30\sAM$/);
  await expect(section.getByRole("button", { name: "Change Water refill" })).toBeFocused();
  expect((await edits(page))[1]).toEqual(["PUT", { id: "0d", revision: "1", weekdays: ["tuesday", "sunday"], minute: 30 }]);

  await section.getByRole("button", { name: "Add refill schedule" }).click();
  await section.getByRole("form").getByRole("button", { name: "Cancel" }).click();
  await expect(section.getByRole("button", { name: "Add refill schedule" })).toBeFocused();
  expect(await edits(page)).toHaveLength(2);
});

test("another form starts empty, and an add that arrived late keeps what was entered", async ({ page }) => {
  const section = await openSchedules(page);
  await section.getByRole("button", { name: "Add cleaning schedule" }).click();
  await section.getByRole("form").getByRole("button", { name: "Friday" }).click();
  await section.getByRole("form").getByRole("button", { name: "Save" }).click();
  await section.getByRole("button", { name: "Add refill schedule" }).click();
  const form = section.getByRole("form", { name: "Add refill schedule" });
  await expect(form.getByRole("button", { name: "Friday" })).toHaveAttribute("aria-pressed", "false");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Monday" })).toBeFocused();

  await form.getByRole("button", { name: "Monday" }).click();
  await form.getByLabel("Time").fill("07:00");
  await page.evaluate(() => { window.__scheduleRefusal = [409, "schedule_arrived"]; });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toContainText("is there after all, so nothing was sent");

  // The robot went offline: neither the save nor the read after it works.
  await page.evaluate(() => { window.__scheduleRefusal = [503, "robot_unavailable"]; window.__schedulesUnread = true; });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toContainText("Couldn't read the robot's schedules");
  await expect(form.getByLabel("Time")).toHaveValue("07:00");
});

test("a floor without a sink location says why no refill can be added", async ({ page }) => {
  await page.addInitScript(() => { window.__noSink = true; });
  const section = await openSchedules(page, [REFILL]);
  await expect(section).toContainText("first save this floor's sink location in the Matic app");
  await expect(section.getByRole("button", { name: "Add refill schedule" })).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Change Water refill" })).toBeVisible();
});
