// Matic Map for a Home Assistant user who is not an administrator: status,
// Stop, Pause and Resume, Clean everything, the saved plans and the room map,
// all through Home Assistant states and actions. Plans editing, areas,
// photos, saved maps and robot settings are not shown at all.
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const VACUUM = { entity_id: "vacuum.synthetic_robot" };
const calls = (gallery) => gallery.evaluate((element) => element.householdCalls.map(({ domain, service, data, target }) => ({ domain, service, data, target })));
const BUSY = "You can start a new clean when it's done.";

test("a docked robot offers Clean everything, each saved plan and the room map, and nothing an administrator edits", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await expect(gallery.locator(".now-title")).toHaveText("Docked");
  const map = gallery.getByRole("img", { name: "Room map with the robot's position" });
  await expect(map).toBeVisible();
  // Only the room map; the 3D photo map stays an administrator's.
  expect(await map.getAttribute("src")).toMatch(/^\/api\/camera_proxy\/camera\.synthetic_robot_map\?token=synthetic&/u);
  await expect(gallery.getByRole("heading", { name: "Shortcuts", level: 2 })).toBeVisible();
  for (const name of ["Plans", "Activity", "Photos", "Choose rooms", "Clean an area"]) {
    await expect(gallery.getByRole("button", { name, exact: true }), name).toHaveCount(0);
    await expect(gallery.getByRole("tab", { name, exact: true }), name).toHaveCount(0);
  }
  await expect(gallery.getByRole("button", { name: /Settings|Robot settings/u })).toHaveCount(0);
  await expect(gallery.getByRole("tablist")).toHaveCount(0);
  await expect(gallery.getByText("Ask a Home Assistant administrator to change plans, photos or robot settings.")).toBeVisible();

  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([{ domain: "vacuum", service: "start", data: {}, target: VACUUM }]);
  await gallery.getByRole("button", { name: "Run Kitchen after dinner", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "start", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "run_selected_plan", data: { plan: "Kitchen after dinner" }, target: VACUUM },
  ]);
});

test("a cleaning robot offers Pause and Stop, and holds new cleans with the reason", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await expect(gallery.locator(".now-title")).toHaveText("Cleaning");
  await expect(gallery.locator(".now-detail")).toHaveText("64% battery · 40% overall · about 25 min left");
  for (const name of ["Clean everything", "Run Weekday"]) {
    const button = gallery.getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(BUSY);
    await button.dispatchEvent("click");
  }
  expect(await calls(gallery)).toEqual([]);
  await gallery.getByRole("button", { name: "Pause", exact: true }).click();
  await gallery.getByRole("button", { name: "Stop cleaning", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});

test("a paused robot offers Resume", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-paused" });
  await gallery.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(() => calls(gallery)).toEqual([
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM },
  ]);
});

test("a refused Stop says so where it was pressed and lets the user press it again", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning" });
  await gallery.evaluate((element) => { element.householdFails = true; });
  const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
  await stop.click();
  await expect(gallery.getByRole("alert")).toHaveText("Check whether Matic stopped.");
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
});

test("without the room map camera the view says what to do and keeps the controls", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-map-off" });
  await expect(gallery.getByRole("img")).toHaveCount(0);
  await expect(gallery.getByRole("status")).toHaveText(/ask a Home Assistant administrator to check the robot's Map camera/u);
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
});

test("controls keep 44 px targets on a phone", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household-cleaning", narrow: true });
  for (const button of await gallery.getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(box?.height, await button.textContent()).toBeGreaterThanOrEqual(44);
  }
});

test("@safety the panel shows a user who is not an administrator the household view and reads no administrator data", async ({ page }) => {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const household = panel.locator(`${fixture.panelTag}-home`);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads)).toBeGreaterThan(0);
  await expect(household).toHaveCount(0);

  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: false } };
  });
  await expect(household.locator(".now-title")).toHaveText("Docked");
  await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
  const reads = await page.evaluate(() => window.__panelFixture.catalogReads);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__panelFixture.catalogReads)).toBe(reads);

  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: true } };
  });
  await expect(household).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads)).toBeGreaterThan(reads);
});
