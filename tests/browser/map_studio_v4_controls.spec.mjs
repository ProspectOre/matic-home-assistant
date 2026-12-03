import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loadGallery, openMapDisplay, selectMapView, settleWorkspace, snapshot } from "./map_studio_v4_gallery.mjs";

const axeFindings = (results) => results.map(({ id, nodes }) =>
  `${id}: ${nodes.map(({ target }) => target.flat().join(" >> ")).join(" | ")}`);

test("arrows pan in 3D and Shift+arrows orbit", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  await selectMapView(gallery, "3D");
  const map = gallery.locator(".map-root");
  await map.focus();
  const before = (await snapshot(page)).cameras.three;
  await page.keyboard.press("ArrowRight");
  const panned = (await snapshot(page)).cameras.three;
  expect(Math.hypot(panned.targetX - before.targetX, panned.targetZ - before.targetZ)).toBeGreaterThan(0.01);
  expect(panned.yaw).toBeCloseTo(before.yaw, 4);
  await page.keyboard.press("Shift+ArrowRight");
  const orbited = (await snapshot(page)).cameras.three;
  expect(orbited.yaw).not.toBeCloseTo(panned.yaw, 4);
  expect(Math.hypot(orbited.targetX - panned.targetX, orbited.targetZ - panned.targetZ)).toBeLessThan(0.001);
});

test("Map display open at 390 has no serious axe finding @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await settleWorkspace(gallery);
  await openMapDisplay(gallery);
  await expect(gallery.getByRole("menu", { name: "Map display" })).toBeVisible();
  await expect(gallery.getByRole("menu", { name: "Map display" })).toHaveAttribute("tabindex", "0");
  const { violations, incomplete } = await new AxeBuilder({ page }).analyze();
  expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
  expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
});
