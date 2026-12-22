// A phone on its side keeps the map beside the panel, and 200% text keeps
// whole words in the buttons, the tabs and the map's own controls.
import { expect, test } from "@playwright/test";

const GALLERY = "matic-map-studio-gallery-v0-4-0";
const LARGE_TEXT = "28px"; // Twice Home Assistant's 14px root.

// The walkthrough stage frame fills the viewport, as the panel does in HA.
async function stage(page, steps, [width, height], rootFont = "") {
  await page.setViewportSize({ width, height });
  // A hash-only change is not a navigation, so leave first: each call mounts afresh.
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#steps=${steps}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  if (rootFont) await page.evaluate((size) => document.documentElement.style.setProperty("font-size", size, "important"), rootFont);
  return page.locator(GALLERY);
}

// The words of `controls` that wrap inside themselves.
const brokenWords = (controls) => controls.evaluateAll((buttons) => buttons.flatMap((button) => {
  const words = [];
  const walk = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!node.parentElement.checkVisibility() || node.parentElement.closest(".ms-sr-only")) continue;
    for (const match of node.data.matchAll(/\S+/gu)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      if (lines.size > 1) words.push(match[0]);
    }
  }
  return words;
}));

test.describe("a phone on its side", () => {
  for (const [width, height] of [[844, 390], [932, 430], [640, 360]]) {
    test(`${width}×${height} keeps the full height of the map beside the panel`, async ({ page }) => {
      for (const [steps, action] of [
        ["ready", "Clean everything"],
        ["rooms-ready", /^Clean \d+ rooms$/u],
        ["plan-saved-intelligent", /^Run plan /u],
        ["cleaning", /^Stop cleaning$/u],
      ]) {
        const gallery = await stage(page, steps, [width, height]);
        await expect(gallery.locator(".mobile-sheet"), steps).toHaveCount(0);
        const panel = await gallery.locator(".inspector").boundingBox();
        const map = await gallery.locator("matic-map-canvas-v4").boundingBox();
        const bar = await gallery.locator(".app-bar").boundingBox();
        expect(map.height, steps).toBeGreaterThanOrEqual(height - bar.height - 1);
        expect(map.x + map.width, steps).toBeLessThanOrEqual(panel.x + 1);
        expect(map.width, steps).toBeGreaterThanOrEqual(width - 321);
        await expect(gallery.getByRole("button", { name: action }).first(), steps).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.scrollingElement.scrollHeight), steps).toBeLessThanOrEqual(height);
      }
    });
  }

  test("the panel, not the map, keeps clear of the notch and the home indicator beside it", async ({ page }) => {
    const gallery = await stage(page, "rooms-ready", [844, 390]);
    await gallery.evaluate((element) => {
      element.style.setProperty("--safe-area-inset-left", "62px");
      element.style.setProperty("--safe-area-inset-right", "62px");
      element.style.setProperty("--safe-area-inset-bottom", "21px");
    });
    const clean = gallery.getByRole("button", { name: /^Clean \d+ rooms$/u });
    await expect.poll(async () => {
      const box = await clean.boundingBox();
      return box.x + box.width <= 844 - 62 && box.y + box.height <= 390 - 21;
    }).toBe(true);
    const panel = await gallery.locator(".inspector").boundingBox();
    const options = await gallery.getByRole("button", { name: "Map options", exact: true }).boundingBox();
    expect(panel.x - options.x - options.width).toBeLessThan(20);
  });

  test("every drawing tool is on the map beside the panel", async ({ page }) => {
    for (const size of [[640, 360], [667, 375], [844, 390]]) {
      const gallery = await stage(page, "draw", size);
      const map = await gallery.locator("matic-map-canvas-v4").boundingBox();
      for (const tool of ["outline", "paint", "erase"]) {
        await gallery.locator(`[data-tool=${tool}]`).click();
        const buttons = gallery.locator(".map-dock .draw-tools button");
        await expect(buttons).toHaveCount(tool === "outline" ? 7 : 8);
        for (const button of await buttons.all()) {
          const box = await button.boundingBox();
          const at = JSON.stringify([size, tool, await button.textContent(), box]);
          expect(box.width, at).toBeGreaterThanOrEqual(44);
          expect(box.x, at).toBeGreaterThanOrEqual(map.x);
          expect(box.x + box.width, at).toBeLessThanOrEqual(map.x + map.width);
          expect(box.y + box.height, at).toBeLessThanOrEqual(map.y + map.height);
        }
      }
    }
  });

  test("Stop stays in view while the panel scrolls at 200% text", async ({ page }) => {
    const gallery = await stage(page, "cleaning", [844, 390], LARGE_TEXT);
    const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeInViewport({ ratio: 1 });
    const panel = gallery.locator(".inspector");
    await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(stop).toBeInViewport({ ratio: 1 });
  });
});

test.describe("200% text", () => {
  for (const [width, height] of [[390, 844], [320, 640], [844, 390], [1280, 800]]) {
    test(`Home at ${width}×${height} breaks no word and overlaps no tab`, async ({ page }) => {
      const gallery = await stage(page, "ready", [width, height], LARGE_TEXT);
      const ways = gallery.getByRole("group", { name: "Ways to clean", exact: true }).getByRole("button");
      await expect(ways).toHaveCount(4);
      expect(await brokenWords(ways)).toEqual([]);
      const tabs = gallery.locator(".space-tabs > .ms-btn, .ms-tabbar > .ms-btn");
      await expect(tabs).toHaveCount(4);
      expect(await brokenWords(tabs)).toEqual([]);
      const boxes = await tabs.evaluateAll((all) => all.map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { left, right, top, bottom };
      }));
      for (const [index, box] of boxes.entries()) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        for (const other of boxes.slice(index + 1)) {
          const apart = box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top;
          expect(apart, JSON.stringify([box, other])).toBe(true);
        }
      }
    });
  }

  test("Ride along keeps clear of the floor picker", async ({ page }) => {
    for (const size of [[390, 844], [844, 390]]) {
      const gallery = await stage(page, "cleaning", size, LARGE_TEXT);
      const ride = await gallery.getByRole("button", { name: /^Ride along/u }).boundingBox();
      const floor = await gallery.getByRole("combobox", { name: "Choose floor" }).boundingBox();
      const apart = ride.x >= floor.x + floor.width || ride.y >= floor.y + floor.height;
      expect(apart, JSON.stringify([size, ride, floor])).toBe(true);
      expect(ride.x + ride.width).toBeLessThanOrEqual(size[0]);
    }
  });

  test("the open Map options panel ends above the sheet", async ({ page }) => {
    const gallery = await stage(page, "cleaning", [390, 844], LARGE_TEXT);
    const ride = gallery.getByRole("button", { name: /^Ride along/u });
    const options = gallery.getByRole("button", { name: "Map options", exact: true });
    await expect(ride).toBeVisible();
    await options.click();
    const panel = gallery.locator("[data-map-panel]");
    await expect(panel).toBeVisible();
    await expect(ride).toBeHidden();
    const [box, sheet] = [await panel.boundingBox(), await gallery.locator(".mobile-sheet").boundingBox()];
    expect(box.y + box.height).toBeLessThanOrEqual(sheet.y);
    await options.click();
    await expect(ride).toBeVisible();
  });
});
