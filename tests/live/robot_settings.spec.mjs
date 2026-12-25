// Everything Robot settings changes, from the page to the robot and back.
import { expect } from "@playwright/test";
import { cleaningPanel, entity, openMaticMap, received, test } from "./live_robot.mjs";

const settings = (page) => page.getByRole("region", { name: "Robot settings", exact: true });

async function openSettings(page) {
  await page.locator(".robot-name").click();
  await expect(cleaningPanel(page).getByRole("heading", { name: "Robot settings", exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await openMaticMap(page);
  await openSettings(page);
});

test("the robot, its floor and a room take new names and give them back", async ({ page, robot }) => {
  await settings(page).getByRole("button", { name: /^Names/u }).click();
  const rename = async (from, to) => {
    await settings(page).getByRole("button", { name: `Rename ${from}`, exact: true }).click();
    await settings(page).getByRole("textbox").fill(to);
    await settings(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(settings(page).getByRole("button", { name: `Rename ${to}`, exact: true })).toBeVisible({ timeout: 15_000 });
  };
  const names = async () => {
    const { name, rooms } = await robot.state();
    return { name, rooms };
  };

  await rename("Simulated Matic", "Dusty");
  await expect(page.locator(".robot-name")).toHaveAccessibleName(/Dusty/u);
  await rename("Floor 7", "Downstairs");
  await rename("Study", "Library");
  expect(await names()).toEqual({ name: "Dusty", rooms: ["Kitchen", "Library"] });
  // Home Assistant's own room list follows without a reload.
  await expect.poll(async () => Object.values((await entity(page, "^vacuum\\.")).attributes.rooms).sort()).toEqual(["Kitchen", "Library"]);

  await rename("Library", "Study");
  await rename("Downstairs", "Floor 7");
  await rename("Dusty", "Simulated Matic");
  expect(await names()).toEqual({ name: "Simulated Matic", rooms: ["Kitchen", "Study"] });
});

test("mopping and pet-waste settings change on the robot", async ({ page, robot }) => {
  for (const [name, channel, pattern] of [
    ["Double-pass mopping", "deep_mop_override_setting_command", "^switch\\..*deep_mop"],
    ["Pet-waste avoidance", "petwaste_enabled_command", "^switch\\..*pet_waste"],
  ]) {
    const control = settings(page).getByRole("switch", { name, exact: true });
    await expect(control).not.toBeChecked();
    await control.click();
    await expect(control).toBeChecked({ timeout: 15_000 });
    expect((await entity(page, pattern)).state).toBe("on");
    await control.click();
    await expect(control).not.toBeChecked({ timeout: 15_000 });
    expect(await received(robot, channel)).toBe(2);
  }
});

test("cleaning defaults last after a reload", async ({ page }) => {
  const mode = () => settings(page).getByRole("combobox", { name: "Default cleaning mode" });
  const coverage = () => settings(page).getByRole("combobox", { name: "Default vacuum coverage" });
  // A field waits while Home Assistant saves the other one.
  const choose = async (field, label) => {
    await expect(field()).toBeEnabled();
    await field().selectOption({ label });
    await expect(field().locator("option:checked")).toHaveText(label);
  };
  await choose(mode, "Vacuum");
  await choose(coverage, "Quick");

  await openMaticMap(page);
  await openSettings(page);
  await expect(mode().locator("option:checked")).toHaveText("Vacuum");
  await expect(coverage().locator("option:checked")).toHaveText("Quick");

  await choose(mode, "Vacuum and mop");
  await choose(coverage, "Optimal");
});

test("a cleaning and a refill schedule are added, switched off, changed and removed", async ({ page, robot }) => {
  await robot.step("save_sink_location");
  await openMaticMap(page);
  await openSettings(page);
  await settings(page).getByRole("button", { name: /^Schedules/u }).click();
  // The week's days are list items too; only a schedule's own row has a switch.
  const row = (name) => settings(page).getByRole("listitem").filter({ hasText: name, has: page.getByRole("switch") });
  const save = settings(page).getByRole("button", { name: "Save", exact: true });
  const add = settings(page).getByRole("button", { name: "Add", exact: true });

  await add.click();
  const form = settings(page).getByRole("form", { name: "New schedule" });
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

  await settings(page).getByRole("button", { name: "Change Weekend tidy" }).click();
  const change = settings(page).getByRole("form");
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
    await settings(page).getByRole("button", { name: `Change ${name}` }).click();
    await settings(page).getByRole("button", { name: "Remove schedule", exact: true }).click();
    await settings(page).getByRole("group", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove schedule", exact: true }).click();
    // The page goes back to the list once the robot has removed it.
    await expect(add).toBeVisible({ timeout: 20_000 });
    await expect(row(name)).toHaveCount(0);
  }
  // The robot's own sample is still there. It has no switch: only the Matic app can change it.
  await expect(settings(page).getByRole("listitem").filter({ hasText: "This one can only be changed in the Matic app." })).toContainText("Live schedule sample");
});
