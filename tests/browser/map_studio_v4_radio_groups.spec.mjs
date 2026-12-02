// Radio groups: the map view and a plan's Cleaning order are one radio group
// each, with one tab stop, on the checked radio.
import { expect, test } from "@playwright/test";

import { GALLERY_TAG, loadGallery, settleWorkspace, snapshot } from "./map_studio_v4_gallery.mjs";

// The ready plan in Edit, with `patch` over its draft and `extra` over the state.
const editDaily = async (page, patch = {}, extra = {}) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  await page.evaluate(({ tag, patch, extra }) => {
    const element = document.querySelector(tag);
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, workflow: "plan", planView: "edit", ...extra, planDraft: { ...state.planDraft, ...patch } });
  }, { tag: GALLERY_TAG, patch, extra });
  await settleWorkspace(gallery);
  await gallery.locator('[data-plan-edit-group="cleaning-order"] > summary').click();
  return { gallery };
};

test.describe("Map view", () => {
  test("the map view control is one radio group", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    const group = gallery.getByRole("radiogroup", { name: /view/i });
    const three = group.getByRole("radio", { name: "3D", exact: true });
    const top = group.getByRole("radio", { name: "2D", exact: true });
    await expect(group.getByRole("radio")).toHaveCount(2);
    // The floating shadow and the sunken track do not fight: one border, one raised shadow.
    const paint = await group.evaluate((element) => { const style = getComputedStyle(element); return [style.borderTopWidth, style.boxShadow !== "none"]; });
    expect(paint).toEqual(["1px", true]);
    await expect(three).toHaveAttribute("aria-checked", "true");
    // Only the checked radio is a tab stop.
    await expect(three).toHaveAttribute("tabindex", "0");
    await expect(top).toHaveAttribute("tabindex", "-1");
    await three.focus();
    await page.keyboard.press("ArrowRight");
    await expect(top).toBeFocused();
    await expect(top).toHaveAttribute("aria-checked", "true");
    await expect(three).toHaveAttribute("aria-checked", "false");
    await expect(top).toHaveAttribute("tabindex", "0");
    await expect(three).toHaveAttribute("tabindex", "-1");
    // Arrow keys wrap, and Left and Down and Up move the same way.
    await page.keyboard.press("ArrowRight");
    await expect(three).toBeFocused();
    await expect(three).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(top).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowDown");
    await expect(three).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowUp");
    await expect(top).toHaveAttribute("aria-checked", "true");
    expect((await snapshot(page)).view, "the 2D view is chosen").toBe("top");
  });
});

test.describe("Cleaning order", () => {
  test("a held Cleaning order keeps one tab stop, on the checked radio", async ({ page }) => {
    const { gallery } = await editDaily(page, { runBehavior: "ordered", dirty: true },
      { command: "pending", pendingAction: "save-plan" });
    const radios = gallery.getByRole("radiogroup", { name: "Cleaning order" }).getByRole("radio");
    await expect(radios).toHaveCount(2);
    for (const radio of await radios.all()) await expect(radio).toHaveAttribute("aria-disabled", "true");
    const stops = await radios.evaluateAll((items) => items.filter((item) => item.tabIndex === 0).map((item) => item.getAttribute("aria-checked")));
    expect(stops, "one tab stop, on the checked radio").toEqual(["true"]);
    await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  });
});

for (const ordered of [false, true]) {
  test(`the order segment switches numbers and arrows ${ordered ? "on for saved order" : "off for rotation"}`, async ({ page }) => {
    const gallery = await loadGallery(page);
    await page.evaluate(({ tag, ordered }) => {
      const module = window.__galleryModule;
      const state = module.createGalleryState("ready");
      document.querySelector(tag).replaceWorkspaceState({ ...state, workflow: "plan", planView: "edit", planDraft: {
        ...state.planDraft, runBehavior: ordered ? "intelligent" : "ordered",
      } });
    }, { tag: GALLERY_TAG, ordered });
    await gallery.locator('[data-plan-edit-group="cleaning-order"] > summary').click();
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    const order = gallery.getByRole("radiogroup", { name: "Cleaning order" });
    const choice = order.getByRole("radio", { name: ordered ? "Saved order" : "Smart Order", exact: true });
    await choice.click();
    await expect(choice).toBeChecked();
    await expect(order.getByRole("radio", { name: ordered ? "Smart Order" : "Saved order", exact: true })).not.toBeChecked();
    // The hint under the segment says what the order means.
    await expect(gallery.getByText(ordered ? "Top to bottom, as listed" : "Longest-waiting first", { exact: true })).toBeVisible();
    expect((await snapshot(page)).planDraft.runBehavior).toBe(ordered ? "ordered" : "intelligent");
    const rooms = gallery.getByRole("list", { name: "Rooms", exact: true });
    await expect(rooms.getByRole("button", { name: /^Move .* (earlier|later)$/ })).toHaveCount(ordered ? 6 : 0);
    await expect(rooms.locator(".ms-chip.ms-num")).toHaveText(ordered ? ["1", "2", "3"] : []);
  });
}
