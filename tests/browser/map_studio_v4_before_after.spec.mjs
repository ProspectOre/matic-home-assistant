// Photos of a plan's rooms before and after its clean (before_after_photos.py).
import { expect, test } from "@playwright/test";

import { GALLERY_TAG, loadGallery, patchState, snapshot } from "./map_studio_v4_gallery_fixture.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const VACUUM = "vacuum.synthetic";
const ROUTE = "/api/matic_robot/photo/synthetic";

/** A photo of `area` for a clean, or for none when `moment` is left out. */
const taken = (id, area, capturedAt, moment, runId = "run-3") => ({
  id, capturedAt, fromMaticApp: false, starred: false, area, pose: null, url: `${ROUTE}/${id}`, previewUrl: `${ROUTE}/preview/${id}`,
  check: null, clean: moment ? { runId, moment, roomId: `room-${area}` } : null,
});

const activity = async (page, albums, options = {}) => {
  const gallery = await loadGallery(page, { scenario: "runs", ...options });
  await expect(gallery.locator(".photo-entry").first()).toBeVisible();
  await gallery.locator("matic-run-history-v4").evaluate((element, albums) => {
    element._gallery = { map: null, viewpoints: [], routes: [], albums };
  }, albums);
  return gallery;
};
const CLEAN = [
  { id: "after", photos: [taken("kitchen-2", "Kitchen", "2026-10-29T16:50:00Z", "after")] },
  { id: "before", photos: [taken("office-1", "Office", "2026-10-29T16:03:00Z", "before"), taken("kitchen-1", "Kitchen", "2026-10-29T16:02:00Z", "before")] },
];

test("a clean's page shows each room before and after it @mobile", async ({ page }) => {
  const other = { id: "manual", photos: [taken("during", "Hall", "2026-10-29T16:20:00Z"), taken("late", "Kitchen", "2026-10-29T16:21:00Z", "before", "run-9")] };
  const gallery = await activity(page, [other, ...CLEAN], { narrow: true });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  await expect(timeline.getByRole("button", { name: /^Before a clean/ })).toBeVisible();
  await expect(timeline.getByRole("button", { name: /^After a clean/ })).toBeVisible();
  await gallery.locator('[data-run="run-3"]').click();

  const detail = gallery.locator("matic-run-page-v4");
  const pairs = detail.getByRole("region", { name: "Before and after" });
  await expect(pairs.locator("li > bdi")).toHaveText(["Kitchen", "Office"]);
  await expect(pairs.locator("img")).toHaveCount(3);
  await expect(pairs.locator("li").nth(0).locator("time")).toHaveText([/^Before · /, /^After · /]);
  await expect(pairs.locator("li").nth(1)).toContainText("No photo from after");
  // Another clean's photo in the same minutes is not one of this clean's pairs.
  await expect(detail.getByRole("region", { name: "Photos from the same time" }).getByRole("button")).toHaveCount(2);

  const after = pairs.getByRole("button", { name: /^Kitchen · After/ });
  await after.click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer.getByText("1 of 2")).toBeVisible();
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figcaption span")).toHaveText(["Before", "After"]);
  await page.keyboard.press("Escape");
  await expect(after).toBeFocused();
});

test("a photo from before that was deleted leaves its place empty", async ({ page }) => {
  const gallery = await activity(page, [CLEAN[0]]);
  await gallery.locator('[data-run="run-3"]').click();
  const pairs = gallery.getByRole("region", { name: "Before and after" });
  await expect(pairs).toContainText("No photo from before");
  await expect(pairs.getByRole("button")).toHaveCount(1);
});

test("the plan editor turns the photos on and names them in its rules", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  await patchState(gallery, { workflow: "plan", planView: "edit" });
  const rules = gallery.locator("details[data-plan-rules]");
  await expect(rules.locator("[data-rules-summary]")).not.toContainText("Before and after photos");
  await rules.locator("summary").click();
  const toggle = rules.getByRole("switch", { name: "Before and after photos" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toHaveAccessibleDescription(/Photo trips must be on in Photo privacy/);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(rules.locator("[data-rules-summary]")).toContainText("Before and after photos");
  expect((await snapshot(page)).planDraft).toMatchObject({ beforeAfterPhotos: true, dirty: true });
  await toggle.click();
  expect((await snapshot(page)).planDraft.dirty).toBe(false);
  await expect(page.locator(GALLERY_TAG)).toBeVisible();
});

test.describe("a clean that waits for its photos", () => {
  const room = { room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] };
  const settings = { cleaning_mode: "vacuum", coverage_setting: "standard" };
  const start = async (page) => {
    await page.clock.install();
    const { panelTag } = await installPanelFixture(page, {
      moduleSource: "packaged",
      sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
      initialPlanCatalog: { rooms: [room], plans: [{
        id: "daily", name: "Daily", enabled: true, run_behavior: "ordered", rooms: [{ room_id: "room-a", ...settings }], room_order: ["room-a"],
        return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50, before_after_photos: true,
        next_run_preview: { preview_token: "e".repeat(64), mission_boundaries: [], blocker: null,
          entries: [{ kind: "room", room_id: "room-a", name: "Kitchen", ...settings, cadence_reasons: [] }] },
      }] },
      userData: { "matic_robot_home_shortcuts.synthetic-entry": { pins: [{ kind: "plan", id: "daily" }] } },
      initialRobotStates: { [VACUUM]: { state: "docked", last_reported: new Date(Date.now() - 1_000).toISOString(),
        attributes: { matic_entry_id: "synthetic-entry", battery_level: 92 } } },
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(panelTag);
    const run = panel.locator('.saved-row button[data-launcher="run:plan:daily"]');
    await expect(run).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
    await run.click();
    await expect.poll(() => services(page)).toEqual(["run_selected_plan"]);
    return panel;
  };
  const services = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service }) => service));
  const report = (panel, state, going_to) => panel.evaluate((element, { vacuum, state, going_to }) => {
    const states = structuredClone(element.hass.states);
    states[vacuum].attributes.going_to = going_to;
    Object.assign(states[vacuum], { state, last_reported: new Date().toISOString() });
    element.hass = { ...element.hass, states };
  }, { vacuum: VACUUM, state, going_to });
  const status = (panel) => panel.evaluate((element) => {
    const { command, notice, unconfirmedStart } = element.getWorkspaceSnapshot();
    return { command, notice: notice?.key ?? null, held: !!unconfirmedStart };
  });
  const bar = (panel) => panel.getByRole("region", { name: "Robot status and action" });
  const settled = { command: "idle", notice: null, held: false };

  test("shows the photos, keeps Stop, and takes the late answer as a start", async ({ page }) => {
    const panel = await start(page);
    await page.clock.runFor(1_000);
    await report(panel, "returning", "photo");
    await expect.poll(() => status(panel)).toEqual(settled);
    // The answer comes only with the clean, long after Matic Map stops waiting for one.
    await page.clock.runFor(60_000);
    for (const activity of ["idle", "returning"]) {
      await report(panel, activity, "photo");
      await expect(bar(panel).locator(".now-title")).toHaveText("Taking photos");
      await expect(bar(panel).getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
      await expect(bar(panel).getByRole("button", { name: "Send to dock" })).toHaveCount(0);
      expect(await status(panel)).toEqual(settled);
    }
    await page.evaluate(() => window.__panelFixture.releaseService());
    await report(panel, "cleaning", null);
    await page.clock.runFor(20_000);
    expect(await status(panel)).toEqual(settled);
  });

  for (const [reason, notice] of [
    ["coverage_native_session_active", "v4_notice_coverage_robot_busy"],
    ["photos_before_clean_ended", "v4_notice_photos_before_ended"],
  ]) test(`says why the clean was refused after the photos: ${reason}`, async ({ page }) => {
    const panel = await start(page);
    await page.clock.runFor(1_000);
    await report(panel, "returning", "photo");
    await page.clock.runFor(60_000);
    expect(await status(panel)).toEqual(settled);
    await page.evaluate((translation_key) => window.__panelFixture.rejectService(0, {
      translation_domain: "matic_robot", translation_key,
    }), reason);
    await expect.poll(() => status(panel)).toEqual({ ...settled, notice });
    if (reason === "photos_before_clean_ended") {
      const next = "Check the robot's location and current task before trying again.";
      await expect(panel.getByText(next, { exact: true })).toBeVisible();
      await expect(panel.getByRole("alert")).toContainText(next);
    }
  });
});
