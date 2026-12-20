import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

test("saved map retry stays reachable on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.route("**/map_studio_v4/chunks/map-control-panels-*.js", (route) => route.abort());
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.status)).toBe("ready");
  await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-floor", floorId: "saved-1" }, bubbles: true, composed: true,
    }),
  ));
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingHistoryScenes.length)).toBe(1);
  await page.evaluate(() => window.__panelFixture.pendingHistoryScenes[0]());
  const canvas = panel.locator("matic-map-canvas-v4");
  await expect(canvas.locator(".map-rail > .ms-chip")).toBeVisible();
  await canvas.getByRole("button", { name: "Map options", exact: true }).click();
  const retry = canvas.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeInViewport({ ratio: 0.99 });
  await retry.click({ trial: true });
});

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

test("a floor picker load failure names the affected control and keeps the map usable", async ({ page }) => {
  const asset = "**/map_studio_v4/chunks/floor-switcher-*.js";
  await page.route(asset, (route) => route.abort());
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  const mount = () => page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  await mount();
  const panel = page.locator(fixture.panelTag);
  const notice = panel.getByRole("alert").filter({ hasText: "Couldn’t load the floor picker." });
  await expect(notice).toBeVisible();
  await expect(panel.getByText("The cleaning tools didn't load.", { exact: false })).toHaveCount(0);
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Fit map", exact: true })).toBeVisible();

  await page.unroute(asset);
  await Promise.all([page.waitForEvent("load"), notice.getByRole("button", { name: "Try again" }).click()]);
  await fixture.remount();
  await mount();
  await expect(panel.getByRole("combobox", { name: "Choose floor" })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
