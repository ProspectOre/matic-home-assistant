import { expect, test } from "@playwright/test";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";
const CANVAS_TAG = "matic-map-canvas-v4";

async function loadGallery(page, scenario) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    window.__galleryModule = await import("/map_studio_v4-review/review.js");
  });
  await page.evaluate(async ({ tag, selectedScenario }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario });
  return page.locator(GALLERY_TAG);
}

test("area review keeps Map options, and its gesture help returns focus there", async ({ page }) => {
  const gallery = await loadGallery(page, "area-review-saved");
  const canvas = gallery.locator(CANVAS_TAG);
  const launcher = canvas.getByRole("button", { name: "Map options", exact: true });
  await launcher.click();
  await canvas.getByRole("button", { name: "Map controls", exact: true }).click();
  const dialog = canvas.getByRole("dialog", { name: "How to move the map" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("dd")).toHaveText([
    "Scroll to move the map · pinch to zoom · twist to rotate",
    "Drag to move the map · right-drag or Shift-drag to rotate · wheel to zoom",
    "WASD or arrows to move · Shift+arrows to orbit · +/− to zoom · 0 to fit",
  ]);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(launcher).toBeFocused();
});

test("the one-time area Smart Stop switch updates the draft", async ({ page }) => {
  const gallery = await loadGallery(page, "area-review-new");
  const smartStop = gallery.getByRole("switch", { name: /^Smart Stop for/u });
  await smartStop.click();
  await expect(smartStop).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().areaDraft.smartStop)).toBe(true);
  await smartStop.click();
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().areaDraft.smartStop)).toBe(false);
});
