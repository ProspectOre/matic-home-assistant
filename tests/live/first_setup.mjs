// The pairing project starts Core without a Matic entry. Network discovery,
// the Bluetooth exchange and the robot are simulated.
import { expect } from "@playwright/test";
import { cleaningPanel, openMaticMap, received, test } from "./live_robot.mjs";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("pair a first robot and choose a room without starting a clean", async ({ page, robot }) => {
  test.setTimeout(150_000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/config/integrations/dashboard/add?domain=matic_robot");
  await button("OK").click({ timeout: 30_000 });
  await button("Start pairing").click({ timeout: 30_000 });
  await expect(page.getByText(/Keep this window open until setup finishes/u)).toBeVisible();
  // The simulated robot's code starts with zero. Keep all six digits.
  await page.getByRole("textbox", { name: /Six-digit code/u }).fill("042137");
  await button("Check code").click();
  await button("Skip and finish").click({ timeout: 35_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Verification must arrive before the 30-second reconciliation poll.
  await openMaticMap(page, "", { readyTimeout: 15_000 });
  const panel = cleaningPanel(page);
  await panel.getByRole("button", { name: "Choose rooms" }).click();
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await expect(panel.getByRole("button", { name: "Clean 1 room" })).toBeEnabled();
  expect(await received(robot)).toBe(0);
});
