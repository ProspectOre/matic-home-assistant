// What the Now bar says between a Stop and the drive home, and between a start
// and the robot leaving its dock: Home Assistant's states and the map's entry
// arrive apart, so either can be the older one.
import { expect, test } from "@playwright/test";
import { catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const RUNNING = { plan_running: true, runner_locked: true, native_session_active: true };

async function mount(page, activity, work) {
  await page.clock.install();
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      "vacuum.synthetic": { state: activity, last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
    },
  });
  await page.evaluate((entries) => {
    window.__panelFixture.setCatalogEntries(entries);
    document.body.append(window.__panelFixture.createPanel());
  }, [{ ...catalogEntry(), ...work }]);
  const panel = page.locator(panelTag);
  await expect.poll(() => read(panel)).toMatchObject({ command: "idle", activity });
  return panel;
}

const read = (panel) => panel.evaluate((element) => {
  const { command, activity } = element.getWorkspaceSnapshot();
  return { command, activity };
});
const title = (panel) => panel.locator(".now-title").first();
const report = (panel, activity) => panel.evaluate((element, state) => {
  const states = structuredClone(element.hass.states);
  Object.assign(states["vacuum.synthetic"], { state, last_reported: new Date().toISOString() });
  element.hass = { ...element.hass, states };
}, activity);
const readCatalog = async (page, change) => {
  await page.evaluate((entries) => window.__panelFixture.setCatalogEntries(entries), [{ ...catalogEntry(), ...change }]);
  await page.clock.runFor(5_100);
};

test("after a Stop the robot is on its way home, though the map still shows the clean @safety", async ({ page }) => {
  const panel = await mount(page, "cleaning", RUNNING);
  // The map rereads its entry every 5 seconds. Hold the clock, so a slow run can't reread it before the test says so.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await panel.getByRole("button", { name: "Stop cleaning", exact: true }).first().click();
  await expect(title(panel)).toHaveText("Stopping");
  await page.clock.runFor(1_000);
  await report(panel, "idle");
  await expect.poll(() => read(panel)).toEqual({ command: "idle", activity: "idle" });
  await expect(title(panel)).toHaveText("Returning to the dock");
  await readCatalog(page, { ...RUNNING, stop_settle_pending: true });
  await expect(title(panel)).toHaveText("Returning to the dock");
});

test("a new map during a Stop leaves the Stop in place @safety", async ({ page }) => {
  const panel = await mount(page, "cleaning", RUNNING);
  await panel.getByRole("button", { name: "Stop cleaning", exact: true }).first().click();
  await expect(title(panel)).toHaveText("Stopping");
  await readCatalog(page, { ...RUNNING, map_session_key: "c".repeat(64) });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey)).toBe("c".repeat(64));
  expect(await read(panel)).toEqual({ command: "settling", activity: "cleaning" });
  await expect(title(panel)).toHaveText("Stopping");
  await expect(panel.getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  // The Stop still settles with the robot's own report.
  await report(panel, "returning");
  await expect.poll(() => read(panel)).toEqual({ command: "idle", activity: "returning" });
});

test("a start says so until the robot leaves its dock, though its run is already saved", async ({ page }) => {
  const panel = await mount(page, "docked", {});
  await panel.getByRole("button", { name: "Clean everything", exact: true }).first().click();
  await expect(title(panel)).toHaveText("Starting");
  // A start that isn't sent within 3 seconds is taken back, so the clock waits for it.
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await readCatalog(page, RUNNING);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.planRunning)).toBe(true);
  await expect(title(panel)).toHaveText("Starting");
  await expect(panel.getByRole("button", { name: "Stop cleaning", exact: true }).first()).toBeEnabled();
});
