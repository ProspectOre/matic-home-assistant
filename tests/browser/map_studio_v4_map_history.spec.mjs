import { expect, test } from "@playwright/test";
import { loadGallery, panelOf, patchState, snapshot } from "./map_studio_v4_gallery.mjs";
import { chipOf, floorSnapshots, formatted } from "./map_studio_v4_map_surface_fixture.mjs";

const SAVED_ONE = "2026-08-28T11:30:00Z";

test.describe("History", () => {
  test("the Now bar reads the saved map's date and position on a phone too @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", narrow: true });
    const date = await formatted(page, SAVED_ONE);
    await expect(gallery.locator(".sheet-grip .now-title")).toHaveText("Saved map");
    await expect(gallery.locator(".sheet-grip .now-detail")).toHaveText(`${date} · 1 of 1`);
    await expect(chipOf(gallery)).toBeVisible();
  });

  test("the body says it once, lists floors with Live or Saved map trails and offers no row back", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history-floors" });
    const panel = panelOf(gallery);
    await expect(gallery.locator("matic-map-canvas-v4 .scene-window")).toHaveAttribute(
      "aria-label", "Saved read-only map for Saved floor 1. Live robot position is hidden.",
    );
    await expect(panel.getByText(/never show where the robot is now/)).toHaveCount(1);
    await expect(panel.getByText(/Return to current floor/)).toHaveCount(0);
    await expect(panel.getByText("Current", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("Read only", { exact: true })).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 3, name: "Mapped floors" })).toBeVisible();
    const floors = panel.getByRole("group", { name: "Mapped floors" });
    const live = floors.getByRole("button", { name: "Current floor Live", exact: true });
    const saved = floors.getByRole("button", { name: "Saved floor 1 Saved map", exact: true });
    await expect(live).toHaveAttribute("aria-current", "false");
    await expect(saved).toHaveAttribute("aria-current", "true");
    await live.click();
    await expect.poll(async () => (await snapshot(page)).selection.floorId).toBe("current");
    await expect(live).toHaveAttribute("aria-current", "true");
    // Two snapshots on the live floor: rows, no scrubber.
    await expect(panel.getByRole("slider")).toHaveCount(0);
    await expect(panel.locator(".snapshot")).toHaveCount(2);
    // One floor: no group at all.
    const state = await snapshot(page);
    const catalog = state.resources.history.value;
    await patchState(gallery, { resources: { ...state.resources, history: { ...state.resources.history, value: { ...catalog, floors: catalog.floors.filter((floor) => floor.id === "current") } } } });
    await expect(panel.getByRole("group", { name: "Mapped floors" })).toHaveCount(0);
  });

  test("the scrubber appears from three snapshots, ends at Oldest and Newest on a saved floor and fits a 320 px sheet @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history-floors", narrow: true, viewport: { width: 320, height: 844 } });
    const panel = gallery.locator(".mobile-sheet");
    const snapshots = await floorSnapshots(page, "saved-1");
    expect(snapshots).toHaveLength(4);
    const slider = panel.getByRole("slider", { name: "Map timeline" });
    await expect(slider).toHaveAttribute("min", "0");
    await expect(slider).toHaveAttribute("max", "3");
    await expect(slider).toHaveClass(/ms-range/);
    await expect(panel.locator(".timeline-ends span")).toHaveText(["Oldest", "Newest"]);
    const [width, container] = await slider.evaluate((input) => [input.getBoundingClientRect().width, input.parentElement.getBoundingClientRect().width]);
    expect(width).toBeLessThanOrEqual(container + 0.5);
    expect(await panel.locator(".sheet-body").evaluate((body) => body.scrollWidth <= body.clientWidth), "no sideways scroll").toBe(true);
    await expect(slider).toHaveAttribute("aria-valuetext", await formatted(page, snapshots[1].createdAt));
    await expect(slider).toHaveValue("1");
    const preview = (value) => slider.evaluate((input, next) => { input.value = next; input.dispatchEvent(new Event("input", { bubbles: true })); }, value);
    await preview("3");
    await expect(slider).toHaveAttribute("aria-valuetext", await formatted(page, snapshots[3].createdAt));
    await preview("0");
    await expect(slider).toHaveAttribute("aria-valuetext", await formatted(page, snapshots[0].createdAt));
    const rows = panel.locator(".snapshot");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(0)).toHaveAttribute("aria-current", "false");
    await expect(rows.nth(1).locator("span").first()).toHaveText(await formatted(page, snapshots[1].createdAt));
    await expect(rows.nth(1).locator("small")).toHaveText("2 of 4");
    await rows.nth(3).click();
    await expect.poll(async () => (await snapshot(page)).selection.historyId).toBe(snapshots[3].id);
    // A saved floor has no live map, so its scrubber ends at its newest map
    // and never changes floor under the thumb; leaving History is the way back.
    await slider.evaluate((input) => { input.value = "3"; input.dispatchEvent(new Event("change", { bubbles: true })); });
    await expect.poll(async () => (await snapshot(page)).selection.historyId).toBe(snapshots[3].id);
    expect((await snapshot(page)).selection.floorId).toBe("saved-1");
    expect((await snapshot(page)).workflow).toBe("history");
    await expect(chipOf(gallery)).toBeVisible();
  });

  test("leaving History is the one way back to live; Stop shows while the robot works; a saved floor while live shows only the reason", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history" });
    const bar = gallery.locator(".action-bar");
    const strip = gallery.locator(".now-bar");
    await expect(gallery.getByRole("button", { name: "Show live map" })).toHaveCount(0);
    await patchState(gallery, { activity: "cleaning" });
    await expect(strip.getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: /^Start|^Clean|^Run/ })).toHaveCount(0);
    // The last saved map while the live one is unavailable: no button, and one
    // line, first in the body, that it recovers by itself.
    const panel = panelOf(gallery);
    const RECOVERS = "Cleaning becomes available automatically when the live map is ready.";
    await patchState(gallery, { activity: "docked", dataMode: "live" });
    await expect(bar).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /Live map required|Show live map/ })).toHaveCount(0);
    await expect(panel.getByText(RECOVERS, { exact: true })).toHaveText(RECOVERS);
    await patchState(gallery, { dataMode: "live", activity: "cleaning" });
    await expect(strip.getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expect(panel.getByText(RECOVERS, { exact: true })).toHaveText(RECOVERS);
    // Leaving History, here by its Back button, returns to the live current floor.
    await patchState(gallery, { dataMode: "history", activity: "docked", selection: { ...(await snapshot(page)).selection, floorId: "saved-1", historyId: "saved-one" } });
    await expect(chipOf(gallery)).toBeVisible();
    await panel.getByRole("button", { name: "Back to Activity" }).click();
    await expect.poll(async () => (await snapshot(page)).dataMode).toBe("live");
    const after = await snapshot(page);
    expect([after.workflow, after.selection.floorId, after.selection.historyId]).toEqual(["runs", "current", null]);
    await expect(chipOf(gallery)).toHaveCount(0);
    await expect(gallery.locator(".now-title")).not.toHaveText("Saved map");
  });

  test("on a phone a saved map offers only the Now bar's Pause and Stop while the robot works @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", narrow: true });
    const now = gallery.locator(".now-bar");
    await patchState(gallery, { activity: "cleaning" });
    await expect(now.getByRole("button")).toHaveText(["Pause", "Stop"]);
    await expect(gallery.locator(".action-bar")).toHaveCount(0);
    await patchState(gallery, { activity: "cleaning", dataMode: "live" });
    await expect(now.getByRole("button")).toHaveText(["Pause", "Stop"]);
    await expect(gallery.locator(".action-bar")).toHaveCount(0);
  });

  for (const narrow of [false, true]) {
    test(`held floor rows, saved-map rows and scrubber say why while a command runs${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "history-floors", narrow });
      const panel = narrow ? gallery.locator(".mobile-sheet") : panelOf(gallery);
      const before = await snapshot(page);
      await patchState(gallery, { command: "pending" });
      const live = panel.getByRole("button", { name: "Current floor Live", exact: true });
      const row = panel.locator(".snapshot").nth(0);
      const slider = panel.getByRole("slider", { name: "Map timeline" });
      for (const [control, label] of [[live, "floor row"], [row, "saved-map row"], [slider, "scrubber"]]) {
        await expect(control, label).toHaveAttribute("aria-disabled", "true");
        await expect(control, label).toHaveAccessibleDescription("Waiting for the current change to finish.");
      }
      await expect(panel.locator("fieldset")).toHaveCount(0);
      await live.click({ force: true });
      await row.click({ force: true });
      await slider.evaluate((input) => { input.value = "0"; input.dispatchEvent(new Event("change", { bubbles: true })); });
      const after = await snapshot(page);
      expect(after.selection).toEqual(before.selection);
      await expect(slider).toHaveValue("1");
      await patchState(gallery, { command: "starting" });
      await expect(slider).toHaveAccessibleDescription("Waiting for the robot to begin.");
      await patchState(gallery, { command: "idle" });
      await expect(slider).not.toHaveAttribute("aria-disabled", "true");
      await expect(live).not.toHaveAttribute("aria-disabled", "true");
    });
  }
});
