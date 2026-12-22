import { expect } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openPhotos as openPhotosRow } from "./map_studio_v4_space_nav.mjs";

// The photo library, viewpoints and panel the Photos specs share.

export const ROUTE = "/api/matic_robot/photo/synthetic-entry";
export const shot = (id, capturedAt, { area = "Kitchen", source = "home_assistant", starred = false } = {}) => ({
  photo_id: id, captured_at: capturedAt, source, starred, area,
  pose: { x: 1, y: 2, heading: 0.5, mission_id: 7 },
  url: `${ROUTE}/${id}`, preview_url: `${ROUTE}/preview/${id}`,
});

export const GALLERY = {
  map: { map_session_key: "a".repeat(64), mission_id: 7 },
  viewpoints: [
    { viewpoint_id: "v1", name: "Back door", mission_id: 7, x: 1, y: 2, heading: 0.5, room_id: "r1" },
    // Saved on another floor's map, so not drawn on this one.
    { viewpoint_id: "v2", name: "Landing", mission_id: 8, x: 0, y: 0, heading: 0, room_id: "r9" },
  ],
  routes: [],
  albums: [
    { album: "tour-2", photos: [shot("p3", "2026-11-19T18:02:00+00:00", { area: "Hall" }), shot("p2", "2026-11-19T18:00:00+00:00", { starred: true })] },
    { album: "manual", photos: [shot("p1", "2026-11-18T09:00:00+00:00", { area: null, source: "matic_app" })] },
  ],
};

export const mountPanel = async (page, photoGallery) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, panelTag);
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  return panel;
};

export const openPhotos = async (panel) => {
  await openPhotosRow(panel);
  await expect(panel.getByRole("heading", { level: 2, name: "Photos" })).toBeVisible();
};

export async function photoActions(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await expect(actions.getByRole("button", { name: "Take photo" })).toBeVisible();
  return actions;
}
