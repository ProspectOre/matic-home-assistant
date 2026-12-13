import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";

for (const [scenario, multipleFloors] of [["history-comparison", false], ["history-floors", true]]) {
  test(`the saved-map date leaves Map options clear at compact widths (${scenario})`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario, narrow: true });
    const date = gallery.locator(".map-rail > .ms-chip").filter({ hasText: "Saved map" });
    await expect(date).toBeVisible();
    const floor = gallery.getByRole("combobox", { name: "Choose floor" });
    await expect(floor).toHaveCount(multipleFloors ? 1 : 0);
    for (const width of [320, 390, 480]) {
      await page.setViewportSize({ width, height: 844 });
      for (const name of ["Map options"]) {
        const control = gallery.getByRole("button", { name, exact: true });
        await expect(control).toBeVisible();
        const button = await control.boundingBox();
        const chip = await date.boundingBox();
        expect(chip.y, `${width}px ${name}`).toBeGreaterThanOrEqual(button.y + button.height);
        expect(chip.y - button.y, "the date follows the tools in the next row").toBeLessThan(60);
        if (multipleFloors) {
          const picker = await floor.boundingBox();
          const overlap = Math.min(picker.x + picker.width, button.x + button.width) - Math.max(picker.x, button.x);
          expect(overlap, `${width}px floor picker and ${name}`).toBeLessThanOrEqual(0);
        }
      }
    }
  });
}

test("Home spaces the last clean text and gives a single shortcut the whole row", async ({ page }) => {
  const gallery = await loadGallery(page, { viewport: { width: 1440, height: 900 } });
  const lastClean = gallery.getByRole("button", { name: /^Last clean,/ });
  await expect(lastClean).toBeVisible();
  const heading = await lastClean.locator("strong").boundingBox();
  const summary = await lastClean.locator("small").boundingBox();
  expect(summary.y).toBeGreaterThan(heading.y + heading.height);
  const shortcuts = gallery.getByRole("group", { name: "Shortcuts" });
  const shortcut = shortcuts.locator(".shortcut");
  await expect(shortcut).toHaveCount(1);
  const widths = await Promise.all([shortcuts.boundingBox(), shortcut.boundingBox()]);
  expect(widths[0].width - widths[1].width).toBeLessThanOrEqual(2);
});

test("Home exposes four clean actions and keeps Run beside each shortcut on a phone @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", narrow: true });
  const actions = gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button");
  await expect(actions).toHaveCount(4);
  await expect(actions.nth(2)).toHaveAccessibleName("Clean an area");
  await expect(actions.nth(3)).toHaveAccessibleName("Repeat");
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const boxes = await actions.evaluateAll(buttons => buttons.map(button => {
      const { x, y, width: widthPx, height } = button.getBoundingClientRect();
      return { x, y, width: widthPx, height };
    }));
    expect(Math.abs(boxes[0].y - boxes[1].y), `${width}px first action row`).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes[2].y - boxes[3].y), `${width}px second action row`).toBeLessThanOrEqual(1);
    expect(boxes[2].y).toBeGreaterThan(boxes[0].y);
    expect(boxes[1].x).toBeGreaterThan(boxes[0].x + boxes[0].width);
    expect(boxes[3].x).toBeGreaterThan(boxes[2].x + boxes[2].width);
    for (const box of boxes) {
      expect(box.width, `${width}px touch target width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${width}px touch target height`).toBeGreaterThanOrEqual(44);
    }
    const group = gallery.getByRole("group", { name: "Shortcuts" });
    const rows = group.locator("article");
    await expect(rows).toHaveCount(3);
    const bounds = await group.boundingBox();
    let bottom = bounds.y;
    for (const row of await rows.all()) {
      const box = await row.boundingBox();
      expect(box.width).toBeCloseTo(bounds.width, 0);
      expect(box.y).toBeGreaterThanOrEqual(bottom);
      bottom = box.y + box.height;
      const [open, run] = await Promise.all([
        row.locator(".shortcut-open").boundingBox(),
        row.getByRole("button", { name: /^Run / }).boundingBox(),
      ]);
      expect(run.x).toBeGreaterThanOrEqual(open.x + open.width);
      expect(run.x + run.width).toBeLessThanOrEqual(width);
      expect(run.y + run.height / 2).toBeGreaterThanOrEqual(open.y);
      expect(run.y + run.height / 2).toBeLessThanOrEqual(open.y + open.height);
      expect(Math.min(open.width, open.height, run.width, run.height)).toBeGreaterThanOrEqual(44);
    }
  }
});

for (const [scenario, width, height] of [["area-review-new", 1024, 768], ["area-review-saved", 1440, 900]]) {
  test(`${scenario} leaves space between a room label and the map edge`, async ({ page }) => {
    await page.addInitScript(() => {
      const plates = new WeakMap();
      window.roomLabelInset = undefined;
      const proto = CanvasRenderingContext2D.prototype;
      const fillRect = proto.fillRect;
      const fillText = proto.fillText;
      proto.fillRect = function (x, y, width, height) {
        if (this.canvas.classList.contains("overlay-canvas") && height === 20) {
          plates.set(this, [x, y, width]);
        }
        return fillRect.call(this, x, y, width, height);
      };
      proto.fillText = function (text, ...args) {
        if (text === "Kitchen" && plates.has(this)) {
          const [x, y, width] = plates.get(this);
          const bounds = this.canvas.getBoundingClientRect();
          window.roomLabelInset = Math.min(x, y, bounds.width - x - width, bounds.height - y - 20);
        }
        return fillText.call(this, text, ...args);
      };
    });
    const gallery = await loadGallery(page, { scenario, viewport: { width, height } });
    await expect(gallery.getByText("Rooms covered", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.roomLabelInset)).toBeGreaterThan(2);
  });
}
