// A lived-in house instead of the four-room stage: eight rooms with the names
// people give them, five saved plans (one with a room the Matic app removed,
// one with a long name, one paused), custom areas and a run in progress.
import { expect, test } from "@playwright/test";
import { loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";

const PHONE = { width: 390, height: 844 };
const LONG_NAME = "Weekday morning before work and the school run";

test.describe("plans in a lived-in house", () => {
  test("the picker lists every plan, wraps a long name and says what was skipped", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plans", viewport: PHONE });
    const plans = gallery.getByRole("list").filter({ hasText: "Weekend deep clean" }).getByRole("listitem");
    await expect(plans).toHaveCount(6);
    await expect(plans.filter({ hasText: LONG_NAME })).toContainText("4 rooms · Saved order");
    await expect(plans.filter({ hasText: "Weekend deep clean" })).toContainText("8 rooms · 1 skipped");
    await expect(plans.filter({ hasText: "Guest ready" })).toContainText("Paused");
    // The long name is read whole in the list, not cut short.
    const title = plans.filter({ hasText: LONG_NAME }).locator("bdi").first();
    expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });

  test("Run lists the rooms still on the map and names the room that is gone", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plan-run", viewport: PHONE });
    await expect(gallery.getByRole("list", { name: "Next run" }).getByRole("listitem")).toHaveCount(8);
    await expect(gallery.locator("[data-missing-rooms]")).toContainText("Sunroom");
  });

  test("a long plan name wraps to two lines in the heading before it is cut", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plans", viewport: PHONE });
    await gallery.getByRole("button", { name: new RegExp(LONG_NAME) }).first().click();
    const heading = gallery.getByRole("heading", { level: 2, name: LONG_NAME });
    await expect(heading).toBeVisible();
    const lines = await heading.locator("bdi").evaluate((element) => {
      const { lineHeight } = getComputedStyle(element);
      return { lines: Math.round(element.getBoundingClientRect().height / Number.parseFloat(lineHeight)), clipped: element.scrollHeight > element.clientHeight + 1 };
    });
    expect(lines).toEqual({ lines: 2, clipped: false });
  });

  test("unticking a room with the keyboard keeps focus on its checkbox", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plan-edit", viewport: PHONE });
    const kitchen = gallery.getByRole("checkbox", { name: "Include Kitchen", exact: true });
    await kitchen.focus();
    await page.keyboard.press("Space");
    await expect(kitchen).not.toBeChecked();
    await expect(kitchen).toBeFocused();
    expect((await snapshot(page)).planDraft.rooms.map((room) => room.roomId)).not.toContain("kitchen");
    await page.keyboard.press("Space");
    await expect(kitchen).toBeChecked();
    await expect(kitchen).toBeFocused();
  });

  test("unticking a room by touch or mouse leaves the list where it was", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plan-edit", viewport: { width: 390, height: 500 } });
    const first = gallery.locator(".edit-rooms .ms-group").first().getByRole("checkbox").first();
    await first.scrollIntoViewIfNeeded();
    const name = await first.getAttribute("aria-label");
    const scrolled = () => first.evaluate((element) => {
      const tops = [];
      for (let node = element; node; node = node.assignedSlot ?? node.parentNode ?? node.host) if (node.scrollTop > 0) tops.push(node.scrollTop);
      return tops;
    });
    const before = await scrolled();
    await first.click();
    await expect(gallery.getByRole("checkbox", { name, exact: true })).not.toBeChecked();
    await expect(gallery.getByRole("checkbox", { name, exact: true })).toBeFocused();
    expect(await scrolled()).toEqual(before);
  });

  test("every room checkbox is a 44px target even beside a long settings line", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plan-edit", viewport: PHONE });
    await expect(gallery.getByRole("checkbox", { name: "Include Sunroom", exact: true })).toBeVisible();
    const boxes = await gallery.locator(".edit-rooms .ms-group").first().getByRole("checkbox").evaluateAll((inputs) =>
      inputs.map((input) => {
        const box = input.closest("label").getBoundingClientRect();
        return [Math.round(box.width), Math.round(box.height)];
      }));
    expect(boxes).toHaveLength(9);
    for (const [width, height] of boxes) {
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  });

  test("a run in progress keeps Stop in reach and says once why every plan waits", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "house-plan-running", viewport: PHONE });
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeVisible();
    const reason = "You can start a new clean when it's done.";
    await expect(gallery.getByText(reason, { exact: true })).toHaveCount(1);
    await expect(gallery.getByText("Stop the current clean first.")).toHaveCount(0);
    const runs = gallery.locator(".saved-row__run");
    await expect(runs).toHaveCount(4);
    for (const run of await runs.all()) await expect(run).toHaveAccessibleDescription(reason);
  });
});
