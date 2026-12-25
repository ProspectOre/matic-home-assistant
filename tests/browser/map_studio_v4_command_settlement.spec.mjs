// A Stop, Pause or Resume the robot carried out must not hold the next command.
// The other half, a command whose outcome is unknown, is in
// map_studio_v4_acceptance.spec.mjs.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { robotPicker } from "./map_studio_v4_space_nav.mjs";

const HISTORY = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));
const STATUS = "/api/matic_robot/motion_status/synthetic-entry";

async function mount(page, { activity = "cleaning", run = null, second = false } = {}) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      "vacuum.synthetic": { state: activity, last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
      ...(second ? { "vacuum.synthetic_b": { state: "docked", last_reported: new Date(Date.now() - 600_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry-b" } } } : {}),
      ...(run ? {
        "sensor.synthetic_cleaning_history": { state: "ready", attributes: { ...HISTORY, run: { ...HISTORY.run, ...run } } },
        "sensor.synthetic_current_room": { state: "Kitchen", attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
      } : {}),
    },
  });
  await page.evaluate((status) => {
    const panel = window.__panelFixture.createPanel(), hass = panel.hass;
    window.statusReads = 0;
    panel.hass = { ...hass, fetchWithAuth: (url, init) => {
      if (url !== status) return hass.fetchWithAuth(url, init);
      window.statusReads += 1;
      return Promise.resolve(new Response(JSON.stringify({ quiet: true })));
    } };
    document.body.append(panel);
  }, STATUS);
  const panel = page.locator(panelTag);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", activity });
  return panel;
}

const button = (panel, name) => panel.getByRole("button", { name, exact: true }).first();
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service));
const snapshot = (panel) => panel.evaluate((element) => {
  const { command, activity, unconfirmedStart, notice } = element.getWorkspaceSnapshot();
  return { command, activity, unconfirmedStart, notice: notice?.key ?? null };
});
const holds = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => /^matic\.(start|stop|toggle)\./u.test(key)).sort());

/** Home Assistant's next states: the vacuum's new activity, the run's new fields, or neither. */
const report = (panel, { activity, run } = {}) => panel.evaluate((element, { activity, run }) => {
  const states = structuredClone(element.hass.states);
  if (activity) Object.assign(states["vacuum.synthetic"], { state: activity, last_reported: new Date().toISOString() });
  if (run) Object.assign(states["sensor.synthetic_cleaning_history"].attributes.run, run);
  element.hass = { ...element.hass, states };
}, { activity, run });

const settled = (activity) => ({ command: "idle", activity, unconfirmedStart: false, notice: null });

for (const activity of ["cleaning", "paused"]) test(`a Stop from ${activity} settles when the robot turns for home and allows the next clean @safety`, async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page, { activity });
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await expect(panel.locator(".now-bar").first()).toContainText("Stopping");
  await page.clock.fastForward(3_000);
  await report(panel, { activity: "returning" });
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
  await page.clock.fastForward(5_000);
  await report(panel, { activity: "docked" });
  // Past the settle timer, and docked long enough for Home Assistant's last report to go stale.
  await page.clock.fastForward(300_000);
  await report(panel);
  await expect.poll(() => snapshot(panel)).toEqual(settled("docked"));
  await expect(button(panel, "Check robot status")).toHaveCount(0);
  expect(await holds(page)).toEqual([]);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning", "clean_room_sequence"]);
});

test("a Stop the robot carries out after the wait clears its own warning @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await page.clock.fastForward(16_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", unconfirmedStart: true });
  await report(panel, { activity: "returning" });
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
});

test("a robot that turns for home before Home Assistant replies settles with the reply @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await page.clock.fastForward(2_000);
  await report(panel, { activity: "returning" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "settling", activity: "returning", unconfirmedStart: true });
  await page.evaluate(() => window.__panelFixture.releaseService());
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
});

test("a Stop without a reply keeps its hold when the robot turns for home @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await page.evaluate(() => window.__panelFixture.rejectService());
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", unconfirmedStart: true });
  await page.clock.fastForward(2_000);
  await report(panel, { activity: "returning" });
  await page.clock.fastForward(2_000);
  await report(panel, { activity: "docked" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", activity: "docked", unconfirmedStart: true });
  await expect(button(panel, "Clean everything")).toHaveAttribute("aria-disabled", "true");
});

test("an accepted Stop never settles another tab's newer command @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await page.clock.fastForward(1_000);
  await page.evaluate(() => localStorage.setItem("matic.stop.synthetic-entry", String(Date.now())));
  await page.clock.fastForward(1_000);
  await report(panel, { activity: "returning" });
  await page.clock.fastForward(10_000);
  await report(panel, { activity: "docked" });
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", activity: "docked", unconfirmedStart: true });
  expect(await page.evaluate(() => window.statusReads)).toBe(0);
  expect(await holds(page)).toContain("matic.stop.synthetic-entry");
});

test("a Stop that settles in the tab that sent it frees the other open tab @safety", async ({ page, context }) => {
  const panel = await mount(page);
  const other = await mount(await context.newPage());
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => snapshot(other)).toMatchObject({ command: "failed", unconfirmedStart: true });
  // The other tab hears that the robot is home, but not what the Stop's reply was.
  await report(other, { activity: "returning" });
  await expect.poll(() => snapshot(other)).toMatchObject({ command: "failed", activity: "returning", unconfirmedStart: true });
  await report(panel, { activity: "returning" });
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
  await expect.poll(() => snapshot(other)).toEqual(settled("returning"));
});

test("a paused and resumed clean leaves nothing that blocks the next one @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(panel, "Pause").click();
  await expect.poll(() => calls(page)).toEqual(["pause"]);
  await page.clock.fastForward(2_000);
  await report(panel, { activity: "paused" });
  await expect.poll(() => snapshot(panel)).toEqual(settled("paused"));
  await expect.poll(() => holds(page)).toEqual([]);
  await page.clock.fastForward(30_000);
  await report(panel, { activity: "paused" });
  await button(panel, "Resume").click();
  await expect.poll(() => calls(page)).toEqual(["pause", "send_command"]);
  await page.clock.fastForward(2_000);
  await report(panel, { activity: "cleaning" });
  await expect.poll(() => holds(page)).toEqual([]);
  await page.clock.fastForward(300_000);
  await report(panel, { activity: "docked" });
  await page.clock.fastForward(300_000);
  await report(panel);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["pause", "send_command", "clean_room_sequence"]);
  // A long-docked robot is asked directly before it starts.
  expect(await page.evaluate(() => window.statusReads)).toBe(1);
});

test("Finish after this room settles on the plan's phase, without a warning @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page, { run: { smart_stop_enabled: true } });
  await button(panel, "Finish after this room").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await report(panel, { run: { smart_stop_phase: "finishing_room" } });
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  // Home Assistant sends states whenever anything in the home changes.
  await page.clock.fastForward(20_000);
  await report(panel);
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  expect(await holds(page)).toEqual([]);
  // Stopping now is a new command, which only the robot's own report settles.
  await button(panel, "Stop now and dock").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning", "stop_intelligent_cleaning"]);
  await page.clock.fastForward(1_000);
  await report(panel);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "settling", unconfirmedStart: true });
  await report(panel, { activity: "returning", run: { outcome: "stopped", smart_stop_phase: null } });
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
});

for (const outcome of ["releaseService", "rejectService"]) test(`the plan's phase offers Stop now before Home Assistant replies, whatever the reply (${outcome}) @safety`, async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page, { run: { smart_stop_enabled: true } });
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Finish after this room").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await report(panel, { run: { smart_stop_phase: "finishing_room" } });
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  await expect(button(panel, "Stop now and dock")).toBeEnabled();
  // The late reply is about a command that has settled.
  await page.evaluate((name) => window.__panelFixture[name](), outcome);
  await page.clock.fastForward(20_000);
  await report(panel);
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  await button(panel, "Stop now and dock").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning", "stop_intelligent_cleaning"]);
});

for (const held of [false, true]) test(`a Stop settles after a look at another robot ${held ? "and leaves that robot's hold" : "without a hold"} @safety`, async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page, { second: true });
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  // The other robot's start, sent earlier and never confirmed.
  const other = await page.evaluate((write) => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("matic.start.")).replace("synthetic-entry", "synthetic-entry-b");
    if (write) localStorage.setItem(key, String(Date.now() - 60_000));
    return key;
  }, held);
  const select = async (entryId) => {
    await (await robotPicker(page)).selectOption(entryId);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().selection.entryId)).toBe(entryId);
  };
  await select("synthetic-entry-b");
  await expect.poll(() => snapshot(panel)).toMatchObject({ activity: "docked", unconfirmedStart: held });
  await page.clock.fastForward(3_000);
  await report(panel, { activity: "returning" });
  await select("synthetic-entry");
  await expect.poll(() => snapshot(panel)).toEqual(settled("returning"));
  await page.clock.fastForward(20_000);
  await report(panel, { activity: "docked" });
  await expect.poll(() => snapshot(panel)).toEqual(settled("docked"));
  expect(await holds(page)).toEqual(held ? [other] : []);
});

test("a settlement chunk that cannot load leaves the hold in place @safety", async ({ page }) => {
  await page.clock.install();
  await page.route("**/map_studio_v4/chunks/motion-status-*.js", (route) => route.abort());
  const panel = await mount(page);
  await button(panel, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await page.clock.fastForward(3_000);
  await report(panel, { activity: "returning" });
  await page.clock.fastForward(16_000);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", unconfirmedStart: true });
  await expect(button(panel, "Clean everything")).toHaveAttribute("aria-disabled", "true");
});
