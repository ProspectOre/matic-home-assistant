// An open lid in the middle of a plan, and a room the Matic app drew again.
import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { callWS, cleaningPanel, entity, openMaticMap, received, robotIs, runEnds, runIsUnderWay, statusBar, test } from "./live_robot.mjs";

const roomIds = async (page) => Object.fromEntries(
  Object.entries((await entity(page, "^vacuum\\.")).attributes.rooms ?? {}).map(([id, name]) => [name, id]));

async function finish(page, robot, rooms) {
  await runIsUnderWay(page);
  for (let room = 0; room < rooms; room++) await robot.step("finish_room");
  await robot.step("finish_session");
  await robot.step("arrive_at_dock");
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  await openMaticMap(page);
});

test("an open lid is named during a plan, and the plan goes on once it is closed", async ({ page, robot }) => {
  const vacuum = (await entity(page, "^vacuum\\.")).id;
  const action = (service, data) => callWS(page, {
    type: "call_service", domain: "matic_robot", service, service_data: data, target: { entity_id: vacuum },
  });
  await action("save_plan", { name: "Lid check", rooms: [{ room: "Kitchen" }, { room: "Study" }] });
  try {
    const bar = statusBar(page);
    await spaceTab(page, "Plans").click();
    await cleaningPanel(page).getByRole("button", { name: "Run Lid check", exact: true }).click();
    await robotIs(robot, "cleaning");
    await expect(bar.getByText("Cleaning Kitchen")).toBeVisible({ timeout: 30_000 });
    const sent = await received(robot);
    for (let time = 0; time < 2; time++) {
      await robot.step("open_lid");
      await expect(bar.getByText("Lid is open")).toBeVisible({ timeout: 30_000 });
      await expect(bar.getByText("Close the lid to carry on.")).toBeVisible();
      expect((await entity(page, "^vacuum\\.")).state).toBe("paused");
      await robot.step("close_lid");
      await expect(bar.getByText("Cleaning Kitchen")).toBeVisible({ timeout: 30_000 });
      await expect(bar.getByText("Lid is open")).toHaveCount(0);
    }
    await robot.step("leave_lid");
    await finish(page, robot, 2);
    await runEnds(page, "completed");
    expect(await received(robot)).toBe(sent);
    await expect(bar.getByText("Docked", { exact: true })).toBeVisible({ timeout: 40_000 });
  } finally {
    await robot.step("leave_lid");
    await action("delete_plan", { plan: "Lid check" });
  }
});

test("a room drawn again keeps today's reached limit and is skipped", async ({ page, robot }) => {
  const panel = cleaningPanel(page);
  const everything = panel.getByRole("button", { name: "Clean everything", exact: true });
  const underway = async () => {
    await everything.click();
    await robotIs(robot, "cleaning");
    await expect(statusBar(page).getByText("Cleaning Kitchen")).toBeVisible({ timeout: 30_000 });
  };
  await underway();
  // Matic Map takes a report as the end of a clean only 20 seconds after its start.
  await page.waitForTimeout(21_000);
  await finish(page, robot, 2);
  await runEnds(page, "completed");

  const openStudy = async () => {
    await page.goto("about:blank");
    await openMaticMap(page);
    await spaceTab(page, "Plans").click();
    await panel.getByText("Daily clean limits", { exact: true }).click();
    const id = (await roomIds(page)).Study;
    await panel.locator(`[data-limit-room="${id}"] summary`).first().click();
    return panel.getByRole("group", { name: "Daily clean limit for Study", exact: true });
  };
  const old = (await roomIds(page)).Study;
  let limit = await openStudy();
  const choice = (name) => limit.getByRole("button", { name, exact: true });
  try {
    await choice("1").click({ timeout: 20_000 });
    await expect(choice("1")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
    // The clean's own report can reach the page after the limit does.
    await expect(limit.getByRole("listitem")).not.toHaveCount(0, { timeout: 20_000 });
    const counted = await limit.getByRole("listitem").allTextContents();

    await robot.step("recreate_study");
    // A page that read the map less than 10 seconds ago leaves it for the next opening.
    await expect(async () => {
      await page.goto("about:blank");
      await openMaticMap(page);
      await expect.poll(async () => (await roomIds(page)).Study, { timeout: 12_000 }).not.toBe(old);
    }).toPass({ timeout: 60_000 });
    limit = await openStudy();
    await expect(choice("1")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
    expect(await limit.getByRole("listitem").allTextContents()).toEqual(counted);

    await page.goto("about:blank");
    await openMaticMap(page);
    await expect(everything).toBeEnabled({ timeout: 40_000 });
    await underway();
    expect((await robot.state()).plan).toEqual(["Kitchen"]);
    await finish(page, robot, 1);
    await runEnds(page, "completed");
  } finally {
    limit = await openStudy();
    await choice("No limit").click({ timeout: 20_000 });
    await expect(choice("No limit")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  }
});
