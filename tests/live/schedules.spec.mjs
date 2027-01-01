// Schedules in Plans: the robot's own, and the plans Home Assistant starts.
import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { liveTimeZone } from "./clock.mjs";
import { cleaningPanel, entity, openMaticMap, received, robotIs, runEnds, runIsUnderWay, test } from "./live_robot.mjs";

test("the live job stays on one local day even when it starts just before midnight UTC", () => {
  for (let hour = 0; hour < 24; hour++) {
    const start = new Date(Date.UTC(2026, 11, 27, hour, 59, 52));
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: liveTimeZone(start) });
    expect(day.format(start.getTime() + 20 * 60_000)).toBe(day.format(start));
  }
});

const openPlans = async (page) => {
  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  return cleaningPanel(page);
};
const openSchedules = async (page) => {
  const panel = await openPlans(page);
  await panel.getByRole("button", { name: /^Schedules/u }).click();
  await expect(panel.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
  return panel;
};
const scheduleRow = (page, name) => cleaningPanel(page).getByRole("listitem").filter({ hasText: name, has: page.getByRole("switch") });

test.beforeEach(() => { test.setTimeout(240_000); });

test("the robot's own cleaning and refill schedules are added, switched off, changed and removed", async ({ page, robot }) => {
  await robot.step("save_sink_location");
  const panel = await openSchedules(page);
  // The week's days are list items too; only a schedule's own row has a switch.
  const row = (name) => scheduleRow(page, name);
  const save = panel.getByRole("button", { name: "Save", exact: true });
  const add = panel.getByRole("button", { name: "Add", exact: true });

  await add.click();
  const form = panel.getByRole("form", { name: "New schedule" });
  // A saved plan makes Plan the default. This schedule runs on the robot.
  await form.getByRole("button", { name: "Rooms", exact: true }).click();
  await form.getByRole("checkbox", { name: "Kitchen" }).check();
  await form.getByRole("button", { name: "Saturday" }).click();
  await form.getByRole("textbox", { name: "Time" }).fill("09:30");
  await form.getByRole("textbox", { name: /^Name/u }).fill("Weekend tidy");
  await save.click();
  await expect(row("Weekend tidy")).toContainText("Saturday at 9:30 AM", { timeout: 20_000 });
  expect(await received(robot, "edit_schedule")).toBe(1);

  const enabled = row("Weekend tidy").getByRole("switch");
  await expect(enabled).toBeChecked();
  await enabled.click();
  await expect(enabled).not.toBeChecked({ timeout: 20_000 });

  await panel.getByRole("button", { name: "Change Weekend tidy" }).click();
  const change = panel.getByRole("form");
  await change.getByRole("textbox", { name: /^Name/u }).fill("Sunday tidy");
  await change.getByRole("checkbox", { name: "Study" }).check();
  await save.click();
  await expect(row("Sunday tidy")).toContainText("Study", { timeout: 20_000 });
  await expect(row("Weekend tidy")).toHaveCount(0);

  await add.click();
  await form.getByRole("button", { name: "Water refill" }).click();
  await form.getByRole("button", { name: "Monday" }).click();
  await form.getByRole("textbox", { name: "Time" }).fill("18:15");
  await save.click();
  await expect(row("Monday at 6:15 PM")).toBeVisible({ timeout: 20_000 });

  for (const name of ["Sunday tidy", "Water refill"]) {
    await panel.getByRole("button", { name: `Change ${name}` }).click();
    await panel.getByRole("button", { name: "Remove schedule", exact: true }).click();
    await panel.getByRole("group", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove schedule", exact: true }).click();
    // The page goes back to the list once the robot has removed it.
    await expect(add).toBeVisible({ timeout: 20_000 });
    await expect(row(name)).toHaveCount(0);
  }
  // The robot's own sample is still there. It has no switch: only the Matic app can change it.
  await expect(panel.getByRole("listitem").filter({ hasText: "This one can only be changed in the Matic app." })).toContainText("Live schedule sample");
});

test("Home Assistant starts a scheduled plan at its time, and the schedule goes with the plan", async ({ page, robot }) => {
  const panel = await openPlans(page);
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  await panel.getByRole("textbox", { name: "Plan name" }).fill("Timed tidy");
  await panel.getByRole("checkbox", { name: "Include Study" }).check();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  // Once saved, the plan's page can schedule it.
  await expect(panel.getByRole("button", { name: /^Run on a schedule/u })).toBeVisible({ timeout: 30_000 });
  await openSchedules(page);
  await panel.getByRole("button", { name: "Add", exact: true }).click();

  // The browser shares Home Assistant's time zone. Leave two minutes to save.
  const due = await page.evaluate(() => new Date(Date.now() + 120_000).toTimeString().slice(0, 5));
  await panel.getByRole("combobox", { name: "Plan", exact: true }).selectOption({ label: "Timed tidy" });
  await panel.getByRole("button", { name: "Every day", exact: true }).click();
  await panel.getByRole("textbox", { name: "Time" }).fill(due);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(scheduleRow(page, "Timed tidy")).toContainText("Every day at", { timeout: 20_000 });
  await expect.poll(async () => (await entity(page, "^calendar\\."))?.attributes.matic_next_run?.name).toBe("Timed tidy");

  await expect.poll(async () => (await robot.state()).phase, { timeout: 180_000 }).toBe("cleaning");
  await runIsUnderWay(page);
  await robot.step("finish_room");
  await robot.step("finish_session");
  await robot.step("arrive_at_dock");
  await robotIs(robot, "docked");
  await runEnds(page, "completed");

  await openMaticMap(page);
  await spaceTab(page, "Activity").click();
  await panel.getByRole("button", { name: /Timed tidy/u }).first().click();
  await expect(panel.getByText("Started by its schedule")).toBeVisible();

  await openPlans(page);
  await panel.getByRole("button", { name: /^Timed tidy/u }).first().click();
  await expect(panel.getByRole("heading", { name: "Schedule", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "More actions" }).click();
  await panel.getByRole("menuitem", { name: /^Delete/u }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Delete/u }).click();
  await expect(panel.getByRole("button", { name: /^Timed tidy/u })).toHaveCount(0, { timeout: 30_000 });
  await openSchedules(page);
  await expect(scheduleRow(page, "Timed tidy")).toHaveCount(0);
});
