import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

test("View and Layers recover after their lazy control chunk fails to load", async ({ page }) => {
  let attempts = 0;
  await page.route("**/map_studio_v4/chunks/map-control-panels-*.js", async (route) => {
    attempts += 1;
    if (attempts === 1) await route.abort();
    else await route.continue();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  let panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  const canvas = panel.locator("matic-map-canvas-v4");
  await expect(canvas.locator(".map-control-panel")).toHaveCount(0);
  await canvas.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(panel.getByRole("alert").filter({ hasText: "Map controls didn't load" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try again", exact: true })).toBeVisible();

  const pageUrl = page.url();
  const navigation = page.waitForRequest((request) => request.isNavigationRequest() && request.url() === pageUrl);
  const response = navigation.then((request) => page.waitForResponse((candidate) => candidate.request() === request));
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  const pageResponse = await response;
  await pageResponse.finished();
  await page.waitForLoadState("load");
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await panel.locator("matic-map-canvas-v4").getByRole("button", { name: "Map options", exact: true }).click();
  await expect(panel.locator("matic-map-canvas-v4").getByRole("button", { name: "3D", exact: true })).toBeVisible();
  await expect.poll(() => attempts).toBe(2);
});
