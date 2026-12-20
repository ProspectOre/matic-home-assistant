import { expect } from "@playwright/test";

export const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

export async function loadGallery(page, { scenario = "ready", narrow = false } = {}) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    await import("/map_studio_v4-review/review.js");
  });
  return mountGallery(page, { scenario, narrow });
}

export async function mountGallery(page, { scenario, narrow = false }) {
  await page.evaluate(async ({ tag, selectedScenario, selectedNarrow }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    gallery.narrow = selectedNarrow;
    document.body.style.margin = "0";
    const previous = document.querySelector(tag);
    if (previous) previous.replaceWith(gallery);
    else document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario, selectedNarrow: narrow });
  const gallery = page.locator(GALLERY_TAG);
  await expect(gallery.getByRole("heading", { level: 2 })).toBeAttached();
  return gallery;
}

