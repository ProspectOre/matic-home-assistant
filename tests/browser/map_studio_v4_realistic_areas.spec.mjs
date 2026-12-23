import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { legacyPreferences, realisticAreasCatalog, realisticPlansCatalog, realisticSceneRooms } from "./realistic_home_fixture.mjs";
import { openCustomAreas, spaceTab } from "./map_studio_v4_space_nav.mjs";

// A lived-in home (tests/browser/realistic_home_fixture.mjs) on the mounted panel:
// nine rooms, ten areas with long, accented and right-to-left names, five plans,
// and the view an earlier release stored. Staged screens use four rooms and two plans.
const SHORTCUTS = "matic_robot_home_shortcuts.synthetic-entry";

async function mount(page, viewport) {
  await page.setViewportSize(viewport);
  const fixture = await installPanelFixture(page, {
    initialPlanCatalog: realisticPlansCatalog(), initialAreasCatalog: realisticAreasCatalog(),
    sceneRooms: realisticSceneRooms(), scenePoint: { x: 100, y: 100, color: [150, 150, 150] }, posePosition: [3, 4],
    userData: { [SHORTCUTS]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entry" }], excluded: [] } },
  });
  await page.evaluate((stored) => {
    localStorage.setItem("matic-map-studio:v4:synthetic-admin", JSON.stringify(stored));
    window.__realPanel = window.__panelFixture.createPanel();
    document.body.append(window.__realPanel);
  }, legacyPreferences());
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => page.evaluate(() => window.__realPanel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  return panel;
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`Your areas lists ten areas and no name is cut at ${viewport.width}`, async ({ page }) => {
    const panel = await mount(page, viewport);
    await openCustomAreas(panel);
    const rows = panel.locator("[data-area-row]");
    await expect(rows).toHaveCount(10);
    for (const row of await rows.all()) {
      await row.scrollIntoViewIfNeeded();
      const title = row.locator(".ms-row__title bdi");
      // The name wraps inside its row instead of running past the screen's edge.
      const inside = await title.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.right <= window.innerWidth && box.left >= 0
          && element.scrollWidth <= element.clientWidth + 1 && getComputedStyle(element).whiteSpace === "normal";
      });
      expect(inside, await row.innerText()).toBe(true);
      expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await expect(rows.filter({ hasText: "Around the kitchen island and under the breakfast bar stools" })).toBeVisible();
    await expect(rows.filter({ hasText: "Old porch mat" })).toContainText("Map changed");
    await expect(rows.filter({ hasText: "Garage door" })).toContainText("Redraw it before cleaning");
    await expect(rows.filter({ hasText: "السجادة قرب الباب" })).toBeVisible();
    await expect(rows.filter({ hasText: "Spots" }).first()).toContainText("In");
  });
}

test("a view saved by an earlier release does not move the opening camera", async ({ page }) => {
  await mount(page, { width: 390, height: 844 });
  const { cameras } = await page.evaluate(() => window.__realPanel.getWorkspaceSnapshot());
  expect(cameras.three).toMatchObject({ zoom: 1, yaw: 0 });
  expect(cameras.top).toBeUndefined();
});

test("a plan with a room the map no longer has opens in Edit and says so", async ({ page }) => {
  const panel = await mount(page, { width: 1440, height: 900 });
  await spaceTab(panel, "Plans").click();
  await expect(panel.getByRole("button", { name: /^Weekend deep clean with the kids’ rooms and the mudroom/ })).toBeVisible();
  await panel.getByRole("button", { name: /^Bedrooms/ }).click();
  await expect(panel.getByText("This room is missing from the map.")).toBeVisible();
});
