// What Matic Map does when the robot, the network or Home Assistant drops out
// of a clean, and when somebody else changes it.
import { expect } from "@playwright/test";
import { cleaningPanel, entity, openMaticMap, panelIsFree, received, robotIs, runEnds, runIsUnderWay, statusBar, test, workspaceDiagnostics, workspaceState } from "./live_robot.mjs";

const pageShows = async (page, activity) =>
  expect.poll(async () => (await workspaceState(page))?.activity, { timeout: 60_000 }).toBe(activity);
const action = (page, name) => statusBar(page).getByRole("button", { name, exact: true });

async function cleanBothRooms(page, robot) {
  await cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true }).click();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  await runIsUnderWay(page);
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
  // The gap can last about a second, too short for a check once a second to be sure of it.
  await statusBar(page).evaluate((bar) => {
    const { hass } = document.querySelector("home-assistant");
    hass.connection.addEventListener("disconnected", () => { window.sawRestart = true; });
    window.shown = new Set();
    new MutationObserver(() => window.shown.add(bar.querySelector(".now-title")?.textContent.trim()))
      .observe(bar, { subtree: true, childList: true, characterData: true });
    return hass.callService("homeassistant", "restart").catch(() => null);
  });
  await expect.poll(() => page.evaluate(() => window.sawRestart === true), { timeout: 60_000 }).toBe(true);
  // The robot finishes a room while nobody is watching.
  await robot.step("finish_room");
  await expect.poll(async () => (await workspaceState(page))?.host?.connected, { timeout: 90_000 }).toBe(true);
  await pageShows(page, "cleaning");
  await expect(action(page, "Pause")).toBeEnabled({ timeout: 60_000 });
  expect(await received(robot)).toBe(sent);
  // Home Assistant lists the robot for a while before it has its state: the page waits, and never asks for a robot.
  const shown = await page.evaluate(() => [...window.shown]);
  expect(shown).toContain("Reconnecting to Home Assistant");
  for (const wrong of ["Connect a robot", "Map unavailable", "Map is read-only"]) expect(shown).not.toContain(wrong);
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

test("a full bag is named, and the clean goes on once it is replaced", async ({ page, robot }) => {
  await cleanBothRooms(page, robot);
  await robot.step("bag_full");
  await expect(statusBar(page).getByText("Bag is full")).toBeVisible({ timeout: 90_000 });
  await expect(statusBar(page).getByText("Replace the bag and close the lid.")).toBeVisible();
  await expect(action(page, "Resume")).toBeEnabled();
  await robot.step("bag_replaced");
  await expect(statusBar(page).getByText("Cleaning Kitchen")).toBeVisible({ timeout: 60_000 });
  await finish(page, robot);
  await runEnds(page, "completed");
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
  const previews = [];
  let hold = false;
  const people = [page, other];
  await Promise.all(people.map(async (person) => {
    await person.routeWebSocket("**/api/websocket", (socket) => {
      const server = socket.connectToServer();
      let queue;
      let preview;
      socket.onMessage((message) => {
        // HA requires increasing request IDs on each connection. Nothing can
        // pass a held preview, even if another subscription starts meanwhile.
        if (queue) {
          queue.push(message);
          return;
        }
        const { id, type, domain, service } = JSON.parse(String(message));
        if (!hold || type !== "call_service" || domain !== "matic_robot" || service !== "preview_room_sequence") {
          server.send(message);
          return;
        }
        queue = [message];
        preview = { person, id, send() {
          for (const pending of queue) server.send(pending);
          queue = undefined;
        } };
        previews.push(preview);
      });
      server.onMessage((message) => {
        if (preview && preview.success === undefined) {
          for (const reply of [JSON.parse(String(message))].flat()) {
            if (reply.type === "result" && reply.id === preview.id) preview.success = reply.success;
          }
        }
        socket.send(message);
      });
    });
    // Routing applies to new connections only.
    await openMaticMap(person);
  }));
  await cleanBothRooms(page, robot);
  await pageShows(other, "cleaning");
  await action(page, "Pause").click();
  await robotIs(robot, "paused");
  await expect(action(other, "Resume")).toBeEnabled({ timeout: 30_000 });
  await statusBar(other).getByRole("button", { name: /^Stop/u }).click();
  await robotIs(robot, "returning");
  await expect(action(page, "Resume")).toHaveCount(0, { timeout: 30_000 });
  await robot.step("arrive_at_dock");
  for (const person of people) await pageShows(person, "docked");

  // Hold both previews so the faster browser cannot start and remove the
  // other user's button before its click lands. Keep both real start paths.
  hold = true;
  const sent = await received(robot);
  const start = (person) => cleaningPanel(person).getByRole("button", { name: "Clean everything", exact: true });
  for (const person of people) await expect(start(person)).toBeEnabled({ timeout: 40_000 });
  await Promise.all(people.map((person) => start(person).click()));
  await expect.poll(() => previews.length, { timeout: 20_000 }).toBe(2);
  expect(new Set(previews.map(({ person }) => person)).size).toBe(2);
  const pending = () => Promise.all(people.map(async p => (await workspaceDiagnostics(p))?.actionsPending));
  expect(await pending()).toEqual([1, 1]);
  hold = false;
  for (const request of previews) request.send();
  await expect.poll(() => previews.map(({ success }) => success)).toEqual([true, true]);
  await expect.poll(pending, { timeout: 30_000 }).toEqual([0, 0]);
  await robotIs(robot, "cleaning");
  for (const person of people) await pageShows(person, "cleaning");
  expect(await received(robot)).toBe(sent + 1);
  await finish(page, robot);
  await pageShows(other, "docked");
  expect(await received(robot)).toBe(sent + 1);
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

test("a start whose answer is lost is stopped, not sent twice, and the panel frees itself", async ({ page, robot }) => {
  const everything = cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true });
  const sent = await received(robot);
  await robot.step("lose_next_reply");
  await everything.click();
  // The start, then the stop and the way home, since the run can't be followed.
  await robotIs(robot, "returning");
  await expect.poll(() => received(robot)).toBe(sent + 3);
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  // It asks nobody to check the robot, and frees itself once the robot is home.
  await panelIsFree(page);
  expect(await received(robot)).toBe(sent + 3);
});
