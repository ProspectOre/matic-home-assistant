// Robot settings rows for the options the integration keeps itself: counting
// app-started cleans (cleaning_options_view.py) and photo privacy
// (photo_controls_view.py).
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY = { map: { map_session_key: "a".repeat(64), mission_id: 7 }, viewpoints: [], albums: [] };
const [KITCHEN, HALL, OFFICE] = ["1", "2", "3"].map((digit) => `room_${digit.repeat(16)}`);

const openSettings = async (page) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery: GALLERY });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, panelTag);
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await panel.getByRole("banner").getByRole("button", { name: /^Settings / }).click();
  await expect(panel.getByRole("heading", { level: 2, name: "Robot settings" })).toBeVisible();
  return panel;
};

test("counting app-started cleans is a switch that saves and says when it couldn't @mobile", async ({ page }) => {
  const panel = await openSettings(page);
  const count = panel.getByRole("switch", { name: "Count app-started cleans" });
  await expect(count).toHaveAttribute("aria-checked", "true");
  await expect(count).toHaveAccessibleDescription("Rooms cleaned from the Matic app or its schedules move shared routines forward.");
  await count.click();
  await expect(count).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => window.__cleaningOptions)).toEqual({ count_app_cleans: false });
  await page.evaluate(() => { window.__cleaningOptionsFail = true; });
  await count.click();
  await expect(count).toHaveAccessibleDescription("This change wasn't saved. Check the connection and try again.");
  await expect(count).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("photo privacy opens, saves and closes inside Robot settings @mobile", async ({ page }) => {
  const panel = await openSettings(page);
  const row = panel.getByRole("button", { name: /^Photo privacy/ });
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(panel.getByRole("checkbox", { name: "Office" })).toBeChecked();
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await panel.getByLabel("Minutes between trips").fill("30");
  await panel.getByRole("button", { name: "Save settings" }).click();
  await expect(panel.getByText("Photo settings saved.")).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(row).toBeFocused();
  expect(await page.evaluate(() => window.__photoControls)).toMatchObject({ allowed: true, blocked: [OFFICE, KITCHEN], seconds: 1800 });
  // Cancel keeps what was saved.
  await row.click();
  await panel.getByRole("checkbox", { name: "Hall" }).check();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await row.click();
  await expect(panel.getByRole("checkbox", { name: "Hall" })).not.toBeChecked();
});

const CLEAR = "Clear trip photos off the robot";

test("clearing trip photos off the robot says what is lost and saves @mobile", async ({ page }) => {
  const panel = await openSettings(page);
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  const clear = panel.getByRole("checkbox", { name: CLEAR });
  // Trips were on before this choice existed, so nothing is cleared until someone asks.
  await expect(clear).not.toBeChecked();
  await expect(clear).toHaveAccessibleDescription(/from the robot and the Matic app for good/);
  await panel.getByRole("button", { name: "Save settings" }).click();
  await expect(panel.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls.clear)).toBe(null);
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await clear.check();
  await panel.getByRole("button", { name: "Save settings" }).click();
  await expect(panel.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls.clear)).toBe(true);
});

test("turning photo trips on for the first time suggests clearing them", async ({ page }) => {
  const panel = await openSettings(page);
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => { window.__photoControls.allowed = false; });
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  const trips = panel.getByRole("checkbox", { name: "Allow photo trips" });
  const clear = panel.getByRole("checkbox", { name: CLEAR });
  await expect(clear).not.toBeChecked();
  await trips.check();
  await expect(clear).toBeChecked();
  await trips.uncheck();
  await expect(clear).not.toBeChecked();
  // A choice made here outlasts turning trips off and on again.
  await trips.check();
  await clear.uncheck();
  await trips.uncheck();
  await trips.check();
  await expect(clear).not.toBeChecked();
  await clear.check();
  await trips.uncheck();
  await expect(clear).toBeChecked();
  // An earlier answer is kept.
  await panel.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => { window.__photoControls.clear = false; });
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await trips.check();
  await expect(clear).not.toBeChecked();
});

test("a privacy change made elsewhere is shown before it can be saved over", async ({ page }) => {
  const panel = await openSettings(page);
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await page.evaluate((hall) => Object.assign(window.__photoControls, { revision: "newer", blocked: [hall] }), HALL);
  await panel.getByRole("button", { name: "Save settings" }).click();
  await expect(panel.getByText("The map or photo settings changed. Review privacy before continuing.")).toBeVisible();
  await expect(panel.getByRole("checkbox", { name: "Hall" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Kitchen" })).not.toBeChecked();
  expect(await page.evaluate(() => window.__photoControls.blocked)).toEqual([HALL]);
  // A failed save keeps the draft on screen.
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await page.evaluate(() => { window.__rejectPrivacy = true; });
  await panel.getByRole("button", { name: "Save settings" }).click();
  await expect(panel.getByText("Couldn't save these settings. Check the connection and try again.")).toBeVisible();
  await expect(panel.getByRole("checkbox", { name: "Kitchen" })).toBeChecked();
});

test("opening Photo privacy while the count saves holds only the count's switch", async ({ page }) => {
  const panel = await openSettings(page);
  const count = panel.getByRole("switch", { name: "Count app-started cleans" });
  await expect(count).toHaveAttribute("aria-checked", "true");
  await page.evaluate(() => { window.__cleaningOptionsGate = new Promise((resolve) => { window.__openGate = resolve; }); });
  await count.click();
  await expect(count).toHaveAttribute("aria-disabled", "true");
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await expect(panel.getByRole("checkbox", { name: "Office" })).toBeEnabled();
  await expect(count).toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() => window.__openGate());
  await expect(count).toHaveAttribute("aria-checked", "false");
  await expect(count).toHaveAttribute("aria-disabled", "false");
});

test("a failed read offers Try again", async ({ page }) => {
  const panel = await openSettings(page);
  await page.evaluate(() => { window.__holdNextPhotoControls = true; });
  await panel.getByRole("button", { name: /^Photo privacy/ }).click();
  await expect(panel.getByText("Loading…")).toBeVisible();
  await page.evaluate(() => window.__releasePhotoControls(true));
  await expect(panel.getByText("Couldn't load photo controls.")).toBeVisible();
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByRole("checkbox", { name: "Office" })).toBeChecked();
});

test("Robot settings is its own page: no tab is highlighted, and any tab leaves it @mobile", async ({ page }) => {
  const panel = await openSettings(page);
  const current = panel.locator('.space-tabs [aria-selected="true"], .ms-tabbar [aria-current="page"]');
  await expect(current).toHaveCount(0);
  const tab = (name) => panel.locator(".space-tabs, .ms-tabbar").getByText(name, { exact: true });
  await tab("Home").click();
  await expect(panel.getByRole("heading", { level: 2, name: "Robot settings" })).toHaveCount(0);
  await expect(current).toHaveText("Home");
});
