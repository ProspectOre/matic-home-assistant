// A saved map opens over the live one, and closing it brings the live map back.
import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { cleaningPanel, openMaticMap, statusBar, test } from "./live_robot.mjs";

test("a saved map is read-only, and leaving it returns to the live map", async ({ page }) => {
  await openMaticMap(page);
  const panel = cleaningPanel(page);
  await spaceTab(page, "Activity").click();
  await panel.getByRole("combobox", { name: "Filter by type", exact: true }).selectOption("Maps");
  await panel.getByRole("button", { name: "Map history", exact: true }).click();
  const versions = panel.getByRole("region", { name: "Map history", exact: true });
  await versions.getByRole("button", { name: /\d{4}/u }).first().click();
  await expect(page.getByText("Saved map", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("img", { name: /^Saved map for Current floor, read only/u })).toBeVisible();

  await spaceTab(page, "Home").click();
  await expect(page.getByRole("img", { name: /^Live map for Current floor/u })).toBeVisible();
  await expect(statusBar(page).getByText("Docked", { exact: true })).toBeVisible();
});

test("a robot that lost its map can't be sent cleaning until it has one again", async ({ page, robot }) => {
  test.setTimeout(120_000);
  await openMaticMap(page);
  const everything = cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true });
  await expect(everything).toBeEnabled();
  const { entry_id: entry } = await robot.state();
  const reload = () => page.evaluate((id) => document.querySelector("home-assistant").hass
    .callApi("POST", `config/config_entries/entry/${id}/reload`), entry);
  try {
    await robot.step("forget_map");
    await reload();
    await expect(everything).toBeDisabled({ timeout: 60_000 });
    await expect(statusBar(page).getByText("Locating", { exact: true })).toBeVisible();
    await page.reload();
    await spaceTab(page, "Plans").click();
    await expect(cleaningPanel(page).getByText(/^No map from the robot yet/u)).toBeVisible({ timeout: 20_000 });
  } finally {
    await robot.step("unmap_hall");
    await reload();
  }
  await expect(cleaningPanel(page).getByRole("button", { name: "Create a plan", exact: true })).toBeVisible({ timeout: 60_000 });
  await spaceTab(page, "Home").click();
  await expect(everything).toBeEnabled({ timeout: 90_000 });
  await expect(page.getByRole("img", { name: /^Live map for Current floor/u })).toBeVisible();
});
