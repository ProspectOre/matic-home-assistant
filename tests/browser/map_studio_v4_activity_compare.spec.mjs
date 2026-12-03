import { test, expect } from "@playwright/test";
import { loadGallery, settleWorkspace } from "./map_studio_v4_gallery.mjs";

test("Activity Compare with now uses the capture catalog and opens the comparison", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail" });
  await settleWorkspace(gallery);
  await expect(gallery.getByRole("region", { name: "Saved map details" })).toBeVisible();
  const compare = gallery.getByRole("button", { name: "Compare with now", exact: true });
  await expect(compare).toBeEnabled();

  await compare.click();

  await expect(gallery.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  await expect(gallery.getByRole("region", { name: "Room changes" })).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Compare with now", exact: true })).toHaveCount(0);
});
