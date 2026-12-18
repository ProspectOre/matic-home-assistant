// Map chips: the saved-map chip dates the map and gives its position, fits a
// narrow map, and keeps its border and meaning in forced colors, as the
// attention chip does.
import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery.mjs";

// Screen-reader-only text is in the page but clipped to a 1px box; the visible copy beside it is a different element.
async function expectScreenReaderCopy(copy) {
  await expect(copy).toHaveCount(1);
  const box = await copy.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height, clip: getComputedStyle(element).clipPath };
  });
  expect(box).toEqual({ width: 1, height: 1, clip: "inset(50%)" });
}

const canvasOf = (gallery) => gallery.locator("matic-map-canvas-v4");
const panelOf = (gallery) => gallery.getByRole("complementary", { name: "Cleaning panel" });
const formatted = (page, iso, dates = null) => page.evaluate(({ iso, dates }) =>
  new Intl.DateTimeFormat(dates?.language, { dateStyle: "medium", timeStyle: "short", timeZone: dates?.timeZone }).format(new Date(iso)), { iso, dates });
const SAVED_ONE = "2026-08-28T11:30:00Z";
const chipOf = (gallery) => canvasOf(gallery).locator(".ms-chip");

test.describe("History", () => {
  test("the strip and the chip date the saved map and give its position; the map loses its colour", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", viewport: { width: 1024, height: 768 } });
    const date = await formatted(page, SAVED_ONE);
    const strip = gallery.locator(".now-bar");
    await expect(strip.locator(".now-title")).toHaveText("Saved map");
    await expect(strip.locator(".now-detail")).toHaveText(`${date} · 1 of 1`);
    const chip = chipOf(gallery);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Saved map");
    await expect(chip).toContainText(`${date} · 1 of 1`);
    expect(await chip.evaluate((element) => [element.getAttribute("role"), element.getAttribute("aria-live")])).toEqual([null, null]);
    await expectScreenReaderCopy(chip.getByText(`Saved map, read only, ${date}, 1 of 1`, { exact: true }));
    const root = await canvasOf(gallery).locator(".map-root").boundingBox();
    const box = await chip.boundingBox();
    expect(Math.abs(box.x + box.width / 2 - (root.x + root.width / 2)), "top centre").toBeLessThan(2);
    expect(box.y - root.y).toBeLessThan(root.height / 4);
    const tools = await canvasOf(gallery).getByRole("button", { name: "Map options", exact: true }).boundingBox();
    expect(tools.y - root.y).toBeLessThan(18);
    expect(root.x + root.width - (tools.x + tools.width)).toBeLessThan(18);
    expect(tools.y + tools.height).toBeLessThanOrEqual(box.y);
    expect(await canvasOf(gallery).locator(".scene-canvas").evaluate((canvas) => getComputedStyle(canvas).filter), "the renderer fades only the photo").toBe("none");
    await expect(gallery.getByText("Read only", { exact: true })).toHaveCount(0);
    await gallery.getByRole("button", { name: "Full map", exact: true }).click();
    await expect(gallery.getByRole("button", { name: "Exit full map", exact: true })).toBeVisible();
    await expect(chip).toBeVisible();
  });

  test("a saved-map chip too long for the map ends in an ellipsis inside the chip @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", narrow: true, viewport: { width: 320, height: 844 } });
    // A long translation stands in for a long date or 400% zoom.
    await gallery.evaluate((element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const localize = shell.localize;
      shell.localize = (key, values) => key.endsWith(".v4_saved_map")
        ? "Gespeicherte Kartenansicht aus dem Verlauf, schreibgeschützt"
        : localize?.(key, values) ?? key;
    });
    const chip = chipOf(gallery);
    const text = chip.locator('span[aria-hidden="true"]');
    await expect(text).toContainText("Gespeicherte Kartenansicht");
    const fit = await text.evaluate((span) => {
      const chip = span.parentElement.getBoundingClientRect();
      const box = span.getBoundingClientRect();
      return { overflows: span.scrollWidth > span.clientWidth, start: box.left >= chip.left - 0.5, end: box.right <= chip.right + 0.5 };
    });
    expect(fit).toEqual({ overflows: true, start: true, end: true });
    const canvas = await canvasOf(gallery).boundingBox();
    const box = await chip.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width + 0.5);
  });

  test("forced colors border the chip", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const gallery = await loadGallery(page, { scenario: "history" });
    const probe = await page.evaluate(() => {
      const element = document.createElement("span");
      element.style.color = "ButtonBorder";
      document.body.append(element);
      return getComputedStyle(element).color;
    });
    const chip = chipOf(gallery);
    expect(await chip.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
    expect(await chip.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe(probe);
  });

  test("an attention chip keeps its meaning in forced colors", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const gallery = await loadGallery(page, { scenario: "plan-run-blocked" });
    // The held room sits in the plan's run list; its chip says why by icon and by word.
    const rows = gallery.getByRole("list", { name: /^(Next run|In this plan|After this run)$/ }).getByRole("listitem");
    await expect(rows).toHaveCount(3, { timeout: 20000 });
    const chip = rows.nth(1).locator(".ms-chip");
    await expect(chip).toBeVisible();
    await expect(chip.locator("svg")).toHaveCount(1);
    await expect(chip).toHaveText("Needs attention");
    const text = await page.evaluate(() => {
      const element = document.createElement("span");
      element.style.color = "CanvasText";
      document.body.append(element);
      return getComputedStyle(element).color;
    });
    // The icon paints in the system text colour, as the word does, on a
    // background of another colour, at its full size.
    expect(await chip.evaluate((element) => {
      const icon = element.querySelector("svg");
      const style = getComputedStyle(icon);
      const box = icon.getBoundingClientRect();
      return {
        fill: getComputedStyle(icon.querySelector("path")).fill,
        word: getComputedStyle(element).color,
        onBackground: getComputedStyle(icon.querySelector("path")).fill !== getComputedStyle(element).backgroundColor,
        shown: style.display !== "none" && style.visibility === "visible" && style.opacity === "1" && box.width >= 12 && box.height >= 12,
      };
    })).toEqual({ fill: text, word: text, onBackground: true, shown: true });
  });

  test("a German host dates the strip, chip and rows alike", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", viewport: { width: 1024, height: 768 } });
    const dates = { language: "de", timeZone: "Europe/Berlin" };
    await gallery.evaluate((element, applied) => { element.dates = applied; }, dates);
    const date = await formatted(page, SAVED_ONE, dates);
    expect(date).not.toBe(await formatted(page, SAVED_ONE));
    await expect(gallery.locator(".now-detail")).toHaveText(`${date} · 1 of 1`);
    await expect(chipOf(gallery)).toContainText(`${date} · 1 of 1`);
    await expectScreenReaderCopy(chipOf(gallery).getByText(`Saved map, read only, ${date}, 1 of 1`, { exact: true }));
    await expect(panelOf(gallery).locator(".snapshot span").first()).toHaveText(date);
  });
});
