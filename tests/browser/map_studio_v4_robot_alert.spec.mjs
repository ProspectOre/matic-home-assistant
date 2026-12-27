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
  await expect(status.locator(".now-detail")).toHaveText("Replace the bag and close the lid.");
  await expect(shell.getByText("Robot needs attention")).toHaveCount(0);

  const setAlert = (alert) => panel.evaluate((element, alert) => {
    const next = structuredClone(element.hass.states);
    next["sensor.synthetic_robot_alert"].state = alert;
    element.hass = { ...element.hass, states: next };
  }, alert);
  await setAlert("bag_missing");
  await expect(status.locator(".now-title")).toHaveText("Bag not detected");
  await expect(status.locator(".now-detail")).toHaveText("Insert the bag fully and close the lid.");
  // An alert the sensor can't name, or none at all, says only that something needs attention.
  for (const alert of ["unknown", "none", "unavailable", "future_fault_42"]) {
    await setAlert(alert);
    await expect(shell.getByText(alert, { exact: true })).toHaveCount(0);
    await expect(status.locator(".now-title"), alert).toHaveText("Robot needs help");
    await expect(status.locator(".now-detail"), alert).toHaveText("Check for alerts in the Matic app.");
  }
  await panel.evaluate((element) => {
    const next = structuredClone(element.hass.states);
    next["vacuum.synthetic"].state = "docked";
    next["sensor.synthetic_robot_alert"].state = "none";
    element.hass = { ...element.hass, states: next };
  });
  await expect(status.locator(".now-title")).toHaveText("Docked");
  await expect(shell.getByText("Check for alerts in the Matic app.")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("an open lid names itself and offers no Resume until it is closed", async ({ page }) => {
  const initial = states("lid_open");
  initial["vacuum.synthetic"].state = "paused";
  initial["sensor.synthetic_robot_alert"].attributes.alerts = ["lid_open"];
  const fixture = await installPanelFixture(page, { initialRobotStates: initial });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const status = panel.locator("matic-map-shell-v4").getByRole("complementary", { name: "Cleaning panel" });
  const resume = status.getByRole("button", { name: "Resume", exact: true });
  await expect(status.locator(".now-title")).toHaveText("Lid is open");
  await expect(status.locator(".now-detail")).toHaveText("Close the lid to carry on.");
  await expect(resume).toHaveAttribute("aria-disabled", "true");
  await expect(status.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
  const setAlerts = (state, alerts) => panel.evaluate((element, { state, alerts }) => {
    const next = structuredClone(element.hass.states);
    Object.assign(next["sensor.synthetic_robot_alert"], { state, attributes: { ...next["sensor.synthetic_robot_alert"].attributes, alerts } });
    element.hass = { ...element.hass, states: next };
  }, { state, alerts });
  // A bag taken out is named first; the lid still holds Resume.
  await setAlerts("bag_missing", ["bag_missing", "lid_open"]);
  await expect(status.locator(".now-title")).toHaveText("Bag not detected");
  await expect(resume).toHaveAttribute("aria-disabled", "true");
  await setAlerts("none", []);
  await expect(status.locator(".now-title")).toHaveText("Paused");
  await expect(resume).toBeEnabled();
});

test("a full bag shows one fix even with a read-only map @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "problem", narrow: true });
  await settleWorkspace(gallery);
  const fix = gallery.locator(".now-detail", { hasText: "Replace the bag and close the lid." });
  const held = async () => {
    await expect(gallery.locator(".panel-description")).toHaveCount(0);
    // The ways to clean keep their place, and none can start a clean.
    await expect(gallery.locator(".clean-bar button").first()).toBeVisible();
    await expect(gallery.locator('.clean-bar > button:not([aria-disabled="true"])')).toHaveCount(0);
  };
  await expect(fix).toBeInViewport();
  await held();
  await expect(gallery.locator(".scene-window")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("bag-full.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, floor: { ...state.floor, readOnly: true } });
  });
  await expect(fix).toBeInViewport();
  await held();
  await gallery.evaluate((element) => element.setScenario("cleaning"));
  await expect(fix).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
});

for (const [alert, heading, instruction, image] of [
  ["bag_missing", "Bag not detected", "Insert the bag fully and close the lid.", "bag-missing"],
  [null, "Robot needs help", "Check for alerts in the Matic app.", "robot-help"],
]) {
  test(`${heading} keeps the map visible @mobile`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "problem", narrow: true });
    await gallery.evaluate((element, robotAlert) => element.replaceWorkspaceState({
      ...element.getWorkspaceSnapshot(), robotAlert,
    }), alert);
    await settleWorkspace(gallery);
    const title = gallery.locator(".now-title");
    const detail = gallery.locator(".now-detail");
    await expect(title).toHaveText(heading);
    await expect(detail).toHaveText(instruction);
    await expect(gallery.locator(".panel-description")).toHaveCount(0);
    await expect(gallery.locator(".clean-bar button").first()).toBeVisible();
    await expect(gallery.locator('.clean-bar > button:not([aria-disabled="true"])')).toHaveCount(0);
    await expect(gallery.locator(".scene-window")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${image}.png`), scale: "css", animations: "disabled" });
  });

  test(`${heading} fits larger text and clears without restarting @mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await installPanelFixture(page, {
      initialRobotStates: states(alert ?? "unknown"),
      initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [] },
    });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "24px";
      document.body.append(window.__panelFixture.createPanel());
    });
    const panel = page.locator(fixture.panelTag);
    const shell = panel.locator("matic-map-shell-v4");
    const title = shell.locator(".now-title");
    const detail = shell.locator(".now-detail");
    await expect(title).toHaveText(heading);
    await expect(detail).toHaveText(instruction);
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
    // Docked, the robot reports no problem, so the bag is named beside the battery.
    await expect(detail).toHaveText(alert ? /^Bag not detected · \d+% battery$/ : /^\d+% battery$/);
    await expect(shell.getByText(instruction)).toHaveCount(0);
    await expect(shell.getByRole("button", { name: "Choose rooms", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

for (const suffix of ["", " @mobile"]) {
  test(`packaged paused clean shows bag changes without sending commands${suffix}`, async ({ page }) => {
    const initialRobotStates = states("none");
    initialRobotStates["vacuum.synthetic"].state = "paused";
    const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", initialRobotStates });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(panelTag);
    const title = panel.locator(".now-title");
    await expect(title).toHaveText("Paused");
    for (const [alert, heading, instruction] of [
      ["bag_full", "Bag is full", "Replace the bag and close the lid. Then press Resume."],
      ["bag_missing", "Bag not detected", "Insert the bag fully and close the lid."],
      ["none", "Paused", null],
    ]) {
      await panel.evaluate((element, value) => {
        const next = structuredClone(element.hass.states);
        next["sensor.synthetic_robot_alert"].state = value;
        element.hass = { ...element.hass, states: next };
      }, alert);
      await expect(title).toHaveText(heading);
      if (instruction) await expect(panel.locator(".now-detail")).toHaveText(instruction);
      await expect(panel.getByRole("button", { name: "Stop cleaning", exact: true })).toBeVisible();
    }
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}
