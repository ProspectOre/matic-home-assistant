// The review gallery as the Map Studio specs mount it, and the workspace
// helpers they share.
import { expect } from "@playwright/test";

export const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

// `narrow` renders the phone layout in a 390 by 844 page unless `viewport`
// names another size; a null `viewport` keeps the project's own.
export async function loadGallery(
  page,
  {
    scenario = "ready",
    narrow = false,
    viewport = narrow ? { width: 390, height: 844 } : null,
    beforeMount,
  } = {},
) {
  if (viewport) await page.setViewportSize(viewport);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await beforeMount?.();
  await page.evaluate(async () => {
    window.__galleryModule = await import("/map_studio_v4-review/review.js");
  });
  await page.evaluate(async ({ tag, selectedScenario, selectedNarrow }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    gallery.narrow = selectedNarrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario, selectedNarrow: narrow });
  const gallery = page.locator(GALLERY_TAG);
  await gallery.evaluate((element) => element.updateComplete);
  return gallery;
}

export const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);

export const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);

export const panelOf = (gallery) => gallery.getByRole("complementary", { name: "Cleaning panel" });

export async function openMapView(gallery) {
  const menu = gallery.getByRole("group", { name: "Map view", exact: true });
  if (!await menu.isVisible()) await gallery.getByRole("button", { name: "View", exact: true }).click();
  await expect(menu).toBeVisible();
  return menu;
}

export async function selectMapView(gallery, name) {
  const choices = await openMapView(gallery);
  const choice = name === "3D"
    ? choices.getByRole("button", { name: /^3D/ })
    : choices.getByRole("button", { name, exact: true });
  await choice.click();
  return choice;
}

export async function fitMap(gallery) {
  const choices = await openMapView(gallery);
  await choices.getByRole("button", { name: "Fit map", exact: true }).click();
}

export async function openMapDisplay(gallery) {
  const workflow = await gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow);
  if (workflow !== "robot") await gallery.locator(".robot-name").click();
  const button = gallery.getByRole("button", { name: "Map display", exact: true });
  await button.click();
  return gallery.getByRole("menu", { name: "Map display" });
}

// Waits until the workflow's views have loaded and the next frame has painted.
export async function settleWorkspace(gallery) {
  const { workflow } = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
  // The heading, or on a phone Draw's tool row, renders with the body's
  // loading line, so once it is there a body still loading says so.
  if (workflow !== "none") {
    await expect(gallery.getByRole("heading", { level: 2 })
      .or(gallery.getByRole("toolbar", { name: "Draw area tools" })).first()).toBeAttached();
  }
  await expect(gallery.locator(".loading[role=status]", { hasText: "Loading…" })).toHaveCount(0);
  await gallery.evaluate(async (element) => {
    await element.updateComplete;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}
