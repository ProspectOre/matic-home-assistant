// Robot settings' Matic app schedules: list them, turn one on or off, and
// remove one after a question (schedule_edit_view.py).
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const EVERY_DAY = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const row = (changes) => ({
  id: "0a", revision: "1", name: "Morning", enabled: true, editable: true, weekdays: EVERY_DAY, minute: 480,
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
  await expect(question).toContainText("Home Assistant can't bring it back");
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
  [[503, "robot_unavailable"], "This change wasn't sent. Check that the robot is online, then try again."],
  [[504, "schedule_unconfirmed"], "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again."],
  // A reply this page can't read leaves the outcome open.
  [[500, "Internal Server Error"], "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again."],
]) {
  test(`a ${refusal[0]} answer says what happened and shows the robot's own state`, async ({ page }) => {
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
  await expect(section.getByRole("status")).toHaveText("The robot has no schedules. Add one in the Matic app.");
  const toggle = section.getByRole("button", { name: /^Matic app schedules/ });
  await toggle.click();
  await page.evaluate(() => { window.__schedulesUnread = true; });
  await toggle.click();
  await expect(section.getByRole("status")).toHaveText("Couldn’t read the robot's schedules. Check that the robot is online, then try again.");
  await page.evaluate((rows) => { window.__schedulesUnread = false; window.__schedules = rows; }, SCHEDULES);
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("switch", { name: "Morning" })).toBeVisible();
});
