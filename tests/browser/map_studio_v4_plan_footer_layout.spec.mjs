import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";

const settleSheet = (gallery) => gallery.locator(".mobile-sheet").evaluate((element) => new Promise((resolve) => {
  let last = -1;
  let stable = 0;
  const tick = () => {
    const height = element.getBoundingClientRect().height;
    stable = Math.abs(height - last) < 0.5 ? stable + 1 : 0;
    last = height;
    if (stable >= 4) resolve(height);
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));

test("short phone keeps plan footer reachable below the reserved map controls", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const gallery = await loadGallery(page);
  await gallery.locator(".stage").evaluate((stage) => { stage.style.minBlockSize = "0"; stage.style.blockSize = "568px"; });
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  // Run rests at half; Edit's long form opens at full.
  await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
  await settleSheet(gallery);
  const sheet = gallery.locator(".mobile-sheet");
  await expect(sheet).toHaveAttribute("data-detent", "full");
  // The form's last control scrolls above the footer.
  await gallery.locator("details[data-plan-edit-group]").evaluateAll((groups) => {
    for (const group of groups) group.open = true;
  });
  const runEnd = gallery.getByRole("switch", { name: "Return to the dock when finished" });
  await runEnd.scrollIntoViewIfNeeded();
  await expect(runEnd).toBeInViewport();
  const footer = await gallery.locator(".action-bar").boundingBox();
  expect(footer.y + footer.height).toBeLessThanOrEqual(568);
  const body = await sheet.boundingBox();
  const view = await gallery.getByRole("radiogroup", { name: "Map view", exact: true }).boundingBox();
  expect(body.y).toBeGreaterThan(view.y + view.height);
});
