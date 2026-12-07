import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A robot problem is named by the Robot alert sensor when it can be: the
// status says what is wrong, Home says the one thing to do, and the map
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
  await expect(status.locator(".now-detail")).toHaveCount(0);
  await expect(shell.getByText("Empty the robot's bag, then start a new clean.", { exact: true })).toBeVisible();
  await expect(shell.getByText("Robot needs attention")).toHaveCount(0);

  const setAlert = (alert) => panel.evaluate((element, alert) => {
    const next = structuredClone(element.hass.states);
    next["sensor.synthetic_robot_alert"].state = alert;
    element.hass = { ...element.hass, states: next };
  }, alert);
  await setAlert("bag_missing");
  await expect(status.locator(".now-title")).toHaveText("Bag is missing");
  await expect(shell.getByText("Put a bag in the robot, then start a new clean.", { exact: true })).toBeVisible();
  // An alert the sensor can't name, or none at all, says only that something needs attention.
  for (const alert of ["unknown", "none", "unavailable"]) {
    await setAlert(alert);
    await expect(status.locator(".now-title"), alert).toHaveText("Needs attention");
    await expect(shell.getByText("The robot reported a problem. Check it in the Matic app, then start a new clean.", { exact: true }), alert).toBeVisible();
  }
});
