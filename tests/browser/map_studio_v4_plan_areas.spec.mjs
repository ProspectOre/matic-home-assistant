import { spaceTab } from "./map_studio_v4_space_nav.mjs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";


// Run's list is named by its heading: "Next run", "In this plan" or "After this run".
const runList = (gallery) => gallery.getByRole("list", { name: /^(Next run|In this plan|After this run)$/ });
// A part break is the screen-reader line only a break row carries.
const partBreaks = (gallery) => runList(gallery).getByText(/^Part \d+ starts here; the robot may stop at the dock first$/);

// Custom areas in plans (docs/actions.md "Custom areas in plans"): Edit adds,
// orders, sets and removes a plan's saved custom areas, Save sends the run
// order Edit shows, and Your areas names the plans that clean each area.

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

async function loadGallery(page, { scenario = "ready", narrow = false, groupsClosed = false } = {}) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    window.__galleryModule = await import("/map_studio_v4-review/review.js");
  });
  await page.evaluate(async ({ tag, selectedScenario, selectedNarrow }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    gallery.narrow = selectedNarrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario, selectedNarrow: narrow });
  const gallery = page.locator(GALLERY_TAG);
  await settleWorkspace(gallery);
  if (scenario.startsWith("plan-edit-") && !groupsClosed) {
    await gallery.locator("details.edit-group[data-plan-edit-group]").evaluateAll((groups) => {
      for (const group of groups) group.open = true;
    });
  }
  return gallery;
}

async function settleWorkspace(gallery) {
  const { workflow } = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
  // The heading and the body's loading line render together, so once the
  // heading is there a body still loading says so.
  if (workflow !== "none") await expect(gallery.getByRole("heading", { level: 2 })).toBeAttached();
  await expect(gallery.getByRole("status").filter({ hasText: /^Loading…$/u })).toHaveCount(0);
  await gallery.evaluate(async (element) => {
    await element.updateComplete;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);

/** The draft's run order as Edit shows it: room IDs and "area:" IDs. */
const runOrder = async (page) => {
  const { planDraft } = await snapshot(page);
  const order = [];
  for (let at = 0; at <= planDraft.rooms.length; at += 1) {
    for (const area of planDraft.areas) if (Math.min(area.slot, planDraft.rooms.length) === at) order.push(`area:${area.areaId}`);
    if (at < planDraft.rooms.length) order.push(planDraft.rooms[at].roomId);
  }
  return order;
};

/** The primary action the shell shows for the gallery's state. */
const primary = (page) => page.evaluate((tag) => {
  const action = window.__galleryModule.selectPrimaryAction(document.querySelector(tag).getWorkspaceSnapshot());
  return { label: action.label, enabled: action.enabled, reasonKey: action.reasonKey, reason: action.reason };
}, GALLERY_TAG);

// The deepest focused element's accessible name.
const focusedName = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active?.getAttribute("aria-label") ?? active?.localName;
});

const axeFindings = (results) => results.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.flat().join(" >> ")).join(" | ")}`);

test.describe("plan Edit with custom areas", () => {
  test("Edit keeps its two settings groups closed and summarizes the saved values", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", groupsClosed: true });
    const groups = gallery.locator(".edit > details.edit-group");
    await expect(groups).toHaveCount(2);
    await expect(gallery.locator("details[data-plan-edit-group][open]")).toHaveCount(0);
    await expect(gallery.locator('[data-plan-edit-group="rooms"] > summary')).toContainText("Rooms");
    await expect(gallery.locator('[data-plan-edit-group="cleaning-order"] > summary')).toContainText("Saved order");
    await expect(gallery.locator('[data-plan-edit-group="rooms"] > summary')).toContainText("Smart Stop");
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    await expect(gallery.locator('[data-plan-edit-group="rooms"]')).toHaveAttribute("open", "");
  });

  test("Review reports approximate robot coverage, size, and the rooms touched", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const gallery = await loadGallery(page, { scenario: "area-review-saved", narrow: true });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        workflow: "areaReview",
        draw: { ...state.draw, circles: [{ x: 0.4, y: 0.5, radius: 0.4 }, { x: 0.8, y: 0.5, radius: 0.4 }] },
        resources: { ...state.resources, areas: { ...state.resources.areas, status: "ready", value: {
          ...state.resources.areas.value,
          rooms: [
            { roomId: "room-one", name: "Kitchen", boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] },
            { roomId: "room-two", name: "Bedroom", boundary: [[2, 0], [3, 0], [3, 1], [2, 1]] },
          ],
        } } },
      });
    });
    const summary = gallery.getByRole("region", { name: "Area summary" });
    await expect(summary).toContainText("Coverage the robot can clean");
    await expect(summary).toContainText("Approximate size");
    await expect(summary).toContainText("0.8 m²");
    await expect(summary).toContainText("Rooms covered");
    await expect(summary).toContainText("Kitchen");
    await expect(summary).not.toContainText("Bedroom");
    expect(axeFindings((await new AxeBuilder({ page }).include(GALLERY_TAG).analyze()).violations)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("Review counts coincident robot-cleanable circles once", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const circle = { x: 0.4, y: 0.5, radius: 0.4 };
      element.replaceWorkspaceState({
        ...state,
        workflow: "areaReview",
        draw: { ...state.draw, circles: [circle, { ...circle }] },
      });
    });
    await expect(gallery.getByRole("region", { name: "Area summary" })).toContainText("0.5 m²");
  });

  test("a new plan room starts with the robot's cleaning defaults", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const room = await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const room = state.resources.plans.value.rooms.find((candidate) =>
        !state.planDraft.rooms.some((selected) => selected.roomId === candidate.roomId));
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: {
        ...state.resources.plans,
        value: { ...state.resources.plans.value, cleaningDefaults: { cleaningMode: "mop", coverageSetting: "heavy_duty" } },
      } } });
      return room ? { id: room.roomId, name: room.name } : null;
    });
    expect(room).toBeTruthy();
    await gallery.getByRole("checkbox", { name: `Include ${room.name}`, exact: true }).click();
    const added = (await snapshot(page)).planDraft.rooms.find((candidate) => candidate.roomId === room.id);
    expect(added).toMatchObject({ cleaningMode: "mop", coverageSetting: "heavy_duty", smartStop: false });
  });

  test("Smart Stop shows the threshold without repeating the plan scope @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", narrow: true });
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
    await kitchen.click();
    const toggle = gallery.getByRole("switch", { name: "Smart Stop for Kitchen" });
    await expect(toggle).toHaveAccessibleDescription(/Finish this room if/);
    await expect(gallery.locator(".room-stop #stop-scope")).toHaveCount(0);
    await toggle.locator("xpath=ancestor::div[contains(@class,'room-stop')]").screenshot({
      path: test.info().outputPath("stop-plan.png"), scale: "css", animations: "disabled",
    });
    await gallery.getByRole("slider", { name: "Finish threshold for Kitchen" }).press("Home");
    await kitchen.click();
    await expect(kitchen).toContainText("Smart Stop · Always finish this room");
  });

  test("Smart Stop is usable at 400% effective viewport in RTL, keeps thresholds, and gives areas no slider", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", narrow: true });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const rows = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await expect(rows.getByRole("button", { name: /^Settings for Kitchen/ })).toContainText("Smart Stop at 80% or more");
    await expect(rows.getByRole("button", { name: /^Settings for Entryway/ })).toContainText("Smart Stop");

    await rows.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    const roomSwitch = gallery.getByRole("switch", { name: "Smart Stop for Kitchen", exact: true });
    const slider = gallery.getByRole("slider", { name: "Finish threshold for Kitchen", exact: true });
    await expect(roomSwitch).toHaveAttribute("aria-checked", "true");
    await expect(roomSwitch).toHaveAccessibleDescription(/at least 80% done.*Otherwise, return to the dock/);
    await expect(slider).toHaveValue("80");
    await slider.focus();
    await slider.press("ArrowRight");
    const changedThreshold = Number(await gallery.getByRole("slider").inputValue());
    expect(changedThreshold).not.toBe(80);
    await expect(gallery.getByRole("slider")).toHaveAttribute("aria-valuetext", `${changedThreshold}%`);
    const sliderBox = await gallery.getByRole("slider").boundingBox();
    expect(sliderBox.height).toBeGreaterThanOrEqual(44);
    await roomSwitch.click();
    await expect(roomSwitch).toHaveAccessibleDescription("When stopped, Matic returns to the dock.");
    await expect(gallery.getByRole("slider")).toHaveCount(0);
    let draft = await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft);
    expect(draft.rooms.find((room) => room.roomId === "room-a")).toMatchObject({ smartStop: false, smartStopThreshold: changedThreshold });
    await roomSwitch.click();
    await expect(gallery.getByRole("slider")).toHaveValue(String(changedThreshold));

    await rows.getByRole("button", { name: "Settings for Entryway", exact: true }).click();
    const areaSwitch = gallery.getByRole("switch", { name: "Smart Stop for Entryway", exact: true });
    await expect(areaSwitch).toHaveAttribute("aria-checked", "true");
    await expect(gallery.getByText("Finish this area before docking.", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("slider")).toHaveCount(0);
    await areaSwitch.click();
    draft = await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft);
    expect(draft.areas.find((area) => area.areaId === "entryway")).toMatchObject({ smartStop: false });
    expect(axeFindings((await new AxeBuilder({ page }).include(GALLERY_TAG).analyze()).violations)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("Smart Stop settings fit a 200% effective viewport", async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", narrow: true });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const rows = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await rows.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    const roomSwitch = gallery.getByRole("switch", { name: "Smart Stop for Kitchen", exact: true });
    const slider = gallery.getByRole("slider", { name: "Finish threshold for Kitchen", exact: true });
    await expect(roomSwitch).toHaveAttribute("aria-checked", "true");
    await expect(slider).toBeVisible();
    const sliderBox = await slider.boundingBox();
    expect(sliderBox.height).toBeGreaterThanOrEqual(44);
    await rows.getByRole("button", { name: "Settings for Entryway", exact: true }).click();
    await expect(gallery.getByRole("switch", { name: "Smart Stop for Entryway", exact: true })).toBeVisible();
    await expect(gallery.getByRole("slider")).toHaveCount(0);
    expect(axeFindings((await new AxeBuilder({ page }).include(GALLERY_TAG).analyze()).violations)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("next run marks only enabled room and area entries at 400% effective viewport", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const gallery = await loadGallery(page, { scenario: "plan-run-smart-stop", narrow: true });
    await expect(gallery.locator("[data-smart-stop-summary]")).toHaveCount(0);
    await expect(runList(gallery).getByText("Smart Stop at 80% or more", { exact: true })).toBeVisible();
    await expect(runList(gallery).getByText("Smart Stop · Finish this area", { exact: true })).toBeVisible();
    await expect(runList(gallery).locator("[data-smart-stop]")).toHaveCount(2);
    expect(axeFindings((await new AxeBuilder({ page }).include(GALLERY_TAG).analyze()).violations)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("lists the plan's areas in their places, numbered with the rooms in Saved order", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await expect(gallery.getByText("3 rooms · 2 custom areas", { exact: true })).toBeVisible();
    await expect(list.getByRole("button", { name: /^Settings for / })).toHaveText([
      /^\s*1\s*Kitchen/u, /^\s*2\s*Entryway\s*Vacuum · Optimal\s*Custom area · Every run/u, /^\s*3\s*Living room/u,
      /^\s*4\s*Office/u, /^\s*5\s*Under the dining table\s*Mop\s*Custom area · Every run/u,
    ]);
    // The rooms left out follow, as before; the areas are all in the plan.
    await expect(list.getByRole("checkbox", { name: "Include Bedroom", exact: true })).not.toBeChecked();
    // Position numbers keep one width as they change: the order chips use tabular figures.
    const chip = list.getByRole("button", { name: /^Settings for Kitchen/u }).locator(".ms-chip.ms-num");
    await expect(chip).toHaveText("1");
    await expect(chip).toHaveCSS("font-variant-numeric", "tabular-nums");
    await expect(gallery.getByRole("heading", { name: "Custom areas", level: 3, exact: true })).toBeVisible();
    await expect(gallery.getByText("No other custom areas are ready to add. Draw or redraw one in Your areas.", { exact: true })).toBeVisible();
    // The note that areas couldn't be edited here is gone.
    await expect(gallery.getByText(/Saving keeps each custom area/u)).toHaveCount(0);
    const first = list.getByRole("button", { name: "Move Entryway earlier", exact: true });
    await expect(first).not.toHaveAttribute("aria-disabled");
    await expect(list.getByRole("button", { name: "Move Under the dining table later", exact: true })).toHaveAccessibleDescription("Under the dining table is already last");
  });

  test("moves an area among the rooms, keeps focus on the arrow and says where it went", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    expect(await runOrder(page)).toEqual(["room-a", "area:entryway", "room-b", "room-c", "area:dining"]);
    const earlier = list.getByRole("button", { name: "Move Under the dining table earlier", exact: true });
    await earlier.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => runOrder(page)).toEqual(["room-a", "area:entryway", "room-b", "area:dining", "room-c"]);
    await expect(list.getByRole("button", { name: "Move Under the dining table earlier", exact: true })).toBeFocused();
    await expect(gallery.getByRole("status").filter({ hasText: "Under the dining table moved to position 4" })).toHaveCount(1);
    // A room passes an area the same way; rooms keep their own settings.
    await list.getByRole("button", { name: "Move Kitchen later", exact: true }).click();
    await expect.poll(() => runOrder(page)).toEqual(["area:entryway", "room-a", "room-b", "area:dining", "room-c"]);
    await expect(gallery.getByRole("status").filter({ hasText: "Kitchen moved to position 2" })).toHaveCount(1);
    await expect(list.locator(".ms-chip.ms-num")).toHaveText(["1", "2", "3", "4", "5"]);
    await expect(list.getByRole("button", { name: "Move Entryway earlier", exact: true })).toHaveAccessibleDescription("Entryway is already first");
    expect((await snapshot(page)).planDraft.dirty).toBe(true);
  });

  test("Smart Order includes every room and area without promising a fixed order", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas-rotation" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await expect(gallery.getByText("Each run starts with the rooms and areas that have waited longest.", { exact: true })).toBeVisible();
    await expect(list.locator(".ms-chip.ms-num")).toHaveCount(0);
    await expect(list.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(list.getByRole("button", { name: /^Settings for / })).toHaveText([
      /^\s*Kitchen/u, /^\s*Entryway/u, /^\s*Living room/u, /^\s*Office/u, /^\s*Under the dining table/u,
    ]);
    await gallery.getByRole("radio", { name: "Saved order", exact: true }).click();
    await expect(gallery.getByRole("radiogroup", { name: "Cleaning order" })).toHaveAccessibleDescription(
      "Drag to reorder or tap a row to choose a position.");
    await expect(gallery.getByText(/Rooms and custom areas rotate together/u)).toHaveCount(0);
    await expect(list.locator(".ms-chip.ms-num")).toHaveCount(5);
    const entry = gallery.getByRole("combobox", { name: "Position for Entryway" });
    await entry.selectOption("5");
    await expect(entry).toHaveValue("5");
    await expect(list.getByRole("button", { name: /^Settings for / }).last()).toHaveAccessibleName("Settings for Entryway");
  });

  test("sets an area's cleaning mode and vacuum coverage, with no coverage for Mop and no schedule", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    const settings = list.getByRole("button", { name: "Settings for Entryway", exact: true });
    await settings.click();
    await expect(settings).toHaveAttribute("aria-expanded", "true");
    const mode = list.getByRole("combobox", { name: "Cleaning mode for Entryway", exact: true });
    const coverage = list.getByRole("combobox", { name: "Vacuum coverage for Entryway", exact: true });
    await coverage.selectOption("heavy_duty");
    await expect(settings).toContainText("Vacuum · Heavy duty");
    await mode.selectOption("mop");
    await expect(coverage).toHaveCount(0);
    await expect(settings).toContainText("Mop");
    await expect(list.getByRole("switch", { name: "Double-pass mopping" })).toHaveCount(0);
    // An area runs every time: it has no room schedule.
    await expect(list.getByRole("group", { name: /^Cleaning routine for / })).toHaveCount(0);
    const { planDraft } = await snapshot(page);
    expect(planDraft.areas.find((area) => area.areaId === "entryway")).toMatchObject({ cleaningMode: "mop", coverageSetting: "heavy_duty" });
    // One row is open at a time: opening a room closes the area.
    await list.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
  });

  test("adds a saved area last in the run, focuses it, and an unticked area gets its settings back", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-ordered" });
    // A plan of rooms keeps its Rooms list as it was; Custom areas follows it.
    const rooms = gallery.getByRole("list", { name: "Rooms", exact: true });
    await expect(rooms.getByRole("listitem")).toHaveCount(4);
    await expect(gallery.locator('[data-plan-edit-group="rooms"] > summary')).toContainText("3 rooms");
    const choices = gallery.getByRole("list", { name: "Custom areas", exact: true });
    await expect(gallery.getByText("Choose a custom area to clean it every time this plan runs.", { exact: true })).toBeVisible();
    await expect(choices.getByRole("listitem")).toHaveText([/^\s*Entryway\s*Vacuum · Optimal\s*$/u]);
    // The row moves to the run list, so the checkbox is clicked rather than checked in place.
    await choices.getByRole("checkbox", { name: "Include Entryway", exact: true }).click();
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    const include = list.getByRole("checkbox", { name: "Include Entryway", exact: true });
    await expect(include).toBeChecked();
    await expect(include).toBeFocused();
    expect(await runOrder(page)).toEqual(["room-a", "room-b", "room-c", "area:entryway"]);
    await expect(gallery.getByText("3 rooms · 1 custom area", { exact: true })).toBeVisible();
    await expect(list.locator(".ms-chip.ms-num")).toHaveText(["1", "2", "3", "4"]);
    await list.getByRole("button", { name: "Settings for Entryway", exact: true }).click();
    await list.getByRole("combobox", { name: "Cleaning mode for Entryway", exact: true }).selectOption("vacuum_and_mop");
    // Unticked, it goes back to Custom areas and takes focus there.
    await include.click();
    const again = choices.getByRole("checkbox", { name: "Include Entryway", exact: true });
    await expect(again).toBeFocused();
    await expect(again).not.toBeChecked();
    expect((await snapshot(page)).planDraft.areas).toEqual([]);
    await expect(gallery.getByRole("list", { name: "Rooms", exact: true })).toBeVisible();
    await again.click();
    expect((await snapshot(page)).planDraft.areas).toEqual([expect.objectContaining({ areaId: "entryway", cleaningMode: "vacuum_and_mop", slot: 3 })]);
    await expect.poll(() => focusedName(page)).toBe("Include Entryway");
  });

  test("a room taken out closes up around the areas, which keep their places", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await list.getByRole("checkbox", { name: "Include Kitchen", exact: true }).uncheck();
    expect(await runOrder(page)).toEqual(["area:entryway", "room-b", "room-c", "area:dining"]);
    await list.getByRole("checkbox", { name: "Include Kitchen", exact: true }).check();
    expect(await runOrder(page)).toEqual(["area:entryway", "room-b", "room-c", "area:dining", "room-a"]);
  });

  test("a plan of areas alone saves; taking out its last area leaves nothing to save", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-areas-only" });
    await gallery.getByRole("button", { name: /^Edit / }).click();
    await settleWorkspace(gallery);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await expect(gallery.getByText("2 custom areas", { exact: true })).toBeVisible();
    await list.getByRole("checkbox", { name: "Include Entryway", exact: true }).click();
    expect(await primary(page)).toMatchObject({ label: "Save", enabled: true });
    await list.getByRole("checkbox", { name: "Include Under the dining table", exact: true }).click();
    expect(await primary(page)).toMatchObject({ label: "Save", enabled: false, reasonKey: "v4_reason_plan_targets",
      reason: "Choose at least one room or custom area." });
  });

  test("an area deleted or drawn on another map needs attention, and one drawn elsewhere holds Save", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-area-stale" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    const porch = list.getByRole("button", { name: "Settings for Porch mat", exact: true });
    const rug = list.getByRole("button", { name: "Settings for Old rug", exact: true });
    await expect(porch).toContainText("Needs attention");
    await expect(porch).toHaveAccessibleDescription("Redraw it before cleaning");
    await expect(rug).toContainText("Needs attention");
    await expect(rug).toHaveAccessibleDescription("Not found · Remove it from this plan");
    await expect(list.getByRole("button", { name: "Settings for Entryway", exact: true })).not.toContainText("Needs attention");
    // Neither is dropped behind the user's back.
    expect((await snapshot(page)).planDraft.areas.map((area) => area.areaId)).toEqual(["entryway", "dining", "porch", "old-rug"]);
    expect(await primary(page)).toMatchObject({ enabled: false, reasonKey: "v4_reason_save_plan_areas",
      reason: "Can't save until you remove the custom areas that need attention." });
    await expect(gallery.locator(".action-reason")).toHaveText("Can't save until you remove the custom areas that need attention.");
    await list.getByRole("checkbox", { name: "Include Porch mat", exact: true }).click();
    // One the areas list doesn't hold is left to Home Assistant, as that list may be older.
    expect(await primary(page)).toMatchObject({ label: "Save", enabled: true });
    await list.getByRole("checkbox", { name: "Include Old rug", exact: true }).click();
    expect((await snapshot(page)).planDraft.areas.map((area) => area.areaId)).toEqual(["entryway", "dining"]);
    // Neither can be added again here: only areas ready on this map are offered.
    await expect(gallery.getByRole("list", { name: "Custom areas", exact: true })).toHaveCount(0);
  });

  test("collapsed Rooms summary signals custom areas that need attention", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-area-stale", groupsClosed: true });
    const rooms = gallery.locator('[data-plan-edit-group="rooms"]');
    await expect(rooms).not.toHaveAttribute("open", "");
    await expect(rooms.locator(" > summary")).toContainText("Needs attention");
    await expect(gallery.locator(".action-reason")).toHaveText("Can't save until you remove the custom areas that need attention.");
  });

  test("plan rows omit Run when a global action supersedes it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    const run = gallery.locator("[data-plan-run]");
    await expect(run.first()).toBeVisible();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, activity: "stopping" });
    });
    await expect(run).toHaveCount(0);
  });

  test("while a save is pending every area control is held and says why", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-ordered" });
    await gallery.evaluate(async (element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, command: "pending", pendingAction: "save-plan",
        planDraft: { ...state.planDraft, areas: [{ areaId: "entryway", name: "Entryway", cleaningMode: "vacuum", coverageSetting: "standard", slot: 1 }] } });
    });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    const include = list.getByRole("checkbox", { name: "Include Entryway", exact: true });
    await expect(include).toHaveAttribute("aria-disabled", "true");
    await expect(include).toHaveAccessibleDescription("Waiting for Home Assistant to save the plan.");
    await include.dispatchEvent("click");
    await expect(include).toBeChecked();
    const earlier = list.getByRole("button", { name: "Move Entryway earlier", exact: true });
    await expect(earlier).toHaveAttribute("aria-disabled", "true");
    await earlier.dispatchEvent("click");
    expect(await runOrder(page)).toEqual(["room-a", "area:entryway", "room-b", "room-c"]);
  });

  test("a plan holds up to 100 custom areas", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-ordered" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const areas = Array.from({ length: 100 }, (_, index) => ({ areaId: `spot-${index}`, name: `Spot ${index}`, cleaningMode: "vacuum", coverageSetting: "standard", slot: 3 }));
      element.replaceWorkspaceState({ ...state, planDraft: { ...state.planDraft, areas } });
    });
    const limit = "Can't add more custom areas until you remove one; a plan holds up to 100.";
    await expect(gallery.getByText(limit, { exact: true })).toBeVisible();
    const entryway = gallery.getByRole("list", { name: "Custom areas", exact: true }).getByRole("checkbox", { name: "Include Entryway", exact: true });
    await expect(entryway).toHaveAttribute("aria-disabled", "true");
    await expect(entryway).toHaveAccessibleDescription(limit);
    await entryway.dispatchEvent("click");
    expect((await snapshot(page)).planDraft.areas).toHaveLength(100);
  });

  test("Cancel discards area changes and Run lists the saved areas again", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    const list = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true });
    await list.getByRole("checkbox", { name: "Include Entryway", exact: true }).click();
    await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = gallery.getByRole("dialog");
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).planView).toBe("run");
    expect(await runOrder(page)).toEqual(["room-a", "area:entryway", "room-b", "room-c", "area:dining"]);
    await expect(runList(gallery).getByRole("listitem")).toHaveCount(5);
  });

  for (const [scenario, open] of [["plan-edit-areas", "Entryway"], ["plan-edit-area-stale", "Porch mat"], ["plan-edit-ordered", null]]) {
    for (const [width, height] of [[390, 844], [1024, 768]]) {
      const narrow = width < 1024;
      test(`${scenario} Edit rows at ${width} have no serious axe finding${narrow ? " @mobile" : ""}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const gallery = await loadGallery(page, { scenario, narrow });
        if (open) {
          const settings = gallery.getByRole("button", { name: `Settings for ${open}`, exact: true });
          await settings.click();
          await expect(settings).toHaveAttribute("aria-expanded", "true");
        }
        const { violations, incomplete } = await new AxeBuilder({ page }).analyze();
        expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
        expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
      });
    }
  }
});

test.describe("Run and home with custom areas", () => {
  test("Run lists rooms and areas in their places, a part each", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-areas" });
    await expect(gallery.getByText("3 rooms · 2 custom areas", { exact: true })).toBeVisible();
    await expect(runList(gallery).locator("bdi")).toHaveText(["Kitchen", "Entryway", "Living room", "Office", "Under the dining table"]);
    await expect(runList(gallery).getByRole("listitem").filter({ hasText: "Kitchen" }).locator(".ms-chip.ms-num")).toHaveCSS("font-variant-numeric", "tabular-nums");
    await expect(partBreaks(gallery)).toHaveCount(3);
    await expect(gallery.getByText("4 parts · Matic may dock between parts", { exact: true })).toBeVisible();
  });

  test("Run explains rooms held by the daily limit", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-areas" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      const plansValue = {
        ...plans,
        plans: plans.plans.map((plan) => plan.id === state.selection.planId
          ? { ...plan, nextRunPreview: { ...plan.nextRunPreview, dailyLimitHeldRooms: [
            { roomId: "room-a", name: "Kitchen", limit: 2, completedToday: 2, reached: true },
          ] } }
          : plan),
      };
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: plansValue } } });
    });
    await expect(gallery.locator("[data-daily-limit-held]")).toHaveText("Kitchen Daily limit reached · 2 of 2");
  });

  test("Intelligent Run shows the mixed server order even when areas cross rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas-rotation" });
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), planView: "run" }));
    await settleWorkspace(gallery);
    await expect(runList(gallery).locator("bdi")).toHaveText(["Under the dining table", "Office", "Entryway", "Living room", "Kitchen"]);
    await expect(gallery.getByText("Smart Order", { exact: true })).toBeVisible();
    await expect(partBreaks(gallery)).toHaveCount(3);
  });

  test("a plan of areas alone lists them and no rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-areas-only" });
    await expect(gallery.getByText("2 custom areas", { exact: true })).toBeVisible();
    await expect(gallery.getByText("0 rooms", { exact: true })).toHaveCount(0);
    await expect(gallery.getByText("2 parts · Matic may dock between parts", { exact: true })).toBeVisible();
    await expect(runList(gallery).locator("bdi")).toHaveText(["Entryway", "Under the dining table"]);
  });

  test("a home shortcut for a plan with areas counts them", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcut-areas" });
    await expect(gallery.getByText("3 rooms · 2 areas · Smart Order", { exact: true })).toBeVisible();
    await expect(gallery.getByText("2 areas", { exact: true })).toBeVisible();
  });
});

test.describe("Your areas with plans", () => {
  test("each area names the plans that clean it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-in-plans" });
    const row = (id) => gallery.locator(`[data-area-row="${id}"]`);
    await expect(row("entryway")).toContainText("In 2 plans: \"Daily clean\" and \"Spots\"");
    await expect(row("dining")).toContainText("In 2 plans: \"Daily clean\" and \"Spots\"");
    await expect(row("hallway").locator("[data-in-plans]")).toHaveCount(0);
    await expect(row("porch").locator("[data-in-plans]")).toHaveCount(0);
    await row("entryway").click();
    await settleWorkspace(gallery);
    await expect(gallery.getByText("In 2 plans: \"Daily clean\" and \"Spots\"", { exact: true })).toBeVisible();
    // Delete says which plans stop cleaning it.
    await gallery.locator("[data-dialog-launcher=confirmDeleteArea]").click();
    const dialog = gallery.getByRole("dialog", { name: "Delete area?" });
    await expect(dialog).toContainText("Automations that clean \"Entryway\" will stop working, and \"Daily clean\" and \"Spots\" won't clean it anymore. The robot won't move.");
  });

  test("one plan reads in the singular, and a plan the area is all of isn't promised to change", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-delete-refused" });
    await expect(gallery.getByText("In 1 plan: \"Entryway only\"", { exact: true })).toBeVisible();
    // The refused delete's notice names the plan to change first.
    await expect(gallery.getByText("Can't delete this area because it's all that \"Entryway only\" cleans. Edit or delete that plan first.").first()).toBeVisible();
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), notice: null, dialog: "confirmDeleteArea" }));
    const dialog = gallery.getByRole("dialog", { name: "Delete area?" });
    await expect(dialog).toContainText("Automations that clean \"Entryway\" will stop working, and the robot won't move.");
  });

  for (const scenario of ["areas-in-plans", "area-delete-refused"]) {
    test(`${scenario} has no serious axe finding`, async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 768 });
      await loadGallery(page, { scenario });
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
    });
  }
});

test.describe("plan refresh and saves", () => {
  // `window.planEffects(scenario)`: an EffectController over a gallery
  // scenario with a synced robot and a current map; `run.calls` lists
  // [service, data] per Home Assistant call (as map_studio_v4.spec.mjs).
  async function loadPlanEffects(page) {
    const bundle = await build({
      stdin: {
        contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore, draftForPlan } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true, format: "esm", write: false,
    });
    await page.route("**/plan-areas-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const m = await import("/plan-areas-test.js");
      const ticks = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
      window.planEffects = async (scenario) => {
        const initial = m.createGalleryState(scenario);
        const store = new m.WorkspaceStore(initial);
        const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
        const run = { m, initial, store, calls: [], plans: null };
        run.effects = new m.EffectController(store, {
          catalog: async () => [initial.resources.entry], scene: aborted, pose: aborted,
          history: async () => initial.resources.history.value,
          areas: async () => initial.resources.areas.value,
          plans: async () => run.plans ? run.plans() : structuredClone(initial.resources.plans.value),
          service: async (_domain, service, data) => { run.calls.push([service, data]); },
          dispose() {},
        });
        run.effects.sync({ host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "one", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic" });
        await run.effects.refreshCatalog(true);
        await ticks();
        store.replace({ ...store.value, map: initial.map, coherence: "current", workflow: initial.workflow, planView: initial.planView,
          selection: initial.selection, planDraft: initial.planDraft,
          resources: { ...store.value.resources, plans: initial.resources.plans, areas: initial.resources.areas } });
        return run;
      };
    });
  }

  async function loadDailyRecovery(page, workflow, overnight = false) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    await loadPlanEffects(page);
    await page.evaluate(async ({ workflow, tag, overnight }) => {
      await import("/map_studio_v4-review/review.js");
      const gallery = document.createElement(tag);
      gallery.controls = false;
      gallery.scenario = "home-shortcuts";
      gallery.narrow = true;
      document.body.style.margin = "0";
      document.body.append(gallery);
      await gallery.updateComplete;
      const run = window.recovery = await window.planEffects("home-shortcuts");
      const { initial, store } = run;
      const catalog = structuredClone(initial.resources.plans.value);
      const plan = catalog.plans[0];
      const preview = plan.nextRunPreview;
      if (overnight) {
        catalog.plans = [plan];
        plan.name = "Nightly clean";
      }
      plan.nextRunPreview = { ...preview, blocker: "daily_limit_reached", previewToken: null, steps: [],
        dailyLimitHeldRooms: preview.steps.map(step => ({ roomId: step.roomId, name: step.name,
          reached: true, limit: 1, ...(overnight ? { completedToday: 1 }
            : { completedToday: 0, reason: "completion_history_unverified" }) })) };
      run.reads = 0;
      run.plans = () => {
        run.reads++;
        if (overnight) {
          if (Date.now() < Date.parse("2026-12-14T08:00:00Z")) return catalog;
          const next = structuredClone(catalog);
          next.plans[0].nextRunPreview = { ...preview,
            steps: preview.steps.filter(step => step.name !== "Office"),
            dailyLimitHeldRooms: plan.nextRunPreview.dailyLimitHeldRooms.filter(room => room.name === "Office") };
          return next;
        }
        if (run.reads === 1) throw new Error("Temporary connection loss");
        return structuredClone(initial.resources.plans.value);
      };
      store.replace({ ...store.value, workflow: workflow === "plans" ? "plans" : initial.workflow,
        homePins: initial.homePins, resources: { ...store.value.resources, plans: { status: "ready", value: catalog, problem: null } } });
      store.subscribe(state => gallery.replaceWorkspaceState(state));
    }, { workflow, tag: GALLERY_TAG, overnight });
    await settleWorkspace(page.locator(GALLERY_TAG));
    if (overnight) await page.clock.setSystemTime(new Date("2026-12-14T07:59:52Z"));
    return page.locator(GALLERY_TAG);
  }

  test("daily limit resets on the first confirmed preview after local midnight @mobile", async ({ page }, info) => {
    const gallery = await loadDailyRecovery(page, "plans", true);
    const row = gallery.locator('[data-plan-row="daily"]');
    const run = gallery.locator('[data-plan-run="daily"]');
    await expect(row).toContainText("Resets at midnight");
    await page.clock.fastForward(5000);
    await expect(run).toHaveCount(0);
    await page.clock.fastForward(5000);
    await expect(row).toContainText("2 rooms · Office reached its daily limit");
    await expect(run).toBeEnabled();
    await gallery.locator(".mobile-sheet").screenshot({
      path: info.outputPath("midnight.png"), scale: "css", animations: "disabled",
    });
    expect(await page.evaluate(() => {
      window.recovery.effects.dispose();
      return window.recovery.calls;
    })).toEqual([]);
  });

  for (const workflow of ["home", "plans"]) {
    test(`daily limit recovers automatically on ${workflow} after a failed refresh @mobile`, async ({ page }, info) => {
      const gallery = await loadDailyRecovery(page, workflow);
      const check = gallery.getByRole("button", { name: "Check again", exact: true });
      await expect(check).toBeVisible();
      await check.focus();
      await page.clock.fastForward(5000);
      expect(await page.evaluate(() => window.recovery.reads)).toBe(1);
      await expect(check).toBeVisible();
      await expect(check).toBeFocused({ timeout: 500 });
      await page.clock.fastForward(5000);
      await expect(check).toHaveCount(0);
      const run = gallery.locator(workflow === "plans" ? '[data-plan-run="daily"]' : '[data-launcher="run:plan:daily"]');
      await expect(run).toBeEnabled();
      await expect(run).toBeVisible();
      const open = gallery.locator(workflow === "plans" ? '[data-plan-row="daily"]' : '[data-launcher="open:plan:daily"]');
      await expect(open).toBeFocused({ timeout: 1000 });
      if (workflow === "plans") await gallery.locator(".mobile-sheet").screenshot({
        path: info.outputPath("auto-ready.png"), scale: "css", animations: "disabled",
      });
      expect(await page.evaluate(() => {
        const { effects, reads, calls } = window.recovery;
        effects.dispose();
        return { reads, calls };
      })).toEqual({ reads: 2, calls: [] });
      await page.clock.fastForward(30000);
      expect(await page.evaluate(() => window.recovery.reads)).toBe(2);
    });
  }

  test("Save sends the run order Edit shows, every area with its settings", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-edit-areas");
      const { store, effects } = run;
      const draft = store.value.planDraft;
      // Edit's moves and settings: the dining table before Office, Entryway mopped.
      store.dispatch({ type: "patch-plan-draft", patch: {
        areas: draft.areas.map((area) => area.areaId === "dining" ? { ...area, slot: 2 }
          : { ...area, cleaningMode: "mop" }),
      } });
      // Living room taken out: the areas after it keep their places.
      store.dispatch({ type: "toggle-room", roomId: "room-b" });
      await effects.savePlan();
      const sent = run.calls[0];
      effects.dispose();
      return { service: sent?.[0], rooms: sent?.[1].rooms, runBehavior: sent?.[1].run_behavior };
    });
    expect(result).toEqual({
      service: "save_plan",
      runBehavior: "ordered",
      rooms: [
        { room: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard", smart_stop: false, smart_stop_threshold: 50 },
        { area: "entryway", cleaning_mode: "mop", coverage_setting: "standard", smart_stop: false },
        { area: "dining", cleaning_mode: "mop", coverage_setting: "standard", smart_stop: false },
        { room: "room-c", cleaning_mode: "vacuum", coverage_setting: "standard", smart_stop: false, smart_stop_threshold: 50 },
      ],
    });
  });

  test("an added area is saved last with its own settings, and an unticked one is not sent", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-edit-ordered");
      const { store, effects } = run;
      store.dispatch({ type: "patch-plan-draft", patch: {
        areas: [{ areaId: "entryway", name: "Entryway", cleaningMode: "vacuum", coverageSetting: "heavy_duty", smartStop: false, slot: 3 }],
        parkedAreas: [{ areaId: "gone", name: "Gone", cleaningMode: "mop", coverageSetting: "quick", slot: 0 }],
      } });
      await effects.savePlan();
      const saved = store.value.planDraft;
      effects.dispose();
      return { rooms: run.calls[0]?.[1].rooms.map((item) => item.area ?? item.room), entryway: run.calls[0]?.[1].rooms[3],
        parked: saved.parkedAreas ?? [], dirty: saved.dirty };
    });
    expect(result).toEqual({
      rooms: ["room-a", "room-b", "room-c", "entryway"],
      entryway: { area: "entryway", cleaning_mode: "vacuum", coverage_setting: "heavy_duty", smart_stop: false },
      parked: [],
      dirty: false,
    });
  });

  test("the Run switch saves a freshly read plan with its areas exactly as they were", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-run-areas");
      const { store, effects } = run;
      const plan = store.value.resources.plans.value.plans[0];
      await effects.setPlanEnabled(false);
      const sent = run.calls[0]?.[1];
      effects.dispose();
      return { entries: plan.entries, rooms: sent?.rooms, enabled: sent?.enabled };
    });
    expect(result.enabled).toBe(false);
    expect(result.rooms).toEqual(result.entries.map((entry) => entry.kind === "room"
      ? { room: entry.roomId, cleaning_mode: "vacuum", coverage_setting: "standard", smart_stop: false, smart_stop_threshold: 50 }
      : { area: entry.areaId, cleaning_mode: entry.cleaningMode, coverage_setting: entry.coverageSetting, smart_stop: false }));
  });

  test("Save sends only per-entry Smart Stop settings and omits deprecated plan-level fields", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-edit-smart-stop");
      const { store, effects } = run;
      store.replace({ ...store.value, planDraft: { ...store.value.planDraft, dirty: true } });
      await effects.savePlan();
      const data = run.calls[0]?.[1];
      effects.dispose();
      return { entries: data.rooms, hasLegacyPlanSwitch: "finish_current_room" in data,
        hasLegacyThreshold: "finish_current_room_threshold" in data };
    });
    expect(result.hasLegacyPlanSwitch).toBe(false);
    expect(result.hasLegacyThreshold).toBe(false);
    expect(result.entries.find((entry) => entry.room === "room-a")).toMatchObject({ smart_stop: true, smart_stop_threshold: 80 });
    expect(result.entries.find((entry) => entry.area === "entryway")).toMatchObject({ smart_stop: true });
    expect(result.entries.find((entry) => entry.room === "room-b")).toMatchObject({ smart_stop: false, smart_stop_threshold: 50 });
    expect(result.entries.find((entry) => entry.area === "dining")).toMatchObject({ smart_stop: false });
  });

  test("Save is held while an area in a changed plan needs attention", async ({ page }) => {
    await loadPlanEffects(page);
    const result = await page.evaluate(async () => {
      const run = await window.planEffects("plan-edit-area-stale");
      const { m, store } = run;
      const held = m.selectPrimaryAction(store.value);
      // A clean draft has nothing to save: Done stays available.
      const done = m.selectPrimaryAction({ ...store.value, planDraft: { ...store.value.planDraft, dirty: false } });
      store.replace({ ...store.value, planDraft: { ...store.value.planDraft, areas: store.value.planDraft.areas.filter((area) => area.areaId !== "porch") } });
      const ready = m.selectPrimaryAction(store.value);
      // Unknown areas (the list not read yet) leave the check to Home Assistant.
      store.replace({ ...store.value, resources: { ...store.value.resources, areas: { status: "idle", value: null, problem: null } },
        planDraft: { ...store.value.planDraft, areas: [{ areaId: "gone", name: "Gone", cleaningMode: "vacuum", coverageSetting: "quick", slot: 0 }] } });
      const unknown = m.selectPrimaryAction(store.value);
      run.effects.dispose();
      return { held: [held.enabled, held.reasonKey], done: [done.label, done.enabled], ready: ready.enabled, unknown: unknown.enabled };
    });
    expect(result).toEqual({ held: [false, "v4_reason_save_plan_areas"], done: ["Done", true], ready: true, unknown: true });
  });
});

test("Smart Stop percentages stay independent for each room @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", narrow: true });
  const rules = gallery.locator('.plan-occupancy');
  await expect(rules.getByRole("slider")).toHaveCount(0);
  await expect(rules.getByRole("switch", { name: /Smart Stop/ })).toHaveCount(0);
  await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
  await gallery.getByRole("button", { name: "Increase Finish threshold for Kitchen" }).click();
  await expect(gallery.getByRole("slider", { name: "Finish threshold for Kitchen" })).toHaveValue("81");
  await gallery.getByRole("button", { name: "Settings for Living room", exact: true }).click();
  await gallery.getByRole("switch", { name: "Smart Stop for Living room" }).click();
  await gallery.getByRole("button", { name: "Decrease Finish threshold for Living room" }).click();
  const draft = (await snapshot(page)).planDraft;
  expect(draft.rooms.find(r => r.roomId === "room-a")).toMatchObject({ smartStop: true, smartStopThreshold: 81 });
  expect(draft.rooms.find(r => r.roomId === "room-b")).toMatchObject({ smartStop: true, smartStopThreshold: 49 });
});

test("Mixed preview keeps Smart Stop with the right room and area @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "plan-run-smart-stop", narrow: true });
  const sheet = gallery.locator(".mobile-sheet");
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  await settleWorkspace(gallery);
  const list = runList(gallery);
  await expect(list.locator("[data-smart-stop]")).toHaveCount(2);
  const rows = list.getByRole("listitem");
  await expect(rows.filter({ hasText: "Kitchen" }).locator("[data-smart-stop]")).toHaveText("Smart Stop at 80% or more");
  await expect(rows.filter({ hasText: "Entryway" }).locator("[data-smart-stop]")).toHaveText("Smart Stop · Finish this area");
  await expect(rows.last().locator(".ms-row__detail")).toHaveText("Mop");
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  expect((await rows.last().boundingBox()).y + (await rows.last().boundingBox()).height)
    .toBeLessThanOrEqual((await gallery.locator(".action-bar").boundingBox()).y);
  await sheet.screenshot({ path: info.outputPath("mixed-preview.png"), scale: "css", animations: "disabled" });
});

test("Skipped rooms stay separate from the next run and explain a blocked plan @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "plan-run-room-missing", narrow: true });
  const preview = (blocker, uncertain = false) => gallery.evaluate((el, [blocker, uncertain]) => {
    const state = el.getWorkspaceSnapshot();
    const catalog = state.resources.plans.value;
    const plans = catalog.plans.map(plan => {
      if (plan.id !== state.planDraft.id) return plan;
      const base = plan.nextRunPreview;
      const limited = { roomId: "room-c", name: "Office", completedToday: 2, limit: 2, reached: true };
      if (uncertain) limited.reason = "completion_history_unverified";
    const occupied = { roomId: "room-b", name: "Living room", sensor: "binary_sensor.living" };
      return { ...plan, nextRunEstimateSeconds: null, nextRunPreview: { ...base, blocker,
        steps: blocker ? [] : base.steps.slice(0, 1),
        heldRooms: blocker === "plan_rooms_held" ? base.steps.map(step => ({ ...occupied, name: step.name, roomId: step.roomId })) : [occupied],
        dailyLimitHeldRooms: blocker === "plan_rooms_held" ? [] : blocker
          ? [limited, { ...limited, name: "Kitchen", roomId: "room-a" }] : [limited],
      } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...state.resources.plans, value: { ...catalog, plans } },
    } });
  }, [blocker, uncertain]);
  await preview(null);
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  await settleWorkspace(gallery);
  const skipped = gallery.getByRole("list", { name: "Skipped for now" });
  await expect(skipped.getByRole("listitem")).toHaveText(["Living room Occupied", "Office Daily limit reached · 2 of 2", "Bedroom Reconnect"]);
  await expect(runList(gallery).getByRole("listitem")).toHaveCount(1);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("skipped-rooms.png"), scale: "css", animations: "disabled" });
  await preview("daily_limit_reached");
  await expect(runList(gallery)).toHaveCount(0);
  await expect(gallery.getByText("Daily limits reset at midnight.", { exact: true }).first()).toBeVisible();
  await expect(gallery.getByRole("button", { name: /^Run plan/ })).toBeDisabled();
  await preview("daily_limit_reached", true);
  await expect(skipped).toContainText("Home Assistant can't confirm this room's completed cleans.");
  await expect(gallery.getByText("Daily limits reset at midnight.", { exact: true })).toHaveCount(0);
  await expect(gallery.getByText("Today’s clean count is unavailable", { exact: true }).first()).toBeVisible();
  await preview("plan_rooms_held");
  await expect(runList(gallery)).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Check again", exact: true })).toBeVisible();
});

test("daily limit in plan room settings uses the shared room control @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "plan-edit-smart-stop", narrow: true });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
  await gallery.locator("[data-limit-room] summary").click();
  const group = gallery.getByRole("group", { name: "Daily clean limit for Kitchen" });
  await expect(group).toBeVisible();
  await expect(group).toHaveAccessibleDescription("Saves immediately for all plans and one-time cleans.");
  await expect(group.getByText("Custom", { exact: true })).toBeInViewport();
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("plan-limit.png"), scale: "css", animations: "disabled" });
});

test("@mobile daily limit shared by morning and evening plans updates both run counts", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", narrow: true });
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const resource = state.resources.plans;
    const plans = resource.value.plans.map((plan, i) => {
      const preview = plan.nextRunPreview;
      const kitchen = { roomId: "room-a", name: "Kitchen", limit: 1, completedToday: 1, reached: true };
      return { ...plan, name: i ? "Evening" : "Morning", nextRunEstimateSeconds: null,
        nextRunPreview: { ...preview, steps: preview.steps.filter(step => step.roomId !== kitchen.roomId),
          dailyLimitHeldRooms: [kitchen] } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...resource, value: { ...resource.value, plans } } } });
  });
  await expect(gallery.locator(".quick-actions .shortcut").filter({ hasText: "Evening" })).toContainText("2 rooms · 1 skipped");
  await spaceTab(gallery, "Plans").click();
  await expect(gallery.locator("[data-plan-row] .ms-row__detail")).toHaveText(Array(2).fill("2 rooms · Kitchen reached its daily limit"));
  await expect(gallery.locator("[data-plan-run]")).toHaveCount(2);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("evening.png"), scale: "css", animations: "disabled" });
});

test("@mobile daily limits replace Run only when every room is confirmed at its limit", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", narrow: true });
  const update = uncertain => gallery.evaluate((el, uncertain) => {
    const state = el.getWorkspaceSnapshot();
    const resource = state.resources.plans;
    const plans = resource.value.plans.map((plan, i) => {
      if (i) return { ...plan, name: "Bedroom", rooms: [{ ...plan.rooms[0], roomId: "room-d" }],
        nextRunPreview: { ...plan.nextRunPreview,
          steps: [{ ...plan.nextRunPreview.steps[0], roomId: "room-d", name: "Bedroom" }] } };
      const dailyLimitHeldRooms = plan.rooms.map(({ roomId }) => ({
        roomId, name: resource.value.rooms.find(room => room.roomId === roomId).name,
        limit: 1, completedToday: 1, reached: true,
        ...(uncertain ? { reason: "completion_history_unverified" } : {}),
      }));
      return { ...plan, nextRunEstimateSeconds: null, nextRunPreview: {
        ...plan.nextRunPreview, blocker: "daily_limit_reached", previewToken: null, steps: [], dailyLimitHeldRooms,
      } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...resource, value: { ...resource.value, plans } } } });
  }, uncertain);
  await update(true);
  const shortcut = gallery.locator(".quick-actions .shortcut").filter({ hasText: "Daily clean" });
  await expect(shortcut.getByRole("button", { name: "Check again" })).toBeVisible();
  await expect(shortcut).toContainText("Today’s clean count is unavailable");
  await update(false);
  const reset = "Daily limit reached · Resets at midnight";
  await expect(gallery.locator(".quick-actions .shortcut").filter({ hasText: "Daily clean" })).toContainText(reset);
  await expect(gallery.locator('[data-launcher="run:plan:daily"]')).toHaveCount(0);
  await spaceTab(gallery, "Plans").click();
  const daily = gallery.locator('[data-plan-row="daily"]');
  await expect(daily).toContainText(reset);
  await expect(gallery.locator("[data-plan-run]")).toHaveCount(1);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("all-limited.png"), scale: "css", animations: "disabled" });
  await update(true);
  await expect(daily).not.toContainText("midnight");
  await expect(gallery.getByText("Today’s clean count is unavailable", { exact: true })).toBeVisible();
  const retry = gallery.getByRole("button", { name: "Check again", exact: true });
  await expect(retry).toHaveAccessibleDescription("Today’s clean count is unavailable");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("history-check.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate(el => {
    el.shadowRoot.querySelector("matic-map-shell-v4").addEventListener("matic-workspace-intent", event => {
      window.__retryIntent = event.detail.type;
    }, { capture: true, once: true });
  });
  await retry.click();
  expect(await page.evaluate(() => window.__retryIntent)).toBe("reload-plans");
  await update(false);
  await expect(daily).toContainText(reset);
  await expect(retry).toHaveCount(0);
  await daily.click();
  await expect(gallery.getByRole("heading", { name: "Edit plan", exact: true })).toBeVisible();
});
