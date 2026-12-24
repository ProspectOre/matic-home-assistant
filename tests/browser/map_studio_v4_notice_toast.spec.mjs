// The notice toast: it leaves out what the status line already says and
// clears the Full map pill.
import { expect, test } from "@playwright/test";

import { GALLERY_TAG, loadGallery as mountGallery } from "./map_studio_v4_gallery.mjs";

// Mounted as the notices spec mounts it: in the project's own viewport, once
// the panel heading is in place.
async function loadGallery(page, options) {
  const gallery = await mountGallery(page, { ...options, viewport: null });
  await expect(gallery.getByRole("heading", { level: 2 })).toBeAttached();
  return gallery;
}

const sampleNotice = (tone, fallback = `Sample ${tone} notice`) => ({
  tone, key: `v4_notice_sample_${tone}`, fallback,
});

const galleryIntent = (page, intent) => page.evaluate(({ tag, detail }) => {
  const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
  shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
}, { tag: GALLERY_TAG, detail: intent });

const setGalleryNotice = (page, notice) => galleryIntent(page, { type: "set-notice", notice });

test("a notice that repeats the dated status detail stays out of the toast", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history" });
  // A host zone far from the browser's, so a date formatted without it differs.
  await page.evaluate((tag) => {
    document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dates = { language: "en", timeZone: "Pacific/Kiritimati" };
  }, GALLERY_TAG);
  await galleryIntent(page, { type: "enter-full-map" });
  const hud = gallery.getByRole("region", { name: "Robot status and action" });
  const detail = await hud.locator(".now-detail").innerText();
  expect(detail).toMatch(/\d.* · /u);
  await setGalleryNotice(page, sampleNotice("info", detail));
  await expect(gallery.locator("[data-notice-slot]")).toContainText(detail);
  await expect(gallery.locator("[data-notice-toast]")).toBeHidden();
});

test("@mobile the full-map toast clears the pill above a bottom safe-area inset", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
  await page.evaluate(() => document.documentElement.style.setProperty("--safe-area-inset-bottom", "120px"));
  await galleryIntent(page, { type: "enter-full-map" });
  const hud = gallery.getByRole("region", { name: "Robot status and action" });
  await expect(hud).toBeVisible();
  await setGalleryNotice(page, sampleNotice("success", "Inset sample"));
  const toast = gallery.locator("[data-notice-toast]");
  await expect(toast).toBeVisible();
  const [hudBox, toastBox] = [await hud.boundingBox(), await toast.boundingBox()];
  expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(hudBox.y);
});

test("each tone has its own color and shape, whatever Home Assistant's theme sets", async ({ page }) => {
  const seen = { light: [], dark: [] };
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    const gallery = await loadGallery(page);
    await page.evaluate((colors) => {
      for (const [name, value] of Object.entries(colors)) document.documentElement.style.setProperty(name, value);
    }, { "--error-color": "#db4437", "--warning-color": "#ffa600", "--success-color": "#43a047" });
    for (const tone of ["info", "success", "warning", "error"]) {
      await setGalleryNotice(page, sampleNotice(tone));
      const mark = gallery.locator(".notice > .ms-icon").filter({ visible: true });
      await expect(mark, `${scheme} ${tone} shows once`).toHaveCount(1);
      seen[scheme].push(await mark.evaluate((icon) => [getComputedStyle(icon).color, icon.querySelector("path").getAttribute("d")]));
    }
    expect(new Set(seen[scheme].map(([color]) => color)).size, scheme).toBe(4);
    expect(new Set(seen[scheme].map(([, shape]) => shape)).size, scheme).toBe(4);
  }
  expect(seen.light.slice(1).map(([color]) => color)).toEqual(["rgb(23, 132, 90)", "rgb(204, 122, 0)", "rgb(208, 65, 52)"]);
  expect(seen.dark.slice(1).map(([color]) => color)).toEqual(["rgb(79, 209, 156)", "rgb(255, 191, 71)", "rgb(232, 89, 76)"]);
});
