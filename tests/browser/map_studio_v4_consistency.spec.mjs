// One rule each, on every screen: the status card in one place, one Clean bar
// style, a problem said once, one access message, a turned-off plan that turns
// on where it is shown, a draft offered where it resumes, a saved map that
// opens, and the body type on buttons and rows (docs/redesign/visual-system.md).
import { expect, test } from "@playwright/test";
import { GALLERY_TAG, loadGallery, settleWorkspace, snapshot } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// Text a sighted user sees: sr-only copies and live regions are one pixel or clipped.
const shown = (locator) => locator.evaluateAll((elements) => elements.filter((element) => {
  const { width, height } = element.getBoundingClientRect();
  return width > 1 && height > 1 && getComputedStyle(element).clipPath === "none";
}).length);

test("the status card sits at the top of the phone sheet on plan Run, plan Edit and Choose rooms too", async ({ page }) => {
  for (const scenario of ["plans", "plan-saved-intelligent", "plan-edit-ordered", "rooms-ready"]) {
    const gallery = await loadGallery(page, { scenario, narrow: true });
    await settleWorkspace(gallery);
    const card = gallery.locator(".sheet-grip > .now-bar");
    await expect(card, scenario).toBeVisible();
    await expect(card.locator(".now-title"), scenario).toHaveText("Docked");
    await expect(card.locator(".now-detail"), scenario).toHaveText("92% battery");
  }
});

test("the Clean bar keeps one button style with or without shortcuts", async ({ page }) => {
  const style = async (scenario) => {
    const gallery = await loadGallery(page, { scenario, narrow: true });
    await settleWorkspace(gallery);
    const rooms = gallery.locator(".clean-bar").getByRole("button", { name: "Choose rooms", exact: true });
    await expect(gallery.locator("[data-repeat-clean]")).toBeVisible();
    return rooms.evaluate((button) => {
      const own = getComputedStyle(button);
      const bar = getComputedStyle(button.parentElement);
      return { display: bar.display, columns: bar.gridTemplateColumns.split(" ").length, border: own.borderTopColor,
        radius: own.borderTopLeftRadius, font: own.fontSize, width: Math.round(button.getBoundingClientRect().width) };
    });
  };
  const pinned = await style("home-shortcuts");
  expect(pinned).toMatchObject({ display: "grid", columns: 2, border: "rgba(0, 0, 0, 0)" });
  expect(await style("home-unpinned")).toEqual(pinned);
});

test("a refused area delete says why once: in the toast, then in the panel", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "area-delete-refused", narrow: true });
  await settleWorkspace(gallery);
  const reason = "This is the only area in \"Entryway only\". Add a room or another area to that plan first.";
  const toast = gallery.locator("[data-notice-toast]");
  await expect(toast).toContainText(reason);
  expect(await shown(gallery.getByText(reason, { exact: true }))).toBe(1);
  await toast.getByRole("button", { name: "Hide notification", exact: true }).click();
  await expect(gallery.locator("[data-notice-slot]")).toContainText(reason);
  expect(await shown(gallery.getByText(reason, { exact: true }))).toBe(1);
});

test("an error during a saved-map comparison shows in the panel, as the map and its toast are hidden", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("region", { name: "Saved map details" }).evaluate((node) => { node.getRootNode().host.diagnostics = true; });
  await gallery.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(gallery.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  const reason = "Home Assistant couldn't load the map.";
  await gallery.evaluate((element, fallback) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), notice: { tone: "error", key: "v4_map_load_failed", fallback } });
  }, reason);
  await expect(gallery.locator("[data-notice-toast]")).toBeHidden();
  await expect(gallery.locator("[data-notice-slot]")).toContainText(reason);
  expect(await shown(gallery.getByText(reason, { exact: true }))).toBe(1);
});

test("Choose rooms gives one visible reason while the robot cleans or after a failed check", async ({ page }) => {
  const busy = "Can't change rooms until the robot finishes or stops.";
  const gallery = await loadGallery(page, { scenario: "rooms-busy", narrow: true });
  await settleWorkspace(gallery);
  expect(await shown(gallery.getByText(busy, { exact: true }))).toBe(1);
  await expect(gallery.getByText("Stop the current clean first.")).toHaveCount(0);
  await expect(gallery.locator(".action-bar").getByRole("button", { name: "Clean 4 rooms", exact: true })).toHaveAccessibleDescription(busy);

  const failed = await loadGallery(page, { scenario: "rooms-failed", narrow: true });
  await settleWorkspace(failed);
  const clean = failed.locator(".action-bar").getByRole("button", { name: "Clean 2 rooms", exact: true });
  await expect(clean).toHaveAccessibleDescription("Can't start until Home Assistant checks the room settings.");
  expect(await shown(failed.getByText("Can't start until Home Assistant checks the room settings."))).toBe(0);
  expect(await shown(failed.locator(".check-lines .line"))).toBe(1);
  await expect(failed.locator(".check-lines").getByRole("button", { name: "Try again", exact: true })).toBeVisible();

  // At peek the rows and their check line are hidden, so the action bar says why.
  const sheet = failed.getByRole("complementary", { name: "Cleaning panel" });
  await sheet.getByRole("button", { name: "Collapse panel", exact: true }).press("Enter");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  const reason = failed.locator(".action-bar").getByText("Can't start until Home Assistant checks the room settings.");
  expect(await shown(reason)).toBe(1);
  const [reasonBox, cleanBox] = [await reason.boundingBox(), await clean.boundingBox()];
  expect(reasonBox.y + reasonBox.height <= cleanBox.y || cleanBox.y + cleanBox.height <= reasonBox.y).toBe(true);
});

test("without administrator access every space shows Home's one message and none of its data", async ({ page }) => {
  for (const scenario of ["access", "activity-access", "photos-access"]) {
    const gallery = await loadGallery(page, { scenario, narrow: true });
    await settleWorkspace(gallery);
    await expect(gallery.locator(".now-bar .now-title"), scenario).toHaveText("Administrator access required");
    await expect(gallery.locator(".now-bar .now-detail"), scenario).toHaveCount(0);
    expect(await shown(gallery.getByText("Ask a Home Assistant administrator to open this map.", { exact: true })), scenario).toBe(1);
    await expect(gallery.locator("matic-map-canvas-v4 .map-message"), scenario).toHaveCount(0);
    await expect(gallery.locator(".robot-name"), scenario).toHaveCount(0);
    await expect(gallery.getByText(/Couldn.t load the photos/u), scenario).toHaveCount(0);
    await expect(gallery.getByText("Daily clean"), scenario).toHaveCount(0);
  }
});

test("a photo library that fails to load offers a real Try again button", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "photos", narrow: true });
  await settleWorkspace(gallery);
  await gallery.locator("matic-photo-gallery-v4").evaluate((element) => { element._load = "failed"; });
  const retry = gallery.locator("matic-photo-gallery-v4").getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toHaveClass(/ms-btn--secondary/u);
  expect(await retry.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
});

test("Map history opens on a saved map the archive lists", async ({ page }) => {
  for (const scenario of ["history", "history-floors"]) {
    const gallery = await loadGallery(page, { scenario, narrow: true });
    await settleWorkspace(gallery);
    await expect(gallery.locator(".now-bar .now-title"), scenario).toHaveText("Saved map");
    await expect(gallery.locator("matic-archive-workspace-v4 [role=alert]"), scenario).toHaveCount(0);
    await expect(gallery.getByText(/no longer available|could not be read/u), scenario).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Refresh", exact: true }), scenario).toHaveCount(0);
  }
});

test("buttons and rows use the body type; details keep the meta type", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plans" });
  await settleWorkspace(gallery);
  const type = (locator) => locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.fontSize, style.fontWeight];
  });
  expect(await type(gallery.getByRole("button", { name: "Create a plan", exact: true }))).toEqual(["15px", "400"]);
  expect(await type(gallery.locator(".ms-row").first())).toEqual(["15px", "400"]);
  expect(await type(gallery.locator(".now-detail"))).toEqual(["13px", "400"]);
});

test("a switch has Home Assistant's look: a thin track under a thumb that takes the accent when on", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-ordered" });
  await settleWorkspace(gallery);
  const look = (name) => gallery.getByRole("switch", { name, exact: true }).evaluate((element) => {
    const track = getComputedStyle(element, "::before");
    const thumb = getComputedStyle(element, "::after");
    return { track: track.backgroundColor, trackHeight: track.height, thumb: thumb.backgroundColor, thumbHeight: thumb.height };
  });
  const on = await look("Plan enabled");
  const off = await look("Skip occupied rooms");
  expect([on.trackHeight, on.thumbHeight]).toEqual(["14px", "20px"]);
  // The track is the accent at half strength; the thumb is the accent itself.
  expect(on.track).toMatch(/^(?:rgba|color)\(/u);
  expect(on.thumb).not.toBe(off.thumb);
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await look("Plan enabled");
  expect(forced.thumb).not.toBe(forced.track);
});

const disabledCatalog = {
  rooms: [{ room_id: "kitchen", name: "Kitchen" }], selected_plan: "daily",
  plans: [{ id: "daily", name: "Daily", enabled: false, run_behavior: "ordered",
    rooms: [{ room_id: "kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
    room_order: ["kitchen"], return_to_base: true, finish_current_room: false,
    finish_current_room_threshold: 50 }],
};

test("a turned-off plan turns on from Run with one save", async ({ page }) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialPlanCatalog: disabledCatalog });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await openPlanPicker(panel);
  await panel.getByRole("button", { name: /^Daily/u }).click();
  await panel.locator("[data-plan-preview]").click();
  const reason = panel.locator("#primary-reason");
  await expect(reason).toContainText("Can't run this plan until you turn it on.");
  await reason.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls
    .filter((call) => call.service === "save_plan").map((call) => call.data.enabled))).toEqual([true]);
  await expect(panel.locator("[data-notice-slot]")).toContainText("Plan turned on");
  await expect(panel.getByText("Can't run this plan until you turn it on.")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Edit Daily", exact: true })).toBeVisible();
});

const areaCatalog = (status, canRebind = false) => ({ rooms: [], selected_area: null,
  scene_url: "/api/matic_robot/slam_scene/synthetic", floor_token: "a".repeat(64),
  areas: [{ id: "rug", name: "Rug", circles: [{ x: 0, y: 0, radius: 0.2 }], cleaning_mode: "vacuum",
    coverage_setting: "standard", status, can_rebind: canRebind }] });

const mountArea = async (tab, status, canRebind = false) => {
  const { panelTag } = await installPanelFixture(tab, {
    moduleSource: "packaged",
    scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
    sceneRooms: [{ id: "kitchen", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialAreasCatalog: areaCatalog(status, canRebind),
  });
  await tab.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = tab.locator(panelTag);
  await spaceTab(panel, "Plans").click();
  await panel.getByRole("button", { name: "Custom areas", exact: true }).click();
  await panel.locator('[data-area-row="rug"]').click();
  await expect(panel.getByRole("textbox", { name: "Area name" })).toHaveValue("Rug");
  return panel;
};

test("an area whose review asks for a redraw offers its unsaved draft in Draw, not in the review; one to confirm offers it there", async ({ page, context }) => {
  const first = await mountArea(page, "current");
  await first.getByRole("textbox", { name: "Area name" }).fill("Kitchen rug");
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("matic:draft:")).length)).toBe(1);
  await page.close({ runBeforeUnload: false });

  const next = await context.newPage();
  const stale = await mountArea(next, "stale");
  await expect(stale.getByText("Home Assistant can't use this area as it was saved, so redraw it.")).toBeVisible();
  await expect(stale.getByRole("button", { name: "Restore draft", exact: true })).toHaveCount(0);
  await stale.getByRole("button", { name: "Redraw", exact: true }).click();
  await expect.poll(async () => (await stale.evaluate((element) => element.getWorkspaceSnapshot().workflow))).toBe("draw");
  await expect.poll(() => shown(stale.getByRole("button", { name: "Restore draft", exact: true }))).toBe(1);
  await next.close({ runBeforeUnload: false });

  // An area to check and confirm is confirmed in the review, so the draft is offered there.
  const review = await mountArea(await context.newPage(), "review");
  await expect.poll(() => shown(review.getByRole("button", { name: "Restore draft", exact: true }))).toBe(1);
});

test("an area the robot reports as geometry_changed but can rebind offers its draft in the review", async ({ page, context }) => {
  const first = await mountArea(page, "current", false);
  await first.getByRole("textbox", { name: "Area name" }).fill("Kitchen rug");
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("matic:draft:")).length)).toBe(1);
  await page.close({ runBeforeUnload: false });

  const review = await mountArea(await context.newPage(), "geometry_changed", true);
  await expect.poll(() => shown(review.getByRole("button", { name: "Restore draft", exact: true }))).toBe(1);
});

test("each interface stage step shows its own fixture, not a draft an earlier step stored", async ({ page }) => {
  const { cellHash, FRAME_PATH } = await import("../../scripts/walkthrough.mjs");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const step of [3, 5]) {
    await page.goto("about:blank");
    await page.goto(`${FRAME_PATH}#${cellHash("R05-C01")}&step=${step}`);
    await expect(page.locator("html")).toHaveAttribute("data-stage-ready", "true");
  }
  const gallery = page.locator(GALLERY_TAG);
  await settleWorkspace(gallery);
  expect((await snapshot(page)).workflow).toBe("areaReview");
  await expect(gallery.getByRole("button", { name: "Restore draft", exact: true })).toHaveCount(0);
});
