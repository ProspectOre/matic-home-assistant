// A full bag stops the robot where it stands. The Now bar says how to go on, and
// offers the way home to a robot that no longer has a clean to carry on with.
import { expect, test } from "@playwright/test";
import { catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const VACUUM = "vacuum.synthetic";
const STATUS = "/api/matic_robot/motion_status/synthetic-entry";
const DOCK = { domain: "vacuum", service: "return_to_base", target: { entity_id: VACUUM } };
const HELD = "The robot still holds its clean. Fix what it reports, press Resume in the Matic app, then send it home.";
const PROBLEM = "The robot reports a problem, so it can't go home. Fix it, then try again.";

async function mount(page, { activity = "error", alert = "bag_full", administrator = true, work = {}, answers = [] } = {}) {
  await page.clock.install();
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      [VACUUM]: { state: activity, last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
      "sensor.synthetic_robot_alert": { state: alert, attributes: { matic_entry_id: "synthetic-entry", matic_metric: "robot_alert", alerts: [alert] } },
    },
  });
  await page.evaluate(({ administrator, entries, status, answers }) => {
    window.__panelFixture.setCatalogEntries(entries);
    const panel = window.__panelFixture.createPanel(), hass = panel.hass;
    panel.hass = { ...hass, user: { ...hass.user, is_admin: administrator }, fetchWithAuth: (url, init) => url === status && answers.length
      ? Promise.resolve(new Response(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]))) : hass.fetchWithAuth(url, init) };
    document.body.append(panel);
  }, { administrator, entries: [{ ...catalogEntry(), ...work }], status: STATUS, answers });
  return page.locator(panelTag);
}

const bar = (panel) => panel.getByRole("region", { name: "Robot status and action" });
const dock = (panel) => bar(panel).getByRole("button", { name: "Send to dock", exact: true });
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service, target }) => ({ domain, service, target })));
const snapshot = (panel) => panel.evaluate((element) => {
  const { command, unconfirmedStart, notice } = element.getWorkspaceSnapshot();
  return { command, held: !!unconfirmedStart, notice: notice?.key ?? null };
});
const show = (panel, activity, alert) => panel.evaluate((element, { activity, alert, vacuum }) => {
  const states = structuredClone(element.hass.states);
  Object.assign(states[vacuum], { state: activity, last_reported: new Date().toISOString() });
  Object.assign(states["sensor.synthetic_robot_alert"], { state: alert });
  states["sensor.synthetic_robot_alert"].attributes.alerts = alert === "none" ? [] : [alert];
  element.hass = { ...element.hass, states };
}, { activity, alert, vacuum: VACUUM });
const refuse = (page, key) => page.evaluate((key) => window.__panelFixture.rejectService(0,
  Object.assign(new Error("refused"), { translation_domain: "matic_robot", translation_key: key })), key);

for (const administrator of [true, false]) {
  const who = administrator ? "an administrator" : "a household member";
  test(`a clean held by a full bag tells ${who} to press Resume after the change`, async ({ page }) => {
    const panel = await mount(page, { activity: "paused", administrator });
    await expect(bar(panel).locator(".now-title")).toHaveText("Bag is full");
    await expect(bar(panel).locator(".now-detail")).toHaveText("Replace the bag and close the lid. Then press Resume.");
    await expect(bar(panel).getByRole("button", { name: "Resume", exact: true })).toBeEnabled();
    await expect(dock(panel)).toHaveCount(0);
    await show(panel, "paused", "bag_missing");
    await expect(bar(panel).locator(".now-detail")).toHaveText("Insert the bag fully and close the lid.");
  });

  for (const [key, words] of [["dock_held_by_alert", HELD], ["dock_held_by_problem", PROBLEM]]) {
    test(`${who} reads why the robot can't go home, and can ask again (${key}) @safety`, async ({ page }) => {
      const panel = await mount(page, { administrator });
      await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
      await dock(panel).click();
      await expect.poll(() => calls(page)).toEqual([DOCK]);
      await refuse(page, key);
      await expect(panel.getByText(words, { exact: true }).first()).toBeVisible();
      await expect(dock(panel)).toBeEnabled();
      await page.clock.fastForward(2_000);
      await dock(panel).click();
      await expect.poll(() => calls(page)).toEqual([DOCK, DOCK]);
    });
  }
}

test("a stopped robot with a full bag goes home, also while its Stop is still settling @safety", async ({ page }) => {
  const panel = await mount(page, { work: { stop_settle_pending: true } });
  await expect(bar(panel).locator(".now-title")).toHaveText("Bag is full");
  await dock(panel).click();
  await expect.poll(() => calls(page)).toEqual([DOCK]);
  await page.clock.fastForward(2_000);
  await show(panel, "returning", "none");
  await expect(bar(panel).locator(".now-title")).toHaveText("Returning to the dock");
  await expect.poll(() => snapshot(panel)).toEqual({ command: "idle", held: false, notice: null });
});

test("an open lid or another problem offers no trip home", async ({ page }) => {
  const panel = await mount(page);
  await expect(dock(panel)).toBeVisible();
  for (const alert of ["lid_open", "unknown", "none"]) {
    await show(panel, "error", alert);
    await expect(dock(panel), alert).toHaveCount(0);
  }
  await show(panel, "error", "bag_missing");
  await expect(dock(panel)).toBeVisible();
});

test("a Stop with a full bag is over once the robot stands there @safety", async ({ page }) => {
  const panel = await mount(page, { activity: "paused" });
  await panel.getByRole("button", { name: "Stop cleaning", exact: true }).first().click();
  await page.clock.fastForward(2_000);
  await show(panel, "error", "bag_full");
  await expect.poll(() => snapshot(panel)).toEqual({ command: "idle", held: false, notice: null });
  await expect(bar(panel).locator(".now-title")).toHaveText("Bag is full");
  await expect(dock(panel)).toBeEnabled();
});

test("a robot that never left says so, and can be sent again @safety", async ({ page }) => {
  const panel = await mount(page, { answers: [{ quiet: false, answered: true, working: "error" }] });
  await dock(panel).click();
  await expect.poll(() => calls(page)).toEqual([DOCK]);
  for (let waited = 0; waited < 12; waited += 1) await page.clock.runFor(10_000);
  await expect(panel.getByText("The robot didn't go home. Check it, then try again.", { exact: true }).first()).toBeVisible();
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", held: false });
  await expect(dock(panel)).toBeEnabled();
});
