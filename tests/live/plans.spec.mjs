// A saved plan's whole life: made, run, stopped, copied, changed and deleted.
import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { cleaningPanel, entity, openMaticMap, runEnds, runIsUnderWay, test } from "./live_robot.mjs";

const phase = async (robot) => (await robot.state()).phase;
const planButton = (page, name) => page.evaluate((name) => {
  const { states } = document.querySelector("home-assistant").hass;
  return Object.values(states).find((state) => state.entity_id.startsWith("button.") && state.attributes.friendly_name?.includes(name))?.entity_id ?? null;
}, name);

test("a plan is made, run to the end, copied, renamed and deleted", async ({ page, robot }) => {
  test.setTimeout(180_000);
  await openMaticMap(page);
  const panel = cleaningPanel(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  await panel.getByRole("textbox", { name: "Plan name" }).fill("Evening tidy");
  await panel.getByRole("checkbox", { name: "Include Kitchen" }).check();
  await panel.getByRole("checkbox", { name: "Include Study" }).check();
  await panel.getByRole("button", { name: "Save", exact: true }).click();

  // Home Assistant gives the plan a button of its own.
  await expect.poll(() => planButton(page, "Evening tidy"), { timeout: 30_000 }).not.toBeNull();
  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Run Evening tidy", exact: true }).click();
  await expect.poll(() => phase(robot), { timeout: 30_000 }).toBe("cleaning");
  expect((await robot.state()).plan).toHaveLength(2);
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning" })).toBeVisible();
  expect((await entity(page, "^vacuum\\.")).state).toBe("cleaning");
  await runIsUnderWay(page);
  for (let room = 0; room < 2; room++) await robot.step("finish_room");
  await robot.step("finish_session");
  await robot.step("arrive_at_dock");
  await runEnds(page, "completed");

  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: /^Evening tidy/u }).click();
  await panel.getByRole("button", { name: "More actions" }).click();
  await panel.getByRole("menuitem", { name: "Duplicate" }).click();
  await panel.getByRole("textbox", { name: "Plan name" }).fill("Morning tidy");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => planButton(page, "Morning tidy"), { timeout: 30_000 }).not.toBeNull();
  expect(await planButton(page, "Evening tidy")).not.toBeNull();

  for (const name of ["Morning tidy", "Evening tidy"]) {
    await openMaticMap(page);
    await spaceTab(page, "Plans").click();
    await panel.getByRole("button", { name: new RegExp(`^${name}`, "u") }).first().click();
    await panel.getByRole("button", { name: "More actions" }).click();
    await panel.getByRole("menuitem", { name: /^Delete/u }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Delete/u }).click();
    await expect.poll(() => planButton(page, name), { timeout: 30_000 }).toBeNull();
  }
});
