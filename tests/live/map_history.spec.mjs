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
  await expect(statusBar(page).getByText("Saved map", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Saved read-only map for Current floor/u })).toBeVisible();

  await spaceTab(page, "Home").click();
  await expect(page.getByRole("img", { name: /^Live map for Current floor/u })).toBeVisible();
  await expect(statusBar(page).getByText("Docked", { exact: true })).toBeVisible();
});
