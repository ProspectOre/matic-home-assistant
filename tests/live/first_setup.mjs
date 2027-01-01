// The pairing project starts Core without a Matic entry. Network discovery,
// the Bluetooth exchange and the robot are simulated.
import { expect } from "@playwright/test";
import { cleaningPanel, received, test, waitForMaticMap, workspaceState } from "./live_robot.mjs";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("pair a first robot and choose a room without starting a clean", async ({ page, robot }) => {
  test.setTimeout(150_000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/config/integrations/dashboard/add?domain=matic_robot");
  await button("OK").click({ timeout: 30_000 });
  await button("Start pairing").click({ timeout: 30_000 });
  await expect(page.getByText(/Keep this window open until setup finishes/u)).toBeVisible();
  // A missing digit is a form error. The same pairing window stays open.
  const code = page.getByRole("textbox", { name: /Six-digit code/u });
  await code.fill("42137");
  await button("Check code").click();
  await expect(page.getByText("Enter all six digits shown on the robot's screen.")).toBeVisible();
  // The simulated robot's code starts with zero. Keep all six digits.
  await code.fill("042137");
  await button("Check code").click();
  await button("Skip and finish").click({ timeout: 35_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // A first installation has no external or internal base URL configured.
  // Follow the same device link the owner sees after assigning the robot.
  const visit = page.getByRole("link", { name: "Visit", exact: true });
  // Older frontends finish on the integrations list instead of the device.
  const integration = page.getByRole("link", { name: "Matic (Unofficial) 1 device", exact: true });
  await expect(visit.or(integration)).toBeVisible({ timeout: 15_000 });
  if (await integration.isVisible()) {
    await integration.click();
    await page.getByRole("link", { name: "1 device", exact: true }).click();
  }
  await expect(visit).toHaveAttribute("href", /^\/matic-map#robot\/[a-zA-Z0-9_-]+$/u, { timeout: 15_000 });
  const target = (await visit.getAttribute("href")).split("#robot/")[1];
  await visit.click();
  // Verification must arrive before the 30-second reconciliation poll.
  await waitForMaticMap(page, 15_000);
  expect((await workspaceState(page)).selection.entryId).toBe(target);
  const panel = cleaningPanel(page);
  await panel.getByRole("button", { name: "Choose rooms" }).click();
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await expect(panel.getByRole("button", { name: "Clean 1 room" })).toBeEnabled();
  expect(await received(robot)).toBe(0);
});
