// Go to room leaves the robot standing in a room. The Now bar says which one
// and offers the way home.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const HISTORY = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));
const VACUUM = "vacuum.synthetic";
const DOCK = { domain: "vacuum", service: "return_to_base", data: {}, target: { entity_id: VACUUM } };

async function mount(page, { activity = "idle", room = "Kitchen", run = null, administrator = true } = {}) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      [VACUUM]: { state: activity, last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry", battery_level: 92 } },
      "sensor.synthetic_current_room": { state: room, attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
      ...(run ? { "sensor.synthetic_cleaning_history": { state: "ready", attributes: { ...HISTORY, run: { ...HISTORY.run, ...run } } } } : {}),
    },
  });
  await page.evaluate((administrator) => {
    const panel = window.__panelFixture.createPanel(), hass = panel.hass;
    panel.hass = { ...hass, user: { ...hass.user, is_admin: administrator } };
    document.body.append(panel);
  }, administrator);
  return page.locator(panelTag);
}

const nowBar = (panel) => panel.getByRole("region", { name: "Robot status and action" });
const dock = (panel) => nowBar(panel).getByRole("button", { name: "Send to dock", exact: true });
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service, data, target }) => ({ domain, service, data, target })));
const snapshot = (panel) => panel.evaluate((element) => {
  const { command, activity, unconfirmedStart } = element.getWorkspaceSnapshot();
  return { command, activity, unconfirmedStart };
});
const report = (panel, activity, attributes = {}) => panel.evaluate((element, { activity, vacuum, attributes }) => {
  const states = structuredClone(element.hass.states);
  Object.assign(states[vacuum].attributes, attributes);
  Object.assign(states[vacuum], { state: activity, last_reported: new Date().toISOString() });
  element.hass = { ...element.hass, states };
}, { activity, vacuum: VACUUM, attributes });

test("a drive to a spot or a room is not called a return to the dock", async ({ page }) => {
  const panel = await mount(page, { activity: "docked" });
  const title = nowBar(panel).locator(".now-title");
  for (const [going_to, text] of [["spot", "Going to the spot"], ["viewpoint", "Going to the spot"], ["room", "Going to the room"],
    ["sink", "Heading to the sink"], [null, "Returning to the dock"]]) {
    await report(panel, "returning", { going_to });
    await expect(title).toHaveText(text);
    await expect(nowBar(panel).locator(".now-detail")).toHaveText("92% battery");
  }
});

test("a robot stuck during a photo check says so instead of Taking photos", async ({ page }) => {
  const panel = await mount(page, { activity: "docked" });
  const title = nowBar(panel).locator(".now-title");
  for (const activity of ["returning", "idle"]) {
    await report(panel, activity, { going_to: "photo" });
    await expect(title).toHaveText("Taking photos");
  }
  await report(panel, "error", { going_to: "photo" });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().activity)).toBe("problem");
  await expect(title).not.toHaveText("Taking photos");
});

test("a parked robot names its room and goes home from the Now bar @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await expect(nowBar(panel).locator(".now-title")).toHaveText("In Kitchen");
  await expect(nowBar(panel).locator(".now-detail")).toHaveText("92% battery");
  await expect(nowBar(panel).locator(".now-actions button")).toHaveText(["Send to dock"]);
  await dock(panel).click();
  await expect.poll(() => calls(page)).toEqual([DOCK]);
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Returning to the dock");
  await expect(nowBar(panel).locator(".now-detail")).toHaveText("Waiting for the robot");
  await page.clock.fastForward(2_000);
  await report(panel, "returning");
  await expect.poll(() => snapshot(panel)).toEqual({ command: "idle", activity: "returning", unconfirmedStart: false });
  await expect(nowBar(panel).locator(".now-detail")).toHaveText("92% battery");
  await page.clock.fastForward(20_000);
  await report(panel, "docked");
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Docked");
  await expect(nowBar(panel).locator(".now-actions button")).toHaveCount(0);
  // The trip home leaves nothing that holds the next clean.
  await panel.getByRole("button", { name: "Clean everything", exact: true }).first().click();
  await expect.poll(async () => (await calls(page)).map(({ service }) => service)).toEqual(["return_to_base", "clean_room_sequence"]);
});

test("a dock request without a reply asks for a check and is not sent again @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await dock(panel).click();
  await expect.poll(() => calls(page)).toEqual([DOCK]);
  await expect(dock(panel)).toHaveCount(0);
  await page.evaluate(() => window.__panelFixture.rejectService());
  await expect.poll(() => snapshot(panel)).toEqual({ command: "failed", activity: "idle", unconfirmedStart: true });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Command unconfirmed");
  await expect(panel.getByRole("button", { name: "Check robot status", exact: true })).toBeVisible();
  expect(await calls(page)).toEqual([DOCK]);
});

test("the last clean keeps its result under where the robot stands", async ({ page }) => {
  const panel = await mount(page, { run: { outcome: "failed", completed_room_count: 1 } });
  const lastClean = panel.getByRole("button", { name: /^Last clean/ });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("In Kitchen");
  await expect(lastClean).toHaveText(/Didn't finish · 1 of 3 rooms done/);
  await expect(dock(panel)).toBeVisible();
  await report(panel, "docked");
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Docked");
  await expect(lastClean).toHaveText(/Didn't finish · 1 of 3 rooms done/);
  await expect(dock(panel)).toHaveCount(0);
});

test("a parked robot outside the named rooms is Ready and can still go home", async ({ page }) => {
  const panel = await mount(page, { room: "unknown" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Ready");
  await expect(dock(panel)).toBeVisible();
});

test("only a parked robot on the live map is offered the dock", async ({ page }) => {
  const panel = await mount(page);
  await expect(dock(panel)).toBeVisible();
  for (const activity of ["docked", "cleaning", "paused", "returning", "error"]) {
    await report(panel, activity);
    await expect(dock(panel), activity).toHaveCount(0);
  }
  await report(panel, "idle");
  await expect(dock(panel)).toBeVisible();
  await panel.getByRole("combobox", { name: "Choose floor" }).selectOption({ label: "Loft" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Saved map");
  await expect(dock(panel)).toHaveCount(0);
});

test("a household member can send a parked robot home", async ({ page }) => {
  const panel = await mount(page, { administrator: false });
  await expect(nowBar(panel).getByRole("button")).toHaveText(["Send to dock"]);
  await dock(panel).click();
  await expect.poll(() => calls(page)).toEqual([DOCK]);
  await report(panel, "returning");
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Returning to the dock");
  await expect(dock(panel)).toHaveCount(0);
});
