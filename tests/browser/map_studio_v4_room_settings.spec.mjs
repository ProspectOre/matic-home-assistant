import { expect, test } from "@playwright/test";
import { settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, snapshot, syntheticScene } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("keeps workflow navigation and Stop together in the inspector", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    // A busy robot demotes the home cards, so Rooms is
    // opened directly: the view a clean that started from it is left in.
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "rooms" }));
    const inspector = gallery.locator(".inspector");
    await expect(inspector.getByRole("button", { name: "Back to Home" })).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Back to Home" })).toHaveText("Home");
    const stop = inspector.locator(".now-bar").getByRole("button", { name: "Stop cleaning" });
    await expect(stop).toBeVisible();
    await expect(stop).toHaveText("Stop");
    await expect(inspector.locator(".action-bar").getByRole("button", { name: /Stop/ })).toHaveCount(0);
    await expect(gallery.getByRole("banner").getByText("Cleaning", { exact: true })).toHaveCount(0);
  });

  test("uses one ordered room list for plan selection and per-room settings", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    const inspector = gallery.locator(".inspector");
    await inspector.locator('[data-plan-edit-group="rooms"] > summary').click();
    // Edit: one list named by its visible "Rooms" heading, the
    // plan's rooms first, then the rest.
    await expect(inspector.getByRole("heading", { name: "Rooms", level: 3, exact: true })).toBeVisible();
    await expect(inspector.locator('[data-plan-edit-group="rooms"] > summary')).toContainText("3 rooms");
    const list = inspector.getByRole("list", { name: "Rooms", exact: true });
    await expect(list).toHaveCount(1);
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(4);
    await expect(list.getByRole("checkbox", { checked: true })).toHaveCount(3);
    await expect(list.getByRole("checkbox").nth(3)).not.toBeChecked();
    // Settings stay closed until a row is opened, and one row is open at a time.
    await expect(list.getByLabel(/^Cleaning mode for /)).toHaveCount(0);
    const kitchen = list.getByRole("button", { name: "Settings for Kitchen", exact: true });
    await expect(kitchen).toHaveAttribute("aria-expanded", "false");
    await kitchen.click();
    await expect(kitchen).toHaveAttribute("aria-expanded", "true");
    await expect(list.getByLabel(/^Cleaning mode for /)).toHaveCount(1);
    // The open room shows its Schedule group, headed, not a disclosure.
    const cadenceSettings = list.getByRole("group", { name: "Room schedule for Kitchen" });
    await expect(cadenceSettings).toHaveCount(1);
    await expect(cadenceSettings.getByRole("heading", { level: 3, name: "Room schedule" })).toBeVisible();
    await expect(cadenceSettings.getByRole("spinbutton", { name: /^(Mop|Occasional mopping)/ })).toHaveAttribute("min", "2");
    await expect(cadenceSettings.getByRole("spinbutton", { name: /vacuum/ })).toHaveAttribute("min", "1");
    await expect(cadenceSettings.getByRole("spinbutton", { name: /vacuum/ })).toHaveAttribute("max", "100");
    const second = list.getByRole("button", { name: /^Settings for / }).nth(1);
    await second.click();
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(kitchen).toHaveAttribute("aria-expanded", "false");
    await expect(list.getByLabel(/^Cleaning mode for /)).toHaveCount(1);
    await second.click();
    await expect(list.getByLabel(/^Cleaning mode for /)).toHaveCount(0);
    // When finished follows the room list inside Rules.
    await inspector.locator('[data-plan-edit-group="rules"] > summary').click();
    await expect(inspector.locator('details[data-plan-edit-group="when-finished"]')).toHaveCount(1);
    const groupLabels = await inspector.locator(".edit > details.edit-group > summary > span").allTextContents();
    expect(groupLabels).toEqual(["Rooms", "Cleaning order", "Rules", "On Home"]);
  });

  // The ready plan in Edit, with `patch` over its draft and `extra` over the state.
  const editDaily = async (page, patch = {}, extra = {}) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate(({ tag, patch, extra }) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, workflow: "plan", planView: "edit", ...extra, planDraft: { ...state.planDraft, ...patch } });
    }, { tag: GALLERY_TAG, patch, extra });
    await settleWorkspace(gallery);
    await gallery.locator("details.edit-group[data-plan-edit-group]").evaluateAll((groups) => {
      for (const group of groups) group.open = true;
    });
    return { gallery, rooms: gallery.getByRole("list", { name: "Rooms", exact: true }) };
  };

  test("Edit's arrows say when a room is already at an end, keep focus, and announce a move", async ({ page }) => {
    const { gallery, rooms } = await editDaily(page, { runBehavior: "ordered" });
    const state = await snapshot(page);
    const [first, second, last] = state.planDraft.rooms.map((room) =>
      state.resources.plans.value.rooms.find((candidate) => candidate.roomId === room.roomId).name);
    const up = rooms.getByRole("button", { name: `Move ${first} earlier`, exact: true });
    await expect(up).toHaveAttribute("aria-disabled", "true");
    await expect(up).toHaveAccessibleDescription(`${first} is already first`);
    const down = rooms.getByRole("button", { name: `Move ${last} later`, exact: true });
    await expect(down).toHaveAttribute("aria-disabled", "true");
    await expect(down).toHaveAccessibleDescription(`${last} is already last`);
    // An end arrow changes nothing and keeps focus.
    await up.focus();
    await page.keyboard.press("Enter");
    await expect(up).toBeFocused();
    expect((await snapshot(page)).planDraft.rooms.map((room) => room.roomId)).toHaveLength(3);
    const before = (await snapshot(page)).planDraft.rooms.map((room) => room.roomId);
    const later = rooms.getByRole("button", { name: `Move ${first} later`, exact: true });
    await later.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await snapshot(page)).planDraft.rooms.map((room) => room.roomId)).toEqual([before[1], before[0], before[2]]);
    // Focus stays on the arrow, now in the second row, and the move is said once.
    await expect(rooms.getByRole("button", { name: `Move ${first} later`, exact: true })).toBeFocused();
    await expect(rooms.locator(".ms-chip.ms-num")).toHaveText(["1", "2", "3"]);
    await expect(rooms.getByRole("button", { name: /^Settings for / }).first()).toHaveAccessibleName(`Settings for ${second}`);
    await expect(gallery.getByRole("status").filter({ hasText: `${first} moved to position 2` })).toHaveCount(1);
  });

  test("opening a room's settings doesn't change whether it is in the plan", async ({ page }) => {
    const { rooms } = await editDaily(page);
    const settings = rooms.getByRole("button", { name: "Settings for Kitchen", exact: true });
    await settings.click();
    await expect(settings).toHaveAttribute("aria-expanded", "true");
    await expect(rooms.getByRole("checkbox", { name: "Include Kitchen", exact: true })).toBeChecked();
    expect((await snapshot(page)).planDraft.rooms).toHaveLength(3);
  });

  test("a room ticked again gets back the settings it had", async ({ page }) => {
    const { rooms } = await editDaily(page, {}, { expandedRoom: "room-a" });
    await rooms.getByRole("combobox", { name: "Cleaning mode for Kitchen", exact: true }).selectOption("vacuum_and_mop");
    const include = rooms.getByRole("checkbox", { name: "Include Kitchen", exact: true });
    await include.uncheck();
    await expect.poll(async () => (await snapshot(page)).planDraft.rooms.map((room) => room.roomId)).not.toContain("room-a");
    // An unticked room shows only its name, with nothing to open.
    await expect(rooms.getByRole("button", { name: "Settings for Kitchen", exact: true })).toHaveCount(0);
    await include.check();
    const kitchen = (await snapshot(page)).planDraft.rooms.find((room) => room.roomId === "room-a");
    expect(kitchen).toMatchObject({ cleaningMode: "vacuum_and_mop" });
    await expect(rooms.getByRole("button", { name: "Settings for Kitchen", exact: true })).toContainText("Vacuum + mop");
  });

  for (const [cadence, line] of [
    [{ mopEveryN: 2, coverageEveryN: null, periodicCoverageSetting: null }, "Mop every 2 cleans"],
    [{ mopEveryN: 1, coverageEveryN: null, periodicCoverageSetting: null }, "Mop every clean"],
    [{ mopEveryN: null, coverageEveryN: 1, periodicCoverageSetting: "quick" }, "Quick vacuum every clean"],
    [{ mopEveryN: null, coverageEveryN: 4, periodicCoverageSetting: "standard" }, "Optimal vacuum every 4 cleans"],
    [{ mopEveryN: 1, coverageEveryN: 3, periodicCoverageSetting: "heavy_duty" }, "Mop every clean · Heavy duty vacuum every 3 cleans"],
    [{ mopEveryN: 5, coverageEveryN: 1, periodicCoverageSetting: "quick" }, "Mop every 5 cleans · Quick vacuum every clean"],
    [{ mopEveryN: 1, coverageEveryN: 1, periodicCoverageSetting: "standard" }, "Mop every clean · Optimal vacuum every clean"],
  ]) {
    test(`an Edit row says its schedule as "${line}"`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready" });
      const rooms = await page.evaluate(({ tag, cadence }) => {
        const element = document.querySelector(tag);
        const state = element.getWorkspaceSnapshot();
        const policy = { scope: "plan", doMopNext: false, doCoverageNext: false, ...cadence };
        const draftRooms = state.planDraft.rooms.map((room, index) => index === 0 ? { ...room, cadence: policy } : room);
        element.replaceWorkspaceState({ ...state, workflow: "plan", planView: "edit", planDraft: { ...state.planDraft, rooms: draftRooms } });
        return draftRooms.length;
      }, { tag: GALLERY_TAG, cadence });
      expect(rooms).toBe(3);
      await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
      const settings = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
      await settings.click();
      await expect(settings.getByText(line, { exact: true })).toBeVisible();
      // The second room has no schedule of its own: it keeps its mode line and shows no schedule line.
      const second = gallery.getByRole("button", { name: /^Settings for / }).nth(1);
      await expect(second.getByText(/^Vacuum · /)).toHaveCount(1);
      await expect(second.getByText(line, { exact: true })).toHaveCount(0);
    });
  }

  test("When finished has only the return-to-dock setting; Smart Stop is per entry", async ({ page }) => {
    const { gallery } = await editDaily(page);
    await gallery.getByText("When finished", { exact: true }).click();
    await expect(gallery.getByRole("switch", { name: "Return to the dock when finished" })).toHaveAttribute("aria-checked", "true");
    await expect(gallery.getByRole("switch", { name: /^Smart Stop for / })).toHaveCount(0);
    await expect(gallery.getByRole("slider")).toHaveCount(0);
    const dock = gallery.getByRole("switch", { name: "Return to the dock when finished" });
    await expect(dock).toHaveAttribute("aria-checked", "true");
    await dock.click();
    expect((await snapshot(page)).planDraft.returnToBase).toBe(false);
  });

  test("Hold occupied rooms is a plan switch kept in the draft", async ({ page }) => {
    const { gallery } = await editDaily(page, { occupancyAware: false });
    const hold = gallery.getByRole("switch", { name: "Hold occupied rooms" });
    await expect(hold).toHaveAttribute("aria-checked", "false");
    await expect(hold).toHaveAccessibleDescription("Leave out a room while an occupancy or presence sensor in its Home Assistant area is on. It stays first in line for the next run.");
    await hold.click();
    await expect(hold).toHaveAttribute("aria-checked", "true");
    expect((await snapshot(page)).planDraft.occupancyAware).toBe(true);
  });

  test("a save holds every Edit control with one shared reason", async ({ page }) => {
    const { gallery, rooms } = await editDaily(page, { runBehavior: "ordered", dirty: true },
      { command: "pending", pendingAction: "save-plan", expandedRoom: "room-a" });
    const held = "Waiting for Home Assistant to save the plan.";
    await expect(gallery.getByText(held, { exact: true }).first()).toBeVisible();
    await gallery.getByText("When finished", { exact: true }).click();
    const controls = [
      gallery.getByRole("textbox", { name: "Plan name" }),
      gallery.getByRole("radiogroup", { name: "Cleaning order" }).getByRole("radio", { name: "Smart Order", exact: true }),
      rooms.getByRole("checkbox", { name: "Include Kitchen", exact: true }),
      rooms.getByRole("button", { name: "Settings for Kitchen", exact: true }),
      rooms.getByRole("button", { name: "Move Kitchen later", exact: true }),
      rooms.getByRole("combobox", { name: "Cleaning mode for Kitchen", exact: true }),
      rooms.getByRole("switch", { name: "Smart Stop for Kitchen", exact: true }),
      gallery.getByRole("switch", { name: "Return to the dock when finished" }),
    ];
    for (const control of controls) {
      await expect(control).toHaveAttribute("aria-disabled", "true");
      await expect(control).toHaveAccessibleDescription(new RegExp(held.replace(/\./gu, "\\.")));
    }
    const before = await snapshot(page);
    await rooms.getByRole("checkbox", { name: "Include Kitchen", exact: true }).dispatchEvent("click");
    await rooms.getByRole("button", { name: "Move Kitchen later", exact: true }).dispatchEvent("click");
    await gallery.getByRole("switch", { name: "Return to the dock when finished" }).dispatchEvent("click");
    const after = await snapshot(page);
    expect(after.planDraft).toEqual(before.planDraft);
    await expect(rooms.getByRole("checkbox", { name: "Include Kitchen", exact: true })).toBeChecked();
  });

  test("the workflow holds no fieldset; each control says why it is held", async ({ page }) => {
    const { gallery } = await editDaily(page, {}, { command: "pending", pendingAction: "save-plan" });
    await expect(gallery.locator("fieldset")).toHaveCount(0);
    await gallery.evaluate((element) => element.setScenario("rooms"));
    await settleWorkspace(gallery);
    await expect(gallery.locator("fieldset")).toHaveCount(0);
  });

  test("Rooms' choices stay readable but don't change while the robot works", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms" });
    await settleWorkspace(gallery);
    const group = gallery.getByRole("list", { name: "Rooms to clean", exact: true });
    const busy = "Can't change rooms until the robot finishes or stops.";
    await expect(gallery.getByText(busy, { exact: true })).toHaveCount(0);
    await expect(group.getByRole("checkbox").first()).not.toHaveAttribute("aria-disabled", "true");
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: "cleaning" });
    }, GALLERY_TAG);
    await expect(gallery.getByText(busy, { exact: true })).toHaveCount(1);
    const choices = group.getByRole("checkbox");
    const count = await choices.count();
    expect(count).toBeGreaterThan(1);
    for (let index = 0; index < count; index += 1) {
      await expect(choices.nth(index)).toHaveAttribute("aria-disabled", "true");
      await expect(choices.nth(index)).toHaveAccessibleDescription(busy);
    }
    const before = (await snapshot(page)).selection.roomIds;
    const wasChecked = await choices.first().isChecked();
    await choices.first().dispatchEvent("click");
    await expect(choices.first()).toBeChecked({ checked: wasChecked });
    expect((await snapshot(page)).selection.roomIds).toEqual(before);
  });

  test("@safety keeps room schedule controls readable in desktop and narrow inspectors", async ({ page }) => {
    for (const viewport of [
      { width: 1280, height: 900, narrow: false },
      { width: 390, height: 844, narrow: true },
      { width: 320, height: 700, narrow: true },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const gallery = await loadGallery(page, { scenario: "ready", narrow: viewport.narrow });
      await page.evaluate((tag) => {
        const module = window.__galleryModule;
        const state = module.createGalleryState("ready");
        const catalog = state.resources.plans.value;
        const plan = catalog.plans[0];
        const rooms = plan.rooms.map((room) => room.roomId === "room-a" ? {
          ...room,
          cadence: {
            scope: "shared",
            mopEveryN: 100,
            coverageEveryN: 2,
            periodicCoverageSetting: "heavy_duty",
            doMopNext: false,
            doCoverageNext: false,
          },
        } : room);
        document.querySelector(tag).replaceWorkspaceState({ ...state, resources: {
          ...state.resources,
          plans: { ...state.resources.plans, value: { ...catalog, plans: [{ ...plan, rooms }] } },
        } });
      }, GALLERY_TAG);
      await openPlanPicker(gallery);
      await gallery.getByRole("button", { name: /^Daily clean/ }).click();
      await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
      await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
      const rooms = gallery.getByRole("list", { name: "Rooms", exact: true });
      await rooms.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
      const cadence = rooms.getByRole("group", { name: "Room schedule for Kitchen" });
      const mopInterval = cadence.getByRole("spinbutton", { name: "Mop every 100 cleans" });
      const coverageInterval = cadence.getByRole("spinbutton", { name: "Heavy duty vacuum every 2 cleans" });
      const coverage = cadence.getByLabel("Vacuum level for Kitchen");
      await expect(mopInterval).toHaveValue("100");
      await expect(coverageInterval).toHaveValue("2");
      await expect(coverage).toHaveValue("heavy_duty");
      // Every control sits inside the room card, at least 44 px, with no sideways scroll.
      const bounds = await cadence.boundingBox();
      const controls = [
        ...await cadence.getByRole("button", { name: /^(Decrease|Increase) / }).all(),
        ...await cadence.getByRole("spinbutton").all(),
        ...await cadence.getByRole("combobox").all(),
      ];
      const fields = [];
      for (const control of controls) {
        const box = await control.boundingBox();
        fields.push({ width: box.width, height: box.height, left: box.x, right: box.x + box.width,
          inside: box.x >= bounds.x - 1 && box.x + box.width <= bounds.x + bounds.width + 1 });
      }
      const layout = { ...await cadence.evaluate((settings) => ({ clientWidth: settings.clientWidth, scrollWidth: settings.scrollWidth })), fields };
      expect(layout.fields).toHaveLength(7);
      expect(layout.fields.every((field) => field.width >= 44 && field.height >= 44 && field.inside), JSON.stringify({ ...viewport, layout })).toBe(true);
      expect(layout.scrollWidth, JSON.stringify({ ...viewport, layout })).toBeLessThanOrEqual(layout.clientWidth + 1);
    }
  });

  test("keeps plan choices available after catalog loading", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openPlanPicker(gallery);
    const choice = gallery.getByRole("button", { name: /^Daily clean/ });
    await expect(choice).toBeVisible();
    await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveCount(0);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const current = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...current,
        resources: {
          ...current.resources,
          plans: { status: "loading", value: null, problem: null },
        },
      });
    }, GALLERY_TAG);
    await expect(gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("status")).toContainText("Loading rooms and plans…");
    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const element = document.querySelector(tag);
      const current = element.getWorkspaceSnapshot();
      const ready = module.createGalleryState("ready");
      element.replaceWorkspaceState({
        ...current,
        resources: { ...current.resources, plans: ready.resources.plans },
      });
    }, GALLERY_TAG);
    await expect(choice).toBeVisible();
  });

  test("uses task-specific loading, empty, and error messages", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        workflow: "plan",
        resources: { ...state.resources, plans: { status: "loading", value: null, problem: null } },
      });
    }, GALLERY_TAG);
    await expect(gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("status")).toContainText("Loading rooms and plans…");

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        workflow: "areas",
        resources: { ...state.resources, areas: { status: "empty", value: null, problem: null } },
      });
    }, GALLERY_TAG);
    await expect(gallery.getByText("Draw an area on the map to clean just that spot.", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "New area", exact: true })).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "No custom areas yet" })).toHaveCount(0);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        workflow: "history",
        resources: { ...state.resources, history: { status: "error", value: null, problem: "request-failed" } },
      });
    }, GALLERY_TAG);
    // The shell's static alert region is always present, so filter to the panel's message.
    await expect(gallery.getByRole("alert").filter({ hasText: "Map history is unavailable" })).toHaveText("Map history is unavailable right now.");
  });

  test("asks before switching floors with an unsaved custom-area draft", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 760 });
    const gallery = await loadGallery(page, { scenario: "draw" });
    const floor = gallery.getByLabel("Choose floor", { exact: true });
    await floor.selectOption("saved-1");

    await expect(gallery.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
    expect(await snapshot(page)).toMatchObject({
      dataMode: "live",
      workflow: "draw",
      floor: { readOnly: false },
      draw: { dirty: true },
    });
    await gallery.getByRole("dialog", { name: "Discard changes?" }).press("Escape");
    await expect(gallery.getByRole("dialog", { name: "Discard changes?" })).toHaveCount(0);
    await expect(floor).toHaveValue("current");
    expect(await snapshot(page)).toMatchObject({
      dataMode: "live",
      workflow: "draw",
      draw: { dirty: true },
    });

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        workflow: "areaReview",
        draw: { ...state.draw, dirty: false },
        areaDraft: { ...state.areaDraft, dirty: true },
      });
    }, GALLERY_TAG);
    await gallery.getByRole("button", { name: "Redraw" }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    await floor.selectOption("saved-1");
    await expect(gallery.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
    await gallery.getByRole("button", { name: "Keep editing" }).click();
    await expect(floor).toHaveValue("current");
    expect(await snapshot(page)).toMatchObject({
      dataMode: "live",
      workflow: "draw",
      areaDraft: { dirty: true },
    });
  });

  test("falls back to selection copy when the Clipboard API rejects an HTTP origin", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, workflow: "robot" });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) },
      });
      window.__legacyCopies = [];
      document.execCommand = (command) => {
        const textarea = document.querySelector('textarea[aria-hidden="true"]');
        window.__legacyCopies.push({ command, value: textarea?.value || "" });
        return command === "copy";
      };
    }, GALLERY_TAG);
    await gallery.getByRole("button", { name: /^Map details/ }).click();
    const copyButton = gallery.getByRole("button", { name: "Copy summary" });
    await copyButton.click();
    await expect(gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("status")).toHaveText("Copied");
    await expect(copyButton).toBeFocused();
    expect(await page.evaluate(() => window.__legacyCopies)).toEqual([{
      command: "copy",
      value: expect.stringContaining("Connection: Connected"),
    }]);
    expect(await page.evaluate(() => ({
      temporaryTextareas: document.querySelectorAll('textarea[aria-hidden="true"]').length,
      containsPrivateNames: window.__legacyCopies[0].value.includes("House")
        || window.__legacyCopies[0].value.includes("Kitchen"),
    }))).toEqual({ temporaryTextareas: 0, containsPrivateNames: false });
  });

  test("opens Custom areas on a blank draft and preserves only an explicit edit", async ({ page }) => {
    const scene = syntheticScene("Room", 10);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async (sceneBytes) => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
      const entry = {
        entry_id: "synthetic-entry",
        scene_url: "/api/matic_robot/slam_scene/synthetic-entry",
        history_url: "/api/matic_robot/slam_history/synthetic-entry",
        areas_url: "/api/matic_robot/areas/synthetic-entry",
        plans_url: "/api/matic_robot/plans/synthetic-entry",
        map_revision: 1,
        map_floor_coherent: true,
        map_session_verified: true,
        map_session_key: "a".repeat(64),
        runner_locked: false,
        stop_settle_pending: false,
        plan_running: false,
        native_reconciliation_pending: false,
        native_session_active: false,
        map_complete: true,
        map_truncated: false,
        selected_floor_ordinal: 1,
        map_floor_ordinal: 1,
        history_count: 0,
        history_floor_count: 1,
        map_health: "ready",
        stream_state: "connected",
        stream_failures: 0,
      };
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "synthetic-entry" } };
      panel.hass = {
        connected: true,
        language: "en",
        user: { id: "synthetic-user", is_admin: true },
        states: {
          "vacuum.synthetic": {
            state: "docked",
            attributes: { matic_entry_id: "synthetic-entry", battery_level: 91 },
          },
        },
        fetchWithAuth: async (path) => {
          if (path === "/api/matic_robot/slam_entries") {
            return new Response(JSON.stringify({ entries: [entry] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (path === entry.scene_url) {
            return new Response(new Uint8Array(sceneBytes), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.matic.slam-scene",
                "X-Matic-Revision": "1",
                "X-Matic-Floor-Coherent": "1",
              },
            });
          }
          if (path === entry.history_url) {
            return new Response(JSON.stringify({
              entry_id: "synthetic-entry",
              live_available: true,
              floors: [{ id: "current", active: true, read_only: false, live_available: true, snapshots: [] }],
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          if (path === entry.areas_url) {
            return new Response(JSON.stringify({
              scene_url: entry.scene_url,
              rooms: [{
                room_id: "room-1",
                name: "Room",
                boundary: [[0, 0], [4, 0], [4, 4], [0, 4]],
              }],
              areas: [{
                id: "saved-area",
                name: "Saved area",
                circles: [{ x: 1, y: 1, radius: 0.3 }],
                cleaning_mode: "vacuum",
                coverage_setting: "standard",
                status: "current",
                can_rebind: false,
              }],
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return new Response("", { status: 404 });
        },
      };
      document.body.append(panel);
      window.__areaPanel = panel;
    }, [...scene]);
    await expect.poll(async () => page.evaluate(() =>
      window.__areaPanel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");

    const dispatch = (detail) => page.evaluate((intent) => {
      const shell = window.__areaPanel.shadowRoot.querySelector("matic-map-shell-v4");
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: intent,
        bubbles: true,
        composed: true,
      }));
    }, detail);

    await dispatch({ type: "open-workflow", workflow: "draw" });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__areaPanel.getWorkspaceSnapshot();
      return {
        status: state.resources.areas.status,
        areaId: state.selection.areaId,
        circles: state.draw.circles.length,
      };
    })).toEqual({ status: "ready", areaId: null, circles: 0 });

    await dispatch({ type: "select-area", areaId: "saved-area" });
    await dispatch({ type: "open-workflow", workflow: "areaReview" });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__areaPanel.getWorkspaceSnapshot();
      return { workflow: state.workflow, areaId: state.selection.areaId, circles: state.draw.circles.length };
    })).toEqual({ workflow: "areaReview", areaId: "saved-area", circles: 1 });

    await dispatch({ type: "open-workflow", workflow: "draw" });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__areaPanel.getWorkspaceSnapshot();
      return { workflow: state.workflow, areaId: state.selection.areaId, circles: state.draw.circles.length };
    })).toEqual({ workflow: "draw", areaId: "saved-area", circles: 1 });

    await dispatch({ type: "open-workflow", workflow: "none" });
    await dispatch({ type: "open-workflow", workflow: "draw" });
    await expect.poll(async () => page.evaluate(() => {
      const state = window.__areaPanel.getWorkspaceSnapshot();
      return { workflow: state.workflow, areaId: state.selection.areaId, circles: state.draw.circles.length };
    })).toEqual({ workflow: "draw", areaId: null, circles: 0 });
    await page.evaluate(() => window.__areaPanel.remove());
  });
});
