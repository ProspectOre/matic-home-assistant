// Reloads, Back and lost connections in the middle of what a person asked for.
import { expect } from "@playwright/test";
import { fitMap, selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { callWS, cleaningPanel, openMaticMap, received, robotIs, statusBar, tapMap, test, workspaceState } from "./live_robot.mjs";

const pageShows = (page, activity) =>
  expect.poll(async () => (await workspaceState(page))?.activity, { timeout: 60_000 }).toBe(activity);
const online = (page, connected) =>
  expect.poll(async () => (await workspaceState(page))?.host?.connected, { timeout: 60_000 }).toBe(connected);
const everything = (page) => cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true });
const action = (page, name) => statusBar(page).getByRole("button", { name });
const STOP = /^Stop/u;

async function dropConnection(page) {
  await page.context().setOffline(true);
  await page.evaluate(() => document.querySelector("home-assistant").hass.connection.socket.close());
}

async function reachDock(page, robot) {
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  await expect(everything(page)).toBeEnabled({ timeout: 40_000 });
}

async function plans(page) {
  const { entry_id: entry } = await callWS(page, { type: "config_entries/get", domain: "matic_robot" }).then(([entry]) => entry);
  const url = await page.evaluate(async (id) => {
    const { hass } = document.querySelector("home-assistant");
    const { entries } = await hass.callApi("GET", "matic_robot/slam_entries");
    return (entries.find(({ entry_id }) => entry_id === id) ?? entries[0]).plans_url;
  }, entry);
  return page.evaluate((path) => document.querySelector("home-assistant").hass
    .callApi("GET", path.replace(/^\/api\//u, "")).then(({ plans }) => plans.map(({ name }) => name)), url);
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(200_000);
  await openMaticMap(page);
});

test("a reload just after starting or stopping sends the robot nothing more", async ({ page, robot }) => {
  const sent = await received(robot);
  await everything(page).click();
  await expect.poll(() => received(robot)).toBeGreaterThan(sent);
  await page.reload();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  expect(await received(robot)).toBe(sent + 1);
  await expect(action(page, STOP)).toBeEnabled({ timeout: 30_000 });

  await action(page, STOP).click();
  await page.waitForTimeout(150);
  await page.reload();
  await reachDock(page, robot);
});

test("a double click starts one clean and stops it once", async ({ page, robot }) => {
  const sent = await received(robot);
  await everything(page).dblclick();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  expect(await received(robot)).toBe(sent + 1);
  await expect(action(page, STOP)).toBeEnabled({ timeout: 30_000 });
  await action(page, STOP).dblclick();
  await reachDock(page, robot);
});

test("Back from another page finds the running clean live", async ({ page, robot }) => {
  await everything(page).click();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  await page.goto("about:blank");
  await robot.step("finish_room");
  await page.goBack();
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning Study" })).toBeVisible({ timeout: 60_000 });
  await expect(action(page, STOP)).toBeEnabled({ timeout: 30_000 });
  await action(page, STOP).click();
  await reachDock(page, robot);
});

test("a tap as the connection drops is not sent later", async ({ page, robot }) => {
  await everything(page).click();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  const pause = action(page, "Pause");
  await expect(pause).toBeEnabled({ timeout: 30_000 });
  const sent = await received(robot);
  await dropConnection(page);
  await pause.click({ timeout: 1_000, noWaitAfter: true }).catch(() => null);
  await online(page, false);
  await page.waitForTimeout(3_000);
  await page.screenshot({ path: test.info().outputPath("offline.png") });
  await page.context().setOffline(false);
  await online(page, true);
  await expect(pause).toBeEnabled({ timeout: 60_000 });
  expect(await received(robot)).toBe(sent);
  expect((await robot.state()).phase).toBe("cleaning");
  await action(page, STOP).click();
  await reachDock(page, robot);
});

test("a plan being written outlasts a lost connection and is saved once", async ({ page }) => {
  const panel = cleaningPanel(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  const name = panel.getByRole("textbox", { name: "Plan name" });
  const save = panel.getByRole("button", { name: "Save", exact: true });
  await name.fill("Interrupted");
  await panel.getByRole("checkbox", { name: "Include Kitchen" }).check();
  await expect(save).toBeEnabled();
  await dropConnection(page);
  await save.click({ timeout: 1_000 }).catch(() => null);
  await online(page, false);
  await page.waitForTimeout(3_000);
  await page.screenshot({ path: test.info().outputPath("offline.png") });
  await page.context().setOffline(false);
  await online(page, true);
  await expect(name).toHaveValue("Interrupted");
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await save.dblclick();
  await expect.poll(() => plans(page), { timeout: 30_000 }).toEqual(["Interrupted"]);

  // Deleted once, though the page went away before the answer.
  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: /^Interrupted/u }).first().click();
  await panel.getByRole("button", { name: "More actions" }).click();
  await panel.getByRole("menuitem", { name: /^Delete/u }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Delete/u }).click();
  await page.waitForTimeout(100);
  await openMaticMap(page);
  await expect.poll(() => plans(page), { timeout: 30_000 }).toEqual([]);
});

test("a reload while a plan is saved leaves one plan", async ({ page }) => {
  const panel = cleaningPanel(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  await panel.getByRole("textbox", { name: "Plan name" }).fill("Reloaded");
  await panel.getByRole("checkbox", { name: "Include Kitchen" }).check();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForTimeout(100);
  await page.reload();
  await expect.poll(() => plans(page), { timeout: 30_000 }).toEqual(["Reloaded"]);
  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  await expect(panel.getByRole("button", { name: "Run Reloaded", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: /^Reloaded/u }).first().click();
  await panel.getByRole("button", { name: "More actions" }).click();
  await panel.getByRole("menuitem", { name: /^Delete/u }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Delete/u }).click();
  await expect.poll(() => plans(page), { timeout: 30_000 }).toEqual([]);
});

test("a reload while a zone is added shows the zone once", async ({ page, robot }) => {
  const SPOT = [3.4, 1.1];
  const openMap = async () => { await openMaticMap(page); await selectMapView(page, "2D photo"); await fitMap(page); };
  await openMap();
  await tapMap(page, ...SPOT);
  await page.getByRole("button", { name: "Add a zone", exact: true }).click();
  const form = page.getByRole("region", { name: "Add a zone", exact: true });
  await form.getByRole("radio", { name: "No-go zone" }).check();
  await form.getByRole("button", { name: "Add zone", exact: true }).click();
  await expect.poll(async () => (await robot.state()).zones).toBe(1);
  await page.reload();
  await openMap();
  expect((await robot.state()).zones).toBe(1);
  await tapMap(page, ...SPOT);
  await page.getByRole("button", { name: /^Remove/u }).click();
  await page.getByRole("button", { name: "Remove zone", exact: true }).last().click();
  await expect.poll(async () => (await robot.state()).zones, { timeout: 30_000 }).toBe(0);
});

test("a page left in the background catches up when it is seen again", async ({ page, robot }) => {
  const seen = (visible) => page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (visible ? "visible" : "hidden") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !visible });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
  await everything(page).click();
  await robotIs(robot, "cleaning");
  await pageShows(page, "cleaning");
  await seen(false);
  await robot.step("finish_room");
  await page.waitForTimeout(15_000);
  await seen(true);
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning Study" })).toBeVisible({ timeout: 30_000 });
  await expect(action(page, STOP)).toBeEnabled({ timeout: 30_000 });
  await action(page, STOP).click();
  await reachDock(page, robot);
});
