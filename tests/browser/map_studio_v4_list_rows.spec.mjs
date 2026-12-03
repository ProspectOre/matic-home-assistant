// Grouped list rows: a selected row is told apart by more than colour, a
// group's rows join into one rounded surface, and a separator starts where
// the row's text starts.
import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { openPlanPicker, openPlanRooms } from "./map_studio_v4_panel_fixture.mjs";

const roomsGroup = (gallery) => gallery.getByRole("list", { name: "Rooms to clean", exact: true });
const roomBox = (gallery, name) => roomsGroup(gallery).getByRole("checkbox", { name: new RegExp(`^${name}( |$)`) });

test.describe("list rows", () => {
  test("a selected saved-map row carries a thick start edge that follows the writing direction", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history" });
    const row = gallery.getByRole("button", { name: /\d+ of \d+$/ }).first();
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("aria-current", "true");
    // Colour alone does not mark selection (WCAG 1.4.1): a thick start edge does, and it
    // takes no space, so the text sits where the same row's text sits unselected.
    const probe = (current) => row.evaluate((element, value) => {
      element.setAttribute("aria-current", value);
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) if (node.textContent.trim()) break;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return { shadow: getComputedStyle(element).boxShadow, left: box.left, right: box.right, width: element.getBoundingClientRect().width };
    }, current);
    const both = async () => {
      const plain = await probe("false");
      return { plain, selected: await probe("true") };
    };
    const ltr = await both();
    expect(ltr.plain.shadow).toBe("none");
    expect(ltr.selected.shadow).toMatch(/ 3px 0px 0px 0px inset$/);
    expect(Math.abs(ltr.selected.left - ltr.plain.left)).toBeLessThanOrEqual(0.5);
    expect(ltr.selected.width).toBe(ltr.plain.width);
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await expect.poll(async () => (await both()).selected.shadow).toMatch(/ -3px 0px 0px 0px inset$/);
    const rtl = await both();
    expect(Math.abs(rtl.selected.right - rtl.plain.right)).toBeLessThanOrEqual(0.5);
    expect(rtl.selected.width).toBe(rtl.plain.width);
  });

  test("a group's separator starts where the row's text starts", async ({ page }) => {
    // The first text node in a row is where its text starts; a lead icon or a
    // checkbox holds no text, so the same probe works for every row shape.
    const separatorGap = (row) => row.evaluate((element) => {
      const item = element.closest("li");
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
      const range = document.createRange();
      range.selectNodeContents(walker.nextNode());
      const start = item.getBoundingClientRect().left + parseFloat(getComputedStyle(item, "::before").left);
      // The box that holds the text: a number chip pads its own digit.
      return Math.abs(start - range.startContainer.parentElement.getBoundingClientRect().left);
    });
    const picker = await loadGallery(page, { scenario: "plans" });
    // Plain rows, then the lead row ("Create a plan"): neither is the first row.
    for (const row of [picker.getByRole("button", { name: /^Weekend refresh/ }), picker.getByRole("button", { name: "Create a plan", exact: true })]) {
      await expect(row).toBeVisible();
      expect(await separatorGap(row)).toBeLessThanOrEqual(1);
    }
    await page.goto("about:blank");
    const edit = await loadGallery(page, { scenario: "plan-edit-ordered" });
    await openPlanRooms(edit);
    const rooms = edit.getByRole("list", { name: "Rooms", exact: true }).getByRole("listitem");
    await expect(rooms.first()).toBeVisible();
    expect(await rooms.count()).toBeGreaterThan(1);
    // Rows with a checkbox start their text after it; the disclosure holds it for included rooms.
    const second = rooms.nth(1).getByRole("button", { name: /^Settings for / });
    await expect(second).toBeVisible();
    expect(await separatorGap(second)).toBeLessThanOrEqual(1);
  });

  test("distinguishes selected rows in every list", async ({ page }) => {
    // Selected state lives on .ms-row[data-selected="true"], so a row that
    // misses the class keeps the attribute and loses the distinction. Counting
    // [data-selected] rows cannot see that, which is how the plan room list
    // shipped looking identical whether a room was in the plan or not.
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    await openPlanRooms(gallery);
    const inspector = gallery.locator(".inspector");
    const rows = inspector.getByRole("list", { name: "Rooms", exact: true }).getByRole("listitem");
    await expect(rows.first()).toBeVisible();
    const distinct = await rows.evaluateAll((elements) => {
      const shade = (element) => {
        const style = getComputedStyle(element);
        return `${style.backgroundColor}|${style.borderTopColor}`;
      };
      const on = elements.filter((element) => element.dataset.selected === "true").map(shade);
      const off = elements.filter((element) => element.dataset.selected !== "true").map(shade);
      return on.length > 0 && off.length > 0 && !on.some((value) => off.includes(value));
    });
    expect(distinct).toBe(true);
  });
});

test.describe("the Rooms view rows", () => {
  test("adjacent selected rooms are one rounded surface: square rows, outer corners only", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready" });
    const rows = roomsGroup(gallery).getByRole("listitem");
    await expect(rows.nth(2)).toBeVisible();
    const radii = (row) => row.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderStartStartRadius, style.borderStartEndRadius, style.borderEndStartRadius, style.borderEndEndRadius].map((value) => parseFloat(value));
    });
    for (const row of [rows.nth(0), rows.nth(1)]) await expect(row).toHaveAttribute("data-selected", "true");
    const [first, second, last] = [await radii(rows.first()), await radii(rows.nth(1)), await radii(rows.last())];
    expect(first[0]).toBeGreaterThan(0);
    expect(first[1]).toBeGreaterThan(0);
    expect(first.slice(2)).toEqual([0, 0]);
    expect(second).toEqual([0, 0, 0, 0]);
    expect(last.slice(0, 2)).toEqual([0, 0]);
    expect(last[2]).toBeGreaterThan(0);
    expect(last[3]).toBeGreaterThan(0);
  });

  test("a selected row takes the Highlight fill in forced colors", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const gallery = await loadGallery(page, { scenario: "rooms-ready" });
    const row = roomsGroup(gallery).getByRole("listitem").first();
    const highlight = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.cssText = "background: Highlight; forced-color-adjust: none";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    await expect(row).toHaveCSS("background-color", highlight);
    await expect(roomBox(gallery, "Kitchen")).toBeVisible();
  });
});
