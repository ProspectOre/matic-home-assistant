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
  await expect(gallery.getByText("Matic can't verify alignment. Compare the maps visually.", { exact: true })).toBeVisible();
  await expect(gallery.getByRole("region", { name: "Room changes" })).toHaveCount(0);
  // Each preview is named by its Map A or Map B choice, so it carries no chip or map tools.
  await expect(gallery.locator(".map-preview .ms-chip, .map-preview .map-tools")).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Compare with now", exact: true })).toHaveCount(0);
});

test("both saved maps render above the tabs and close back to details @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail", narrow: true });
  await settleWorkspace(gallery);
  const compare = gallery.getByRole("button", { name: "Compare with now", exact: true });
  await compare.click();
  const scenes = gallery.locator(".workspace.comparison .map-preview .scene-canvas");
  await expect(scenes).toHaveCount(2);
  for (const scene of await scenes.all()) {
    await expect(scene).toBeInViewport({ ratio: 0.95 });
    await expect.poll(() => scene.evaluate((canvas) => canvas.clientHeight)).toBeGreaterThan(140);
  }
  await gallery.getByRole("button", { name: "Close comparison" }).click();
  await expect(compare).toBeVisible();
  await expect(gallery.locator(".workspace.comparison")).toHaveCount(0);
});
