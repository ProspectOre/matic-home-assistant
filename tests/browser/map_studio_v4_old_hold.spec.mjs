// A command mark an earlier page left behind clears by itself once the robot
// says it is at rest. What must keep holding is in map_studio_v4_acceptance.spec.mjs.
import { expect, test } from "@playwright/test";
import { installPanelFixture, loadsSettled } from "./map_studio_v4_panel_fixture.mjs";

const STATUS = "/api/matic_robot/motion_status/synthetic-entry";
const START = `matic.start.${JSON.stringify(["synthetic-user", "synthetic-entry"])}`;
const MINUTE = 60_000;

/** A page opened ``reported`` ms after the robot's last report, with marks left ``marks[key]`` ms ago. */
async function open(page, { activity = "docked", reported = 4 * MINUTE, marks = {}, quiet = [true], alert = "none" } = {}) {
  await page.clock.install();
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      "vacuum.synthetic": { state: activity, last_reported: new Date(Date.now() - reported).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.synthetic_robot_alert": { state: alert, attributes: { matic_entry_id: "synthetic-entry", matic_metric: "robot_alert" } },
    },
  });
  await page.evaluate(({ status, marks, quiet }) => {
    const panel = window.__panelFixture.createPanel(), hass = panel.hass;
    for (const [key, age] of Object.entries(marks)) {
      localStorage.setItem(key.replace("synthetic-user", hass.user.id), String(Date.now() - age));
    }
    window.statusReads = 0;
    panel.hass = { ...hass, fetchWithAuth: (url, init) => {
      if (url !== status) return hass.fetchWithAuth(url, init);
      const answer = quiet[Math.min(window.statusReads++, quiet.length - 1)];
      return Promise.resolve(new Response(JSON.stringify({ quiet: answer === true, answered: answer !== "silent", working: ["cleaning", "paused"].includes(answer) ? answer : null })));
    } };
    document.body.append(panel);
  }, { status: STATUS, marks, quiet });
  await loadsSettled(page);
  return page.locator(panelTag);
}

const button = (panel, name) => panel.getByRole("button", { name, exact: true }).first();
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service));
const reads = (page) => page.evaluate(() => window.statusReads);
const marksLeft = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => /^matic\.(start|stop|toggle)\./u.test(key)));
const snapshot = (panel) => panel.evaluate((element) => {
  const { command, activity, unconfirmedStart, notice, coherence } = element.getWorkspaceSnapshot();
  return { command, activity, held: !!unconfirmedStart, notice: notice?.key ?? null, coherence };
});

for (const [what, marks] of [
  ["start", { [START]: 160 * MINUTE }],
  ["Stop", { "matic.stop.synthetic-entry": 160 * MINUTE }],
  ["Pause", { "matic.toggle.synthetic-entry": 160 * MINUTE }],
  ["start and Stop", { [START]: 170 * MINUTE, "matic.stop.synthetic-entry": 160 * MINUTE }],
]) test(`an old ${what} mark clears without a press once the robot says it is docked @safety`, async ({ page }) => {
  const panel = await open(page, { marks });
  await expect.poll(() => snapshot(panel)).toEqual({ command: "idle", activity: "docked", held: false, notice: null, coherence: "current" });
  await expect(button(panel, "Check robot status")).toHaveCount(0);
  await expect(button(panel, "Stop cleaning")).toHaveCount(0);
  expect(await marksLeft(page)).toEqual([]);
  expect(await reads(page)).toBe(1);
  expect(await calls(page)).toEqual([]);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
});

test("an old mark holds while the robot is busy, and the check goes on by itself @safety", async ({ page }) => {
  const panel = await open(page, { marks: { [START]: 160 * MINUTE }, quiet: [false, false, true] });
  await expect.poll(() => reads(page)).toBe(1);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true, coherence: "current" });
  await expect(button(panel, "Stop cleaning")).toBeEnabled();
  await expect(button(panel, "Clean everything")).toHaveAttribute("aria-disabled", "true");
  await button(panel, "Clean everything").click({ force: true });
  expect(await calls(page)).toEqual([]);
  await expect(panel.getByText("Checking the robot", { exact: true }).first()).toBeVisible();
  await page.clock.fastForward(6_000);
  await expect.poll(() => reads(page)).toBe(2);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  await page.clock.fastForward(11_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
  expect(await calls(page)).toEqual([]);
});

test("a robot that doesn't answer is named on every tab, blocks only starts, and is asked again @safety", async ({ page }) => {
  const panel = await open(page, { marks: { [START]: 160 * MINUTE }, quiet: ["silent", "silent", true] });
  await expect(panel.getByText("The robot isn't answering. Matic Map keeps trying.").first()).toBeVisible();
  for (const tab of ["Home", "Photos", "Activity", "Plans"]) {
    await panel.getByRole("tab", { name: tab, exact: true }).click();
    await expect(panel.getByRole("button", { name: /check robot status/iu })).toHaveCount(0);
    await expect(panel.getByText("Command unconfirmed")).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/held-${tab}.png` });
  }
  expect(await calls(page)).toEqual([]);
  await page.clock.fastForward(6_000);
  await expect.poll(() => reads(page)).toBe(2);
  await page.clock.fastForward(11_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
});

test("an unanswered start is never sent twice, Stop still works, and the hold ends by itself @safety", async ({ page }) => {
  const panel = await open(page, { quiet: [true, false, true] });
  await page.evaluate(() => window.__panelFixture.failNextService("clean_room_sequence", new Error("Connection lost")));
  await button(panel, "Clean everything").click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  await button(panel, "Clean everything").click({ force: true });
  expect(await calls(page)).toEqual(["clean_room_sequence"]);
  // The robot is not asked while it may still be about to start.
  const before = await reads(page);
  await page.clock.fastForward(10_000);
  expect(await reads(page)).toBe(before);
  await expect(button(panel, "Stop cleaning")).toBeEnabled();
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "stop_intelligent_cleaning"]);
  // The robot is busy at first. The next question counts from its answer, so time moves on until the hold ends.
  await expect.poll(async () => {
    await page.clock.fastForward(5_000);
    return snapshot(panel);
  }).toMatchObject({ command: "idle", held: false });
  expect(await reads(page)).toBe(before + 2);
  expect(await marksLeft(page)).toEqual([]);
  expect(await calls(page)).toEqual(["clean_room_sequence", "stop_intelligent_cleaning"]);
});

test("a start the robot never took says so, and the next press sends it again @safety", async ({ page }) => {
  const panel = await open(page);
  await page.evaluate(() => window.__panelFixture.failNextService("clean_room_sequence", new Error("Connection lost")));
  await button(panel, "Clean everything").click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  await page.clock.fastForward(21_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false, notice: "v4_notice_not_started" });
  expect(await calls(page)).toEqual(["clean_room_sequence"]);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "clean_room_sequence"]);
});

for (const [away, leave, back] of [
  ["asleep for an hour", () => {}, () => {}],
  ["hidden", () => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); },
    () => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); }],
  ["disconnected", () => { const panel = window.__heldPanel; panel.hass = { ...panel.hass, connected: false }; },
    () => { const panel = window.__heldPanel; panel.hass = { ...panel.hass, connected: true }; }],
]) test(`a page ${away} after a lost start doesn't say the robot didn't start @safety`, async ({ page }) => {
  const panel = await open(page);
  await panel.evaluate((element) => { window.__heldPanel = element; });
  await page.evaluate(() => window.__panelFixture.failNextService("clean_room_sequence", new Error("Connection lost")));
  await button(panel, "Clean everything").click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  await loadsSettled(page);
  await page.evaluate(leave);
  // The robot may have cleaned and docked by now, and this page saw none of it.
  await page.clock.fastForward(away === "asleep for an hour" ? 60 * MINUTE : 25_000);
  await page.evaluate(back);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false, notice: null });
  expect(await calls(page)).toEqual(["clean_room_sequence"]);
});

test("a recent mark is not checked until the robot has had time to start @safety", async ({ page }) => {
  const panel = await open(page, { marks: { [START]: 2_000 } });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true, coherence: "current" });
  await page.clock.fastForward(10_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  expect(await reads(page)).toBe(0);
  await page.clock.fastForward(10_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
  expect(await reads(page)).toBe(1);
});

test("a mark never clears while the robot is on its way home @safety", async ({ page }) => {
  const panel = await open(page, { activity: "returning", marks: { [START]: 160 * MINUTE } });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true, coherence: "current" });
  await page.clock.fastForward(5 * MINUTE);
  expect(await reads(page)).toBe(0);
  expect(await snapshot(panel)).toMatchObject({ command: "failed", held: true });
});

test("a clean paused for minutes offers Resume on a reopened page and sends it @safety", async ({ page }) => {
  const panel = await open(page, { activity: "paused", reported: 10 * MINUTE, marks: { [START]: 30 * MINUTE } });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", activity: "paused", held: false });
  await button(panel, "Resume").click();
  await expect.poll(() => calls(page)).toEqual(["send_command"]);
  expect(await reads(page)).toBe(0);
});

for (const [activity, action, service, title, alert] of [
  ["paused", "Resume", "send_command", "Paused"], ["cleaning", "Pause", "pause", "Cleaning"], ["paused", "Resume", "send_command", "Bag is full", "bag_full"],
]) {
  test(`a lost command on a robot still ${activity}${alert ? " with a full bag" : ""} lets ${action} through once the robot says so @safety`, async ({ page }) => {
    const panel = await open(page, { activity, alert, reported: 10 * MINUTE, marks: { "matic.stop.synthetic-entry": 2_000 }, quiet: ["silent", activity] });
    await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", activity, held: true });
    await expect(button(panel, action)).toBeDisabled();
    await expect(button(panel, "Stop cleaning")).toBeEnabled();
    // The status keeps naming the work, and says under it why the button waits.
    const status = panel.locator(".now-bar").first();
    await expect(status).toContainText(title);
    await expect(status.getByText("Waiting for the robot", { exact: true })).toBeVisible();
    await page.clock.fastForward(20_000);
    await expect.poll(() => reads(page)).toBe(1);
    await expect(button(panel, action)).toBeDisabled();
    await expect(status.getByText("The robot isn't answering. Matic Map keeps trying.", { exact: true })).toBeVisible();
    await page.clock.fastForward(6_000);
    await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
    expect(await marksLeft(page)).toEqual([]);
    await expect(status.getByText("Waiting for the robot", { exact: true })).toHaveCount(0);
    if (alert) await expect(status.getByText("Replace the bag and close the lid. Then press Resume.", { exact: true })).toBeVisible();
    await button(panel, action).click();
    await expect.poll(() => calls(page)).toEqual([service]);
  });
}

for (const activity of ["docked", "cleaning"]) {
  test(`a check that can't load asks for a reload on a robot ${activity}, and Stop still works @safety`, async ({ page }) => {
    await page.route("**/map_studio_v4/chunks/motion-status-*.js", (route) => route.abort());
    const panel = await open(page, { activity, marks: { [START]: 1_000, "matic.stop.synthetic-entry": 1_000 } });
    const status = panel.locator(".now-bar").first();
    await expect(status).toContainText(activity === "docked" ? "Couldn't check the robot" : "Cleaning");
    await expect(status.getByText("Reload the page to try again.", { exact: true })).toBeVisible();
    await expect(panel.getByText("Checking the robot", { exact: true })).toHaveCount(0);
    expect(await reads(page)).toBe(0);
    await button(panel, "Stop cleaning").click();
    await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  });
}

for (const [answer, sent] of [["paused", ["send_command"]], ["cleaning", []], ["silent", []], [true, []]]) {
  test(`a Resume that never took ${sent.length ? "is sent again" : "stays unsent"} on a reloaded page when the robot says ${answer} @safety`, async ({ page }) => {
    const panel = await open(page, { activity: "paused", reported: 10 * MINUTE, quiet: [answer] });
    // The claim the lost Resume left is newer than the paused report.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open("matic.motion", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("claims");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const write = open.result.transaction("claims", "readwrite");
        write.objectStore("claims").put({ at: Date.now() - 60_000, activity: "paused" }, "synthetic-entry");
        write.oncomplete = () => { open.result.close(); resolve(); };
      };
    }));
    await button(panel, "Resume").click();
    await expect.poll(() => reads(page)).toBeGreaterThan(0);
    if (sent.length) await expect.poll(() => calls(page)).toEqual(sent);
    else {
      await expect.poll(async () => (await snapshot(panel)).notice).not.toBeNull();
      expect(await calls(page)).toEqual([]);
    }
  });
}

for (const [activity, action, service, notice] of [
  ["cleaning", "Stop cleaning", "stop_intelligent_cleaning", "v4_notice_not_stopped"],
  ["paused", "Stop cleaning", "stop_intelligent_cleaning", "v4_notice_not_stopped"],
  ["cleaning", "Pause", "pause", "v4_notice_not_paused"],
  ["paused", "Resume", "send_command", "v4_notice_not_resumed"],
]) test(`a lost ${action} on a robot still ${activity} says it came to nothing, and the next press sends it @safety`, async ({ page }) => {
  const panel = await open(page, { activity, reported: 10 * MINUTE, quiet: [activity] });
  await page.evaluate((service) => window.__panelFixture.failNextService(service, new Error("Connection lost")), service);
  await button(panel, action).click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", held: true });
  await loadsSettled(page);
  await page.clock.fastForward(21_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false, notice });
  expect(await calls(page)).toEqual([service]);
  await button(panel, action).click();
  await expect.poll(() => calls(page)).toEqual([service, service]);
});

test("a second hold also says that the check can't load @safety", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/motion-status-*.js", (route) => route.abort());
  const panel = await open(page, { reported: 5 * MINUTE });
  const reload = panel.locator(".now-bar").first().getByText("Reload the page to try again.", { exact: true });
  const lose = async (service, action) => {
    await page.evaluate((name) => window.__panelFixture.failNextService(name, new Error("Connection lost")), service);
    await button(panel, action).click();
    await expect(reload).toBeVisible();
  };
  await lose("clean_room_sequence", "Clean everything");
  await page.clock.fastForward(3_000);
  await panel.evaluate((element) => {
    const states = structuredClone(element.hass.states);
    Object.assign(states["vacuum.synthetic"], { state: "cleaning", last_reported: new Date().toISOString() });
    element.hass = { ...element.hass, states };
  });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
  await expect(reload).toHaveCount(0);
  await lose("pause", "Pause");
});

test("a clean that ended within seconds does not hold the next start @safety", async ({ page }) => {
  const panel = await open(page, { reported: 5 * MINUTE });
  const report = (activity) => panel.evaluate((element, state) => {
    const states = structuredClone(element.hass.states);
    Object.assign(states["vacuum.synthetic"], { state, last_reported: new Date().toISOString() });
    element.hass = { ...element.hass, states };
  }, activity);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.clock.fastForward(3_000);
  await report("cleaning");
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
  await page.clock.fastForward(9_000);
  await report("docked");
  await page.clock.fastForward(20_000);
  const before = await reads(page);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "clean_room_sequence"]);
  // The robot was asked first: its report is too close to the last start.
  expect(await reads(page)).toBe(before + 1);
});

test("a start whose own code can't load sends nothing and holds nothing @safety", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/motion-reservation-*.js", (route) => route.abort());
  const panel = await open(page, { reported: 1_000 });
  await button(panel, "Clean everything").click();
  await expect(panel.getByText("Command not sent. Try again.", { exact: true }).first()).toBeVisible();
  expect(await snapshot(panel)).toMatchObject({ command: "idle", held: false });
  await expect(button(panel, "Clean everything")).toBeEnabled();
  expect(await calls(page)).toEqual([]);
});
