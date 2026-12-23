// Escape with nothing focused, as after a click on empty space.
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";

const workflow = (gallery) => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow);

const unfocus = async (page) => {
  await page.evaluate(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    active?.blur();
  });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
};

test("Escape goes back one step for each press when nothing has focus", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready" });
  await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
  await expect(gallery.getByRole("heading", { level: 2, name: "Kitchen", exact: true })).toBeFocused();
  await unfocus(page);
  await page.keyboard.press("Escape");
  await expect(gallery.getByRole("button", { name: "Settings for Kitchen", exact: true })).toBeFocused();
  expect(await workflow(gallery)).toBe("rooms");
  await unfocus(page);
  await page.keyboard.press("Escape");
  await expect.poll(() => workflow(gallery)).toBe("none");
});

test("Escape closes an open dialog, not the page behind it, when nothing has focus", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready" });
  await gallery.getByRole("button", { name: /^Cleaning settings/ }).click();
  const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
  await expect(dialog).toBeVisible();
  await unfocus(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await workflow(gallery)).toBe("rooms");
});

test("Escape pressed in another part of the page leaves Matic Map alone", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready" });
  await page.evaluate(() => document.body.appendChild(document.createElement("button")).focus());
  await page.keyboard.press("Escape");
  expect(await workflow(gallery)).toBe("rooms");
});
