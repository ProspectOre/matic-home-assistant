import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const key = "matic_robot_home_shortcuts.synthetic-entry";
const userData = { [key]: { version: 2, pins: [], excluded: [] } };
const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData, ...options });
  return page.locator(fixture.panelTag);
};
const snapshot = (panel) => panel.evaluate(el => el.getWorkspaceSnapshot());

test("a late shortcut read cannot replace a successful retry", async ({ page }) => {
  const panel = await mount(page);
  await page.clock.install();
  await page.evaluate(() => {
    window.__panelFixture.deferNextUserDataRead();
    document.body.append(window.__panelFixture.createPanel());
  });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingUserDataReadCount())).toBe(1);
  await page.clock.fastForward(15_100);
  const retry = panel.locator(".pins-error").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect.poll(async () => (await snapshot(panel)).homePins.status).toBe("ready");
  await page.evaluate(() => window.__panelFixture.releaseUserDataRead());
  await expect(retry).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.userData())).toEqual(userData);
});

test("a missing history module leaves a recovery action and a usable Home", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/run-history-resources-*.js", route => route.abort());
  const panel = await mount(page);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  await expect(panel.getByRole("button", { name: "Load cleaning history" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Choose rooms" })).toBeEnabled();
  await spaceTab(panel, "Activity").click();
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Activity keeps the last good list, labels it stale and recovers in place", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => {
    window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [] };
    const el = window.__panelFixture.createPanel();
    const original = el.hass.fetchWithAuth.bind(el.hass);
    el.hass = { ...el.hass, fetchWithAuth: (path, ...args) =>
      window.failActivity && path.includes("/runs/") ? Promise.resolve(new Response(null, { status: 503 })) : original(path, ...args) };
    document.body.append(el);
  });
  await expect.poll(async () => (await snapshot(panel)).resources.runs.status).toBe("ready");
  await page.evaluate(() => { window.failActivity = true; });
  await spaceTab(panel, "Activity").click();
  const stale = panel.getByText("Showing saved cleans. Couldn’t refresh history.");
  await expect(stale).toBeVisible();
  await page.evaluate(() => { window.failActivity = false; });
  const timeline = panel.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("photos");
  await expect(stale).toHaveCount(0);
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  await expect(panel.getByRole("button", { name: "Try again" })).toHaveCount(1);
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => (await snapshot(panel)).resources.runs.status).toBe("ready");
  await expect(stale).toHaveCount(0);
});

test("a missing Stop reply releases Stop without replaying the command", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: {
    "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
  } });
  await page.clock.install();
  await page.evaluate(() => {
    window.__panelFixture.deferNextService();
    document.body.append(window.__panelFixture.createPanel());
  });
  const stop = panel.getByRole("button", { name: "Stop cleaning" });
  await stop.click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
  await page.clock.fastForward(20_100);
  await expect(stop).toBeEnabled();
  await expect.poll(async () => (await snapshot(panel)).notice?.key).toBe("v4_notice_stop_unconfirmed");
  await page.evaluate(() => window.__panelFixture.releaseService());
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.service))).toEqual(["stop_intelligent_cleaning"]);
  expect((await snapshot(panel)).command).toBe("failed");
});
