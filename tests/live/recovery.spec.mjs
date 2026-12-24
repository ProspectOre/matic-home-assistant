// What Matic Map does when the robot, the network or Home Assistant drops out
// of a clean, and when somebody else changes it.
import { expect } from "@playwright/test";
import { cleaningPanel, entity, openMaticMap, received, robotIs, runEnds, statusBar, test, workspaceState } from "./live_robot.mjs";

const pageShows = async (page, activity) =>
  expect.poll(async () => (await workspaceState(page))?.activity, { timeout: 60_000 }).toBe(activity);
const action = (page, name) => statusBar(page).getByRole("button", { name, exact: true });

async function cleanBothRooms(page, robot) {
  await cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true }).click();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
}

async function finish(page, robot) {
  while ((await robot.state()).phase === "cleaning" && (await robot.state()).current_area) await robot.step("finish_room");
  await robot.step("finish_session");
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(200_000);
  await openMaticMap(page);
});

test("a robot that drops off the network mid-clean is shown offline, then followed again", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  const sent = await received(robot);
  await robot.step("cut_link");
  try {
    await expect(statusBar(page).getByText("Robot offline")).toBeVisible({ timeout: 90_000 });
    await expect(action(page, "Pause")).toHaveCount(0);
  } finally {
    await robot.step("restore_link");
  }
  await expect(action(page, "Pause")).toBeEnabled({ timeout: 90_000 });
  // Coming back sends the robot nothing.
  expect(await received(robot)).toBe(sent);
  await finish(page, robot);
});

test("Home Assistant restarts in the middle of a clean and rejoins it", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  const sent = await received(robot);
  await page.evaluate(() => document.querySelector("home-assistant").hass.callService("homeassistant", "restart").catch(() => null));
  await expect.poll(async () => (await workspaceState(page))?.host?.connected, { timeout: 60_000 }).toBe(false);
  // The robot finishes a room while nobody is watching.
  await robot.step("finish_room");
  await expect.poll(async () => (await workspaceState(page))?.host?.connected, { timeout: 90_000 }).toBe(true);
  await pageShows(page, "cleaning");
  await expect(action(page, "Pause")).toBeEnabled({ timeout: 60_000 });
  expect(await received(robot)).toBe(sent);
  await finish(page, robot);
  await runEnds(page, "completed");
});

test("a water refill is named, and the clean goes on after it", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  await robot.step("run_dry");
  await expect(statusBar(page).getByText("Heading to the sink")).toBeVisible({ timeout: 60_000 });
  await robot.step("wait_at_sink");
  await expect(statusBar(page).getByText("Waiting for a water refill")).toBeVisible({ timeout: 60_000 });
  await robot.step("refill");
  await expect(statusBar(page).getByText("Cleaning Kitchen")).toBeVisible({ timeout: 60_000 });
  await finish(page, robot);
  await runEnds(page, "completed");
});

test("a full bag is named, ends the clean and clears once it is replaced", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  await robot.step("bag_full");
  await expect(statusBar(page).getByText("Bag is full")).toBeVisible({ timeout: 90_000 });
  await expect(statusBar(page).getByText("Replace the bag and close the lid.")).toBeVisible();
  await runEnds(page, "failed");
  await robot.step("bag_replaced");
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  await expect(cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled({ timeout: 40_000 });
});

test("a clean started in the Matic app shows here and can be stopped here", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  await robot.step("app_takes_over");
  await runEnds(page, "unverified");
  const sent = await received(robot);
  await expect(action(page, "Pause")).toBeEnabled({ timeout: 30_000 });
  expect((await robot.state()).phase).toBe("cleaning");
  expect(await received(robot)).toBe(sent);
  await statusBar(page).getByRole("button", { name: /^Stop/u }).click();
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
});

test("two people at once: one stops the clean the other paused, and both see it", async ({ page, browser, baseURL, robot }) => {
  const phone = await browser.newContext({ baseURL });
  const other = await phone.newPage();
  await openMaticMap(other);
  await cleanBothRooms(page, robot);
  await pageShows(other, "cleaning");
  await action(page, "Pause").click();
  await robotIs(robot, "paused");
  await expect(action(other, "Resume")).toBeEnabled({ timeout: 30_000 });
  await statusBar(other).getByRole("button", { name: /^Stop/u }).click();
  await robotIs(robot, "returning");
  await expect(action(page, "Resume")).toHaveCount(0, { timeout: 30_000 });
  await robot.step("arrive_at_dock");
  for (const person of [page, other]) await pageShows(person, "docked");

  // Both press Clean everything at the same moment: the robot gets one clean.
  const sent = await received(robot);
  for (const person of [page, other]) {
    await expect(cleaningPanel(person).getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled({ timeout: 40_000 });
  }
  await Promise.all([page, other].map((person) => cleaningPanel(person).getByRole("button", { name: "Clean everything", exact: true }).click()));
  await robotIs(robot, "cleaning");
  for (const person of [page, other]) await pageShows(person, "cleaning");
  expect(await received(robot)).toBe(sent + 1);
  await finish(page, robot);
  await phone.close();
});

test("a clean stopped in one tab leaves the other tab ready for the next", async ({ page, context, robot }) => {
  const other = await context.newPage();
  await openMaticMap(other);
  await cleanBothRooms(page, robot);
  await expect(action(other, "Pause")).toBeEnabled({ timeout: 30_000 });
  await statusBar(other).getByRole("button", { name: /^Stop/u }).click();
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");
  for (const tab of [page, other]) {
    await pageShows(tab, "docked");
    await expect(cleaningPanel(tab).getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled({ timeout: 40_000 });
  }
});

test("a start whose answer is lost is stopped, not sent twice, and a check frees the panel", async ({ page, robot }) => {
  const everything = cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true });
  const sent = await received(robot);
  await robot.step("lose_next_reply");
  await everything.click();
  // The start, then the stop and the way home, since the run can't be followed.
  await robotIs(robot, "returning");
  await expect.poll(() => received(robot)).toBe(sent + 3);
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  const check = cleaningPanel(page).getByRole("button", { name: "Check robot status", exact: true });
  await expect(check).toBeEnabled();
  // A page that never saw the brief clean holds for 20 seconds after the start, and a check before then is refused.
  await expect(async () => {
    if (await check.isVisible()) await check.click({ timeout: 1_000 });
    await expect(everything).toBeEnabled({ timeout: 3_000 });
  }).toPass({ timeout: 40_000 });
  expect(await received(robot)).toBe(sent + 3);
});
