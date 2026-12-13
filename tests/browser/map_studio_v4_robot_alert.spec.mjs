import { expect, test } from "@playwright/test";
import { loadGallery, settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A robot problem is named by the Robot alert sensor when it can be: the
// status names the problem and the next step, and the map
// stays in view.

const states = (alert) => ({
  "vacuum.synthetic": { state: "error", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
  "sensor.synthetic_robot_alert": { state: alert, attributes: { matic_entry_id: "synthetic-entry", matic_metric: "robot_alert" } },
});

test("a robot problem names the alert and its fix, and keeps the map in view", async ({ page }) => {
  const fixture = await installPanelFixture(page, { initialRobotStates: states("bag_full") });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  const status = shell.getByRole("complementary", { name: "Cleaning panel" });
  await expect(status.locator(".now-title")).toHaveText("Bag is full");
  await expect(status.locator(".panel-description")).toHaveCount(0);
  await expect(shell.getByText("Replace the bag and close the lid.", { exact: true })).toBeVisible();
  await expect(shell.getByText("Robot needs attention")).toHaveCount(0);

  const setAlert = (alert) => panel.evaluate((element, alert) => {
    const next = structuredClone(element.hass.states);
    next["sensor.synthetic_robot_alert"].state = alert;
    element.hass = { ...element.hass, states: next };
  }, alert);
  await setAlert("bag_missing");
  await expect(status.locator(".now-title")).toHaveText("Bag not detected");
  await expect(shell.getByText("Insert the bag fully and close the lid.", { exact: true })).toBeVisible();
  // An alert the sensor can't name, or none at all, says only that something needs attention.
  for (const alert of ["unknown", "none", "unavailable"]) {
    await setAlert(alert);
    await expect(status.locator(".now-title"), alert).toHaveText("Needs attention");
    await expect(shell.getByText("Check the Matic app for details.", { exact: true }), alert).toBeVisible();
  }
  await panel.evaluate((element) => {
    const next = structuredClone(element.hass.states);
    next["vacuum.synthetic"].state = "docked";
    next["sensor.synthetic_robot_alert"].state = "none";
    element.hass = { ...element.hass, states: next };
  });
  await expect(status.locator(".now-title")).toHaveText("Docked");
  await expect(shell.getByText("Check the Matic app for details.")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a full bag shows one fix even with a read-only map @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "problem", narrow: true });
  await settleWorkspace(gallery);
  const fix = gallery.getByText("Replace the bag and close the lid.", { exact: true });
  await expect(fix).toBeInViewport();
  await expect(gallery.locator(".panel-description, .clean-bar")).toHaveCount(0);
  await expect(gallery.locator(".scene-window")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("bag-full.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, floor: { ...state.floor, readOnly: true } });
  });
  await expect(fix).toBeInViewport();
  await expect(gallery.locator(".panel-description, .clean-bar")).toHaveCount(0);
  await gallery.evaluate((element) => element.setScenario("cleaning"));
  await expect(fix).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
});

test("missing bag shows one instruction and keeps the map visible @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "problem", narrow: true });
  await gallery.evaluate((element) => element.replaceWorkspaceState({
    ...element.getWorkspaceSnapshot(), robotAlert: "bag_missing",
  }));
  await settleWorkspace(gallery);
  const title = gallery.locator(".now-title");
  const detail = gallery.locator(".now-detail");
  await expect(title).toHaveText("Bag not detected");
  await expect(detail).toHaveText("Insert the bag fully and close the lid.");
  await expect(gallery.locator(".clean-bar, .panel-description")).toHaveCount(0);
  await expect(gallery.locator(".scene-window")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("bag-missing.png"), scale: "css", animations: "disabled" });
});

test("missing bag instructions fit larger text and clear without restarting @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await installPanelFixture(page, {
    initialRobotStates: states("bag_missing"),
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [], selected_plan: null },
  });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "24px";
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(fixture.panelTag);
  const shell = panel.locator("matic-map-shell-v4");
  const title = shell.locator(".now-title");
  const detail = shell.locator(".now-detail");
  await expect(title).toHaveText("Bag not detected");
  await expect(detail).toHaveText("Insert the bag fully and close the lid.");
  for (const text of [title, detail]) {
    await expect(text).toBeInViewport({ ratio: 1 });
    expect(await text.evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
  }
  await expect(shell.getByRole("button", { name: "Activity", exact: true })).toBeInViewport();
  // The vacuum can recover before the alert sensor sends its next update.
  await panel.evaluate((element) => {
    const next = structuredClone(element.hass.states);
    next["vacuum.synthetic"].state = "docked";
    element.hass = { ...element.hass, states: next };
  });
  await expect(title).toHaveText("Docked");
  await expect(shell.getByText("Insert the bag fully and close the lid.")).toHaveCount(0);
  await expect(shell.getByRole("button", { name: "Choose rooms", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
