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
  test("View exposes three pressed-state choices and persists the household selection", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    await settleWorkspace(gallery);
    await gallery.getByRole("button", { name: "Map options", exact: true }).click();
    const group = gallery.getByRole("group", { name: "View", exact: true });
    const choices = group.getByRole("button");
    await expect(choices).toHaveText(["3D", "2D photo", "2D rooms", "Map controls", "Fit map", "Ride along in 3D"], { useInnerText: true });
    await expect(group.getByRole("button", { name: "3D", exact: true })).toHaveAttribute("aria-pressed", "true");
    await group.getByRole("button", { name: "2D rooms", exact: true }).click();
    expect((await snapshot(page)).view).toBe("top");
    expect((await snapshot(page)).appearance).toBe("rooms");
    await gallery.getByRole("button", { name: "Map options", exact: true }).click();
    await expect(group.getByRole("button", { name: "2D rooms", exact: true })).toHaveAttribute("aria-pressed", "true");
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
    await expect(gallery.getByText(ordered ? "Follow the saved list from top to bottom." : "Clean the rooms that have waited longest first.", { exact: true })).toBeVisible();
    expect((await snapshot(page)).planDraft.runBehavior).toBe(ordered ? "ordered" : "intelligent");
    const rooms = gallery.getByRole("list", { name: "Rooms", exact: true });
    await expect(rooms.getByRole("button", { name: /^Move .* (earlier|later)$/ })).toHaveCount(ordered ? 6 : 0);
    await expect(rooms.locator(".ms-chip.ms-num")).toHaveText(ordered ? ["1", "2", "3"] : []);
  });
}
