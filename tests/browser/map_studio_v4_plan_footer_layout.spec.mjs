import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { openPlanPicker, openPlanRules } from "./map_studio_v4_panel_fixture.mjs";

const settleSheet = (gallery) => gallery.locator(".mobile-sheet").evaluate((element) => new Promise((resolve) => {
  let last = -1;
  let stable = 0;
  const tick = () => {
    const height = element.getBoundingClientRect().height;
    stable = Math.abs(height - last) < 0.5 ? stable + 1 : 0;
    last = height;
    if (stable >= 4) resolve(height);
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));

test("short phone keeps plan footer reachable below the reserved map controls", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const gallery = await loadGallery(page);
  await gallery.locator(".stage").evaluate((stage) => { stage.style.minBlockSize = "0"; stage.style.blockSize = "568px"; });
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await settleSheet(gallery);
  const sheet = gallery.locator(".mobile-sheet");
  // Half height keeps the plan's rooms on the map in view.
  await expect(sheet).toHaveAttribute("data-detent", "half");
  // The form's last control scrolls above the footer.
  await openPlanRules(gallery);
  const runEnd = gallery.getByRole("switch", { name: "Skip occupied rooms" });
  await runEnd.scrollIntoViewIfNeeded();
  await expect(runEnd).toBeInViewport();
  const footer = await gallery.locator(".action-bar").boundingBox();
  expect(footer.y + footer.height).toBeLessThanOrEqual(568);
  const body = await sheet.boundingBox();
  const view = await gallery.getByRole("button", { name: "Map options", exact: true }).boundingBox();
  expect(body.y).toBeGreaterThan(view.y + view.height);
});

test("plan settings overview on a phone @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { narrow: true });
  await gallery.locator(".stage").evaluate(stage => { stage.style.blockSize = "100dvh"; });
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await settleSheet(gallery);
  // The rooms come first, over a map that stays in view and undimmed.
  await expect(gallery.locator(".mobile-sheet")).toHaveAttribute("data-detent", "half");
  const footer = await gallery.locator(".action-bar").boundingBox();
  const first = await gallery.locator("#edit-rooms .ms-row, .edit-rooms li").first().boundingBox();
  expect(first.y + first.height).toBeLessThanOrEqual(footer.y);
  await expect(gallery.locator("[data-rules-summary]")).toHaveText("Smart Order · Shown on Home");
  for (const row of await gallery.locator(".edit-group > summary").all()) expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(44);
  const actions = gallery.locator(".action-bar");
  await expect(actions.getByRole("button")).toHaveText(["Done"]);
  expect((await actions.getByRole("button", { name: "Done" }).boundingBox()).width).toBeGreaterThan(340);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("plan-overview.png"), scale: "css", animations: "disabled" });
  await openPlanRules(gallery);
  await gallery.getByRole("textbox", { name: "Plan name" }).fill("New name");
  await expect(actions.getByRole("button")).toHaveText(["Save"]);
  expect((await actions.getByRole("button", { name: "Save" }).boundingBox()).width).toBeGreaterThan(340);
  await gallery.getByRole("button", { name: /^Back to / }).click();
  await gallery.getByRole("button", { name: "Keep editing" }).click();
  await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue("New name");
});

test("Done leaves unchanged plan settings while the robot is offline @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { narrow: true });
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({ ...state, coherence: "verifying", host: { ...state.host, robotConnected: false } });
  });
  const footer = gallery.locator(".action-bar");
  await expect(footer.getByRole("button")).toHaveText(["Done"]);
  await footer.getByRole("button", { name: "Done" }).click();
  await expect(gallery.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
  await expect(gallery.getByRole("dialog")).toHaveCount(0);
});

test("unsaved plan dialog keeps editing safe on a phone @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { narrow: true });
  await openPlanPicker(gallery);
  await gallery.getByRole("button", { name: /^Daily clean/ }).click();
  await openPlanRules(gallery);
  const field = gallery.getByRole("textbox", { name: "Plan name" });
  await field.fill("Evening clean");
  const cancel = gallery.getByRole("button", { name: /^Back to / });
  await cancel.click();
  const dialog = gallery.getByRole("dialog", { name: "Unsaved changes" });
  await expect(dialog).toHaveAccessibleDescription("Discarding leaves \"Daily clean\" unchanged.");
  await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await expect(dialog.locator(".ms-btn--primary")).toHaveText("Save");
  await dialog.screenshot({ path: info.outputPath("unsaved-plan.png"), scale: "css", animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(cancel).toBeFocused();
  await expect(field).toHaveValue("Evening clean");
});
