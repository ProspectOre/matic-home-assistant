// Reloads, Back and lost connections in the middle of what a person asked for.
import { expect } from "@playwright/test";
import { fitMap, selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { callWS, cleaningPanel, entity, openMaticMap, panelIsFree, received, robotIs, statusBar, tapMap, test, workspaceState } from "./live_robot.mjs";

const pageShows = (page, activity) =>
  expect.poll(async () => (await workspaceState(page))?.activity, { timeout: 60_000 }).toBe(activity);
const online = (page, connected) =>
  expect.poll(async () => (await workspaceState(page))?.host?.connected, { timeout: 60_000 }).toBe(connected);
const everything = (page) => cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true });
const action = (page, name) => statusBar(page).getByRole("button", { name });
const STOP = /^Stop/u;

// WebKit's offline emulation leaves WebSockets alone, so these tests carry
// Home Assistant's socket themselves and refuse it while the page is offline.
const link = { down: false, socket: null, sent: [] };

async function connection(page, up) {
  link.down = !up;
  await page.context().setOffline(!up);
  if (!up) await link.socket.close({ code: 3000, reason: "connection lost" });
}

async function reachDock(page, robot) {
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  await expect(everything(page)).toBeEnabled({ timeout: 40_000 });
}

// A failed test must not leave the robot out for the next one.
test.afterEach(async ({ page, robot }) => {
  const { phase } = await robot.state();
  if (phase === "docked") return;
  link.down = false;
  await page.context().setOffline(false);
  if (phase !== "returning") {
    await page.goto("/matic-map");
    await pageShows(page, "cleaning");
    await callWS(page, { type: "call_service", domain: "vacuum", service: "return_to_base", target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
    await robotIs(robot, "returning");
  }
  await robot.step("arrive_at_dock");
});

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

/** The page has sent this action. It loads the code that sends it first, which can take a while. */
const asked = (service) =>
  expect.poll(() => link.sent.some((message) => message.includes(`"${service}"`)), { timeout: 30_000 }).toBe(true);

test.beforeEach(async ({ page }) => {
  test.setTimeout(200_000);
  link.down = false;
  link.sent = [];
  await page.routeWebSocket("**/api/websocket", (socket) => {
    if (link.down) return void socket.close({ code: 3000, reason: "offline" });
    link.socket = socket;
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      link.sent.push(String(message));
      server.send(message);
    });
  });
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
  await expect.poll(() => received(robot)).toBeGreaterThan(sent + 1);
  await page.reload();
  await robotIs(robot, "returning");
  const stopped = await received(robot);
  await robot.step("arrive_at_dock");
  await pageShows(page, "docked");
  // A reload before the reply leaves the Stop unconfirmed; Home then offers the check that clears it.
  await panelIsFree(page);
  expect(await received(robot)).toBe(stopped);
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
  await connection(page, false);
  await pause.click({ timeout: 1_000, noWaitAfter: true }).catch(() => null);
  await online(page, false);
  await page.waitForTimeout(3_000);
  await connection(page, true);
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
  await connection(page, false);
  await save.click({ timeout: 1_000 }).catch(() => null);
  await online(page, false);
  await page.waitForTimeout(3_000);
  await connection(page, true);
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
  await asked("delete_plan");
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
  await asked("save_plan");
  await page.waitForTimeout(100);
  await openMaticMap(page);
  await expect.poll(() => plans(page), { timeout: 30_000 }).toEqual(["Reloaded"]);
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
  await expect.poll(async () => (await robot.state()).zones, { timeout: 30_000 }).toBe(1);
  await page.reload();
  await openMap();
  expect((await robot.state()).zones).toBe(1);
  // The robot confirms the zone a few seconds after the reload.
  const remove = page.getByRole("button", { name: /^Remove/u });
  await expect(async () => {
    await tapMap(page, ...SPOT);
    await expect(remove).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await remove.click();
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

test("a double press on Done closes the plan editor and runs nothing", async ({ page, robot }) => {
  const panel = cleaningPanel(page);
  await callWS(page, { type: "call_service", domain: "matic_robot", service: "save_plan",
    service_data: { name: "Pressed twice", rooms: [{ room: "Kitchen" }] }, target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
  try {
    const sent = await received(robot);
    await spaceTab(page, "Plans").click();
    await panel.getByRole("button", { name: /^Pressed twice/u }).first().click();
    await panel.getByRole("button", { name: "Done", exact: true }).dblclick({ delay: 40 });
    await expect(panel.getByRole("button", { name: "Run Pressed twice", exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    expect(await received(robot)).toBe(sent);
  } finally {
    await callWS(page, { type: "call_service", domain: "matic_robot", service: "delete_plan",
      service_data: { plan: "Pressed twice" }, target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
  }
});
