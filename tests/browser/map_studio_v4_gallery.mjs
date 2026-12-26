// The review gallery as the Map Studio specs mount it, and the workspace
// helpers they share.
import { expect } from "@playwright/test";

export const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

// `narrow` renders the phone layout in a 390 by 844 page unless `viewport`
// names another size; a null `viewport` keeps the project's own.
export async function loadGallery(page, { scenario = "ready", narrow = false, viewport = narrow ? { width: 390, height: 844 } : null } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  await page.goto("/", { waitUntil: "domcontentloaded" });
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
  return page.locator(GALLERY_TAG);
}

export const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);

export async function openMapView(gallery) {
  const menu = gallery.getByRole("group", { name: "View", exact: true });
  if (!await menu.isVisible()) await gallery.getByRole("button", { name: "Map options", exact: true }).click();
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

// Waits until the map has kept its size for 15 frames: the sheet takes its
// height once Home's content is in, and the map gives up that room.
export const settleMapSize = (panel) => panel.locator("matic-map-canvas-v4").evaluate(async (element) => {
  const map = element.renderRoot.querySelector(".scene-canvas");
  for (let height = 0, still = 0; still < 15; still += 1) {
    await new Promise(requestAnimationFrame);
    if (map.getBoundingClientRect().height !== height) [height, still] = [map.getBoundingClientRect().height, 0];
  }
});

// Selects a view for a test that then taps the map. On a phone the sheet drops
// while Map options is open and comes back once it closes, which moves the map
// under a tap aimed before then.
export async function selectMapViewToTap(panel, name) {
  const detents = () => panel.locator(".mobile-sheet").evaluateAll((sheets) => sheets.map((sheet) => sheet.dataset.detent));
  const before = await detents();
  await selectMapView(panel, name);
  await expect(panel.locator("details.map-control[open]")).toHaveCount(0);
  await expect.poll(detents).toEqual(before);
  await settleMapSize(panel);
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
