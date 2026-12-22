// Plan Edit as a compact room list with one settings sheet per room or
// custom area, and Custom areas drawn on the map.
import { expect, test } from "@playwright/test";
import { loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";

const canvas = (gallery) => gallery.locator("matic-map-canvas-v4");

/** Where a map point in metres sits on the page, once the map has drawn it. */
const onPage = async (gallery, point) => {
  await expect.poll(() => canvas(gallery).evaluate((element, at) => Boolean(element.rendererController?.mapToScreen(at)), point)).toBe(true);
  return canvas(gallery).evaluate((element, at) => {
    const screen = element.rendererController.mapToScreen(at);
    const box = element.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + screen.x, y: box.top + screen.y };
  }, point);
};

const roomCentre = async (page, name) => {
  const { resources } = await snapshot(page);
  const { rooms, metersPerCell, origin } = resources.scene.value.metadata;
  const room = rooms.find((candidate) => candidate.name === name);
  return { x: (room.center[0] + origin[0]) * metersPerCell, y: (room.center[1] + origin[1]) * metersPerCell };
};

test.describe("plan room sheet", () => {
  test("each row says its settings in one line and opens a grouped sheet; Back and Escape return to the row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop" });
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
    await expect(kitchen).toHaveAccessibleDescription("Vacuum · Optimal · Smart Stop 80%");
    await expect(gallery.getByRole("button", { name: "Settings for Entryway", exact: true }))
      .toHaveAccessibleDescription("Vacuum · Optimal · Smart Stop");
    // The rooms come before the plan's name and rules.
    const tops = [];
    for (const part of [".edit-rooms", "[data-plan-rules]"]) tops.push((await gallery.locator(part).boundingBox()).y);
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);

    await kitchen.click();
    const sheet = gallery.locator("[data-room-sheet]");
    await expect(gallery.getByRole("heading", { level: 2, name: "Kitchen", exact: true })).toBeFocused();
    for (const name of ["Cleaning", "Stopping", "Limits"]) {
      await expect(sheet.getByRole("region", { name, exact: true })).toBeVisible();
    }
    await expect(sheet.getByRole("group", { name: "Cleaning routine for Kitchen" })).toBeVisible();
    await expect(sheet.getByRole("switch", { name: "Tiptoe for Kitchen" })).toBeVisible();
    await expect(sheet.getByRole("switch", { name: "Smart Stop for Kitchen" })).toHaveAttribute("aria-checked", "true");
    // The sheet replaces the room list and the plan form.
    await expect(gallery.getByRole("checkbox", { name: "Include Kitchen" })).toHaveCount(0);
    await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveCount(0);

    await sheet.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("vacuum_and_mop");
    await gallery.getByRole("button", { name: "Back to Daily clean", exact: true }).click();
    await expect(kitchen).toBeFocused();
    await expect(kitchen).toHaveAccessibleDescription("Vacuum and mop · Optimal · Smart Stop 80%");
    expect((await snapshot(page)).planDraft.dirty).toBe(true);

    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(kitchen).toBeFocused();
    // Escape left the sheet, not the editor.
    expect((await snapshot(page)).planView).toBe("edit");
  });

  test("a custom area's sheet holds its cleaning mode and Smart Stop", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-area-sheet" });
    const sheet = gallery.locator("[data-room-sheet]");
    await expect(gallery.getByRole("heading", { level: 2, name: "Entryway", exact: true })).toBeVisible();
    await expect(sheet.getByRole("region", { name: "Limits" })).toHaveCount(0);
    const stop = sheet.getByRole("switch", { name: "Smart Stop for Entryway" });
    await expect(stop).toHaveAttribute("aria-checked", "true");
    await stop.click();
    await expect(stop).toHaveAttribute("aria-checked", "false");
    expect((await snapshot(page)).planDraft.areas.find((area) => area.areaId === "entryway").smartStop).toBe(false);
  });

  test("a save in progress holds the sheet's controls and says why", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-room-sheet" });
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "pending", pendingAction: "save-plan" }));
    const mode = gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" });
    await expect(mode).toHaveAttribute("aria-disabled", "true");
    await expect(mode).toHaveAccessibleDescription("Waiting for Home Assistant to save the plan.");
    await mode.evaluate((select) => { select.value = "mop"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await expect(mode).toHaveValue("vacuum");
    expect((await snapshot(page)).planDraft.rooms[0].cleaningMode).toBe("vacuum");
  });

  test("Escape on a native select leaves the room sheet open", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-room-sheet" });
    const sheet = gallery.locator("[data-room-sheet]");
    const mode = sheet.getByRole("combobox", { name: "Cleaning mode for Kitchen" });
    await mode.focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeVisible();
    await expect(mode).toBeFocused();
  });

  test("Escape on the map closes the sheet, not the editor", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop" });
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
    const sheet = gallery.locator("[data-room-sheet]");
    await kitchen.click();
    await expect(sheet).toBeVisible();
    await canvas(gallery).focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(kitchen).toBeFocused();
    const state = await snapshot(page);
    expect([state.workflow, state.planView, state.dialog]).toEqual(["plan", "edit", null]);
  });

  test("a sheet opened from a row low in the list opens with Back in view", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-ordered", narrow: true });
    const rows = gallery.locator("[data-room-disclosure]");
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    await last.click();
    const sheet = gallery.locator("[data-room-sheet]");
    await expect(gallery.locator("#workspace-title")).toBeFocused();
    await expect(gallery.locator(".panel-back")).toBeInViewport({ ratio: 1 });
  });

  test("a map tap that unticks the open room closes its sheet for good", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-room-sheet" });
    const sheet = gallery.locator("[data-room-sheet]");
    await expect(gallery.getByRole("heading", { level: 2, name: "Kitchen", exact: true })).toBeVisible();
    const at = await onPage(gallery, await roomCentre(page, "Kitchen"));
    await page.mouse.click(at.x, at.y);
    await expect(sheet).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).expandedRoom).toBeNull();
    const kitchen = gallery.getByRole("checkbox", { name: "Include Kitchen", exact: true });
    await expect(kitchen).not.toBeChecked();
    // Focus goes to the room's checkbox, not to another room's.
    await expect(kitchen).toBeFocused();
    await kitchen.click();
    await expect(kitchen).toBeChecked();
    await expect(sheet).toHaveCount(0);
  });

  test("picking rooms takes a tap on the map or on the list", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-ordered" });
    const bedroom = gallery.getByRole("checkbox", { name: "Include Bedroom", exact: true });
    await expect(bedroom).not.toBeChecked();
    const at = await onPage(gallery, await roomCentre(page, "Bedroom"));
    await page.mouse.click(at.x, at.y);
    await expect(bedroom).toBeChecked();
    await expect(gallery.getByRole("button", { name: "Settings for Bedroom", exact: true }))
      .toHaveAccessibleDescription(/^Vacuum · /);
    await bedroom.click();
    await expect(bedroom).not.toBeChecked();
    expect((await snapshot(page)).planDraft.rooms.map((room) => room.roomId)).not.toContain("room-d");
  });

  test("on a phone the sheet stands alone and keeps 44 px targets @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true });
    const sheet = gallery.locator("[data-room-sheet]");
    await expect(sheet).toBeVisible();
    for (const control of await sheet.locator("button:visible, select:visible").all()) {
      const box = await control.boundingBox();
      expect(box.height, await control.evaluate((element) => element.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

test.describe("custom areas on the map", () => {
  test("rows highlight their area by pointer and keyboard; a tap on an area opens it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    const dining = gallery.locator('[data-area-row="dining"]');
    await dining.hover();
    await expect.poll(async () => (await snapshot(page)).areaFocus).toBe("dining");
    await gallery.locator('[data-area-row="entryway"]').focus();
    await expect.poll(async () => (await snapshot(page)).areaFocus).toBe("entryway");
    await page.mouse.move(0, 0);
    await gallery.locator("[data-area-new]").focus();
    await expect.poll(async () => (await snapshot(page)).areaFocus).toBe(null);

    const at = await onPage(gallery, { x: 5.5, y: 2 });
    // Seed the visual focus without DOM focus, so this exercises state cleanup
    // even when leaving the list produces no blur or pointerleave event.
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), areaFocus: "dining" }));
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => {
      const { workflow, selection } = await snapshot(page);
      return { workflow, areaId: selection.areaId };
    }).toEqual({ workflow: "areaReview", areaId: "dining" });
    expect((await snapshot(page)).areaFocus).toBe(null);
  });

  test("a tap off every area keeps the list; a held list opens nothing", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await expect(gallery.locator('[data-area-row="dining"]')).toBeVisible();
    // This point is between the synthetic areas, not the dining area below.
    const outside = await onPage(gallery, { x: 5.5, y: 3 });
    await page.mouse.click(outside.x, outside.y);
    expect((await snapshot(page)).workflow).toBe("areas");

    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "pending" }));
    const at = await onPage(gallery, { x: 5.5, y: 2 });
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(200);
    expect((await snapshot(page)).workflow).toBe("areas");
  });
});
