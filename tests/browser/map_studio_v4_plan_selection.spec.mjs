import { expect, test } from "@playwright/test";
import { settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, runList, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  // The picker: the default plan first, then catalog order; line 2 the
  // count and order; line 3 the due work or "Needs attention"; a paused plan
  // shows only its chip; Create a plan is the last, secondary row.
  test("the picker shows each plan's order, default and due work, and Create a plan last", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const value = state.resources.plans.value;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
        value: { ...value, plans: [value.plans[1], value.plans[2], value.plans[0]] } } } });
    });
    const rows = gallery.locator("[data-plan-row]");
    await expect(rows).toHaveCount(3);
    expect(await rows.evaluateAll((items) => items.map((item) => item.dataset.planRow))).toEqual(["daily", "weekend", "guest"]);
    const daily = gallery.getByRole("button", { name: /^Daily clean/ });
    await expect(daily.getByText("Daily clean", { exact: true })).toBeVisible();
    await expect(daily.getByText("Default", { exact: true })).toBeVisible();
    await expect(daily.getByText("Default", { exact: true })).toHaveAttribute("title", "Home Assistant's plan button and plan select run this plan.");
    await expect(daily).toHaveAccessibleDescription("Home Assistant's plan button and plan select run this plan.");
    await expect(daily.getByText("3 rooms · Smart Order", { exact: true })).toBeVisible();
    // Intl.ListFormat joins the rooms that share a due kind.
    await expect(daily.locator(".line")).toHaveText(["Mop due in Kitchen and Living room", "Optimal vacuum due in Kitchen"]);
    const weekend = gallery.getByRole("button", { name: /^Weekend refresh/ });
    await expect(weekend.locator(".ms-chip")).toHaveCount(0);
    await expect(weekend.getByText("2 rooms · Top to bottom, as listed", { exact: true })).toBeVisible();
    await expect(weekend.locator(".line")).toHaveText("Needs attention before it can run");
    // Line 3 is one size whatever it says (--ms-t-meta).
    const size = (row) => row.locator(".line").first().evaluate((element) => getComputedStyle(element).fontSize);
    expect(await size(weekend)).toBe(await size(daily));
    await expect(weekend).toHaveAccessibleDescription("");
    const paused = gallery.getByRole("button", { name: /^Guest prep/ });
    await expect(paused.getByText("Paused", { exact: true })).toBeVisible();
    await expect(paused.getByText("1 room · Smart Order", { exact: true })).toBeVisible();
    await expect(paused.locator(".line")).toHaveCount(0);
    const items = gallery.locator("matic-map-plan-views-v4 li");
    await expect(items.last().getByRole("button")).toHaveText("Create a plan");
    await expect(items.last().getByRole("button")).not.toHaveClass(/ms-btn--primary/);
  });

  for (const [width, narrow] of [[390, true], [1024, false]]) {
    test(`a long plan name ends in an ellipsis and keeps its chips on line 1 at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const gallery = await loadGallery(page, { scenario: "plans", narrow });
      await settleWorkspace(gallery);
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        const value = state.resources.plans.value;
        const plans = value.plans.map((plan) => plan.id === "daily" ? { ...plan, name: "A very long plan name for every room on the ground floor and the stairs" } : plan);
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...value, plans } } } });
      });
      const row = gallery.locator('[data-plan-row="daily"]');
      await expect(row.getByText(/^A very long plan name/)).toBeVisible();
      // Geometry of the row's text column and its chip: neither has a role, so these stay on the structure.
      const layout = await row.evaluate((button) => {
        const bdi = button.querySelector("bdi");
        const chip = button.querySelector(".ms-chip");
        const body = button.querySelector(".ms-row__body").getBoundingClientRect();
        const name = bdi.getBoundingClientRect();
        const chipBox = chip.getBoundingClientRect();
        return {
          ellipsis: getComputedStyle(bdi).textOverflow,
          truncated: bdi.scrollWidth > bdi.clientWidth,
          inside: name.right <= body.right + 0.5 && chipBox.right <= body.right + 0.5,
          sameLine: Math.abs(chipBox.top + chipBox.height / 2 - (name.top + name.height / 2)) < 4,
        };
      });
      expect(layout).toEqual({ ellipsis: "ellipsis", truncated: true, inside: true, sameLine: true });
    });
  }

  test("Rooms' preview gives each room its setting as one string", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms" });
    await settleWorkspace(gallery);
    await page.evaluate((tag) => {
      const { withGalleryRoomPreview } = window.__galleryModule;
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState(withGalleryRoomPreview({ ...state, workflow: "rooms", selection: { ...state.selection,
        roomIds: ["room-a"], roomSettings: [{ roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" }] } }));
    }, GALLERY_TAG);
    // A row inherits shared settings. Its label stays the room name until its
    // own setting diverges from the clean's shared setting.
    const kitchen = gallery.getByRole("list", { name: "Rooms to clean", exact: true }).getByRole("checkbox", { name: /^Kitchen/ });
    await expect(kitchen).toBeChecked();
    await expect(kitchen).toHaveAccessibleName("Kitchen");
    await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen", exact: true }).selectOption("mop");
    await expect(kitchen).toHaveAccessibleName("Kitchen Mop");
  });

  test("a picker with no plans offers one filled Create a plan", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
        value: { ...state.resources.plans.value, plans: [], selectedPlan: null } } } });
    });
    await expect(gallery.getByText("Save a plan to repeat rooms or custom areas.", { exact: true })).toBeVisible();
    // The card stands alone: no "Tap a plan" description above it.
    await expect(gallery.getByText("Tap a plan to see its next run.")).toHaveCount(0);
    await expect(gallery.locator("[data-plan-row]")).toHaveCount(0);
    const create = gallery.getByRole("button", { name: "Create a plan", exact: true });
    await expect(create).toHaveClass(/ms-btn--primary/);
    await create.click();
    expect(await gallery.evaluate((element) => element.getWorkspaceSnapshot())).toMatchObject({ workflow: "plan", planView: "edit" });
  });

  // A row opens Run and focuses its heading;
  // Back returns to the picker with focus on that row (MS-KEY-01).
  test("a picker row opens Run, and Back returns focus to that row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    await gallery.getByRole("button", { name: /^Weekend refresh/ }).click();
    expect(await gallery.evaluate((element) => element.getWorkspaceSnapshot())).toMatchObject({
      workflow: "plan", planView: "run", selection: { planId: "weekend" },
    });
    await expect(gallery.getByRole("heading", { level: 2, name: "Weekend refresh" })).toBeFocused();
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await expect(gallery.getByRole("button", { name: /^Weekend refresh/ })).toBeFocused();
  });

  test("Run names the rooms an occupancy-aware plan holds", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await settleWorkspace(gallery);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const heldRooms = [
        { roomId: "room-x", name: "Nursery", sensor: "binary_sensor.nursery" },
        { roomId: "room-y", name: "Study", sensor: "binary_sensor.study" },
      ];
      const plans = catalog.plans.map((plan) => ({ ...plan, nextRunPreview: { ...plan.nextRunPreview, heldRooms } }));
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
    });
    await expect(gallery.getByText("Held while occupied: Nursery (binary_sensor.nursery) and Study (binary_sensor.study). They stay first in line for the next run.", { exact: true })).toBeVisible();
    await expect(gallery.getByText("3 rooms · about 33 min", { exact: true })).toBeVisible();
  });

  // The Run view when ready, at the phone sheet and the inspector.
  for (const [width, height, narrow] of [[390, 844, true], [1024, 768, false]]) {
    test(`Run shows the next run's summary, due work and rooms at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent", narrow });
      await settleWorkspace(gallery);
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        const catalog = state.resources.plans.value;
        const plans = catalog.plans.map((plan) => ({ ...plan, nextRunPreview: { ...plan.nextRunPreview,
          steps: plan.nextRunPreview.steps.map((step) => ({ ...step, cadenceReasons: ["mop_due"] })) } }));
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
      });
      await expect(gallery.getByText("3 rooms · about 33 min", { exact: true })).toBeVisible();
      await expect(gallery.getByText("Mop due in Kitchen, Living room, and Office", { exact: true })).toBeVisible();
      await expect(gallery.getByRole("heading", { name: "Next run", level: 3 })).toBeVisible();
      await expect(gallery.getByText("Smart Order cleans the rooms and areas that have waited longest first, checking again each time.", { exact: true })).toBeVisible();
      // Smart Order: an unnumbered list, one setting string per row.
      // role=list covers ol and ul, so the tag carries "unnumbered".
      await expect(runList(gallery)).toHaveJSProperty("tagName", "UL");
      const rows = runList(gallery).getByRole("listitem");
      await expect(rows).toHaveText(["Kitchen Vacuum · Optimal", "Living room Vacuum · Optimal", "Office Vacuum · Optimal"]);
      await expect(rows.locator(".ms-chip.ms-num")).toHaveCount(0);
      const enabled = gallery.getByRole("switch", { name: "Plan enabled" });
      await expect(enabled).toHaveAttribute("aria-checked", "true");
      await expect(enabled).toHaveAccessibleDescription("When it's on, this plan can run from here, from automations and from Home Assistant actions.");
      await expect(gallery.getByText("Returns to the dock when finished", { exact: true })).toBeVisible();
      await expect(gallery.getByRole("button", { name: "Run plan Daily clean", exact: true })).toBeEnabled();
      await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
    });
  }

  test("Run numbers Saved order and marks each part break", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-ordered" });
    await settleWorkspace(gallery);
    await expect(runList(gallery).getByRole("listitem")).toHaveText(["1 Office Vacuum · Optimal", "2 Kitchen Vacuum · Optimal", "3 Living room Vacuum · Optimal"]);
    await expect(gallery.getByText("Smart Order cleans the rooms and areas that have waited longest first, checking again each time.")).toHaveCount(0);

    await gallery.evaluate((element) => element.setScenario("plan-run-areas"));
    await settleWorkspace(gallery);
    await expect(gallery.getByText("The robot cleans in 4 parts and may stop at the dock between parts.", { exact: true })).toBeVisible();
    await expect(gallery.getByText("Mop due in Kitchen", { exact: true })).toBeVisible();
    const rows = runList(gallery).getByRole("listitem");
    await expect(rows).toHaveText([
      "1 Kitchen Vacuum + mop · Optimal",
      "Part 2 starts here; the robot may stop at the dock first 2 Entryway Vacuum · Optimal",
      "Part 3 starts here; the robot may stop at the dock first 3 Living room Vacuum · Optimal",
      "4 Office Vacuum · Optimal",
      "Part 4 starts here; the robot may stop at the dock first 5 Under the dining table Mop",
    ]);
    await expect(runList(gallery).getByText(/^Part \d+ starts here; the robot may stop at the dock first$/)).toHaveCount(3);
  });

  test("Run lists custom areas in their place and counts them apart from rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-ordered" });
    const preview = async (steps, missionBoundaries) => gallery.evaluate((element, [steps, missionBoundaries]) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const plans = catalog.plans.map((plan) => ({ ...plan, nextRunPreview: { ...plan.nextRunPreview,
        steps, missionBoundaries } }));
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
    }, [steps, missionBoundaries]);
    const rug = { areaId: "rug", name: "Rug", cleaningMode: "mop", coverageSetting: "quick", cadenceReasons: [] };
    const kitchen = { roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] };
    const hall = { areaId: "hall", name: "Hall runner", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: [] };

    await preview([rug, kitchen, hall], [1, 2]);
    // Boundaries count every step, so each switch between a room and an area starts a part.
    await expect(runList(gallery).getByRole("listitem")).toHaveText([
      "1 Rug Mop",
      "Part 2 starts here; the robot may stop at the dock first 2 Kitchen Vacuum · Optimal",
      "Part 3 starts here; the robot may stop at the dock first 3 Hall runner Vacuum · Optimal",
    ]);
    await expect(gallery.getByText("1 room · 2 custom areas", { exact: true })).toBeVisible();
    await expect(gallery.getByText("The robot cleans in 3 parts and may stop at the dock between parts.", { exact: true })).toBeVisible();
    // A plan with custom areas runs like any other.
    await expect(gallery.getByRole("button", { name: /^Run plan/ })).toBeEnabled();

    await preview([rug], []);
    await expect(runList(gallery).getByRole("listitem")).toHaveText(["1 Rug Mop"]);
    await expect(gallery.getByText("1 custom area", { exact: true })).toBeVisible();
    await expect(gallery.getByText("0 rooms", { exact: true })).toHaveCount(0);
  });

  test("a paused plan lists its rooms and turns on from the switch", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-paused" });
    await expect(gallery.getByText("3 rooms", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "In this plan", level: 3 })).toBeVisible();
    await expect(runList(gallery).getByRole("listitem")).toHaveText(["Kitchen Vacuum · Optimal", "Living room Vacuum · Optimal", "Office Vacuum · Optimal"]);
    await expect(gallery.getByRole("switch", { name: "Plan enabled" })).toHaveAttribute("aria-checked", "false");
    await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
    await expect(gallery.locator(".problem")).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Run plan Daily clean", exact: true })).toBeDisabled();
  });

  test("a paused plan keeps its missing custom area visible until it is removed", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const plan = catalog.plans.find((candidate) => candidate.id === state.planDraft.id);
      const saved = { ...plan, enabled: false, entries: [
        { kind: "room", roomId: plan.rooms[0].roomId },
        { kind: "area", areaId: "entryway", name: "Entryway", cleaningMode: "mop", coverageSetting: "quick", smartStop: false },
        ...plan.rooms.slice(1).map((room) => ({ kind: "room", roomId: room.roomId })),
        { kind: "area", areaId: "gone", name: "Unknown area", cleaningMode: "vacuum", coverageSetting: "standard", smartStop: false },
      ] };
      const plans = catalog.plans.map((candidate) => candidate.id === saved.id ? saved : candidate);
      const planDraft = window.__galleryModule.draftForPlan(saved);
      element.replaceWorkspaceState({ ...state, planView: "run", planDraft, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
    });
    await expect(gallery.getByText("3 rooms · 2 custom areas", { exact: true })).toBeVisible();
    await expect(runList(gallery).getByRole("listitem")).toHaveText([
      "Kitchen Vacuum · Optimal", "Entryway Mop", "Living room Vacuum · Optimal", "Office Vacuum · Optimal",
      "Unknown area Vacuum · Optimal",
    ]);
    await gallery.getByRole("button", { name: /^Edit / }).click();
    // Edit keeps the saved sequence and lets the user remove a missing area.
    await gallery.locator('[data-plan-edit-group="rooms"] summary').click();
    const settings = gallery.getByRole("list", { name: "Rooms and custom areas", exact: true }).getByRole("button", { name: /^Settings for / });
    await expect(settings).toContainText(["Kitchen", "Entryway", "Living room", "Office", "Unknown area"]);
    await expect(settings.last()).toContainText("Not found · Remove it from this plan");
    await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await expect(gallery.getByRole("button", { name: /^Daily clean/ })).toContainText("3 rooms · 2 custom areas · ");
  });

  test("a room that blocks the run says Needs attention, and Review opens it in Edit", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-blocked" });
    const rows = runList(gallery).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText("Needs attention");
    await expect(gallery.getByText("Needs attention", { exact: true })).toHaveCount(1);
    await expect(gallery.locator(".problem")).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
    await expect(gallery.getByText("Can't run this plan until you reset Living room's schedule progress, which Home Assistant can't confirm.").first()).toBeVisible();
    await gallery.getByRole("button", { name: "Review Living room", exact: true }).click();
    expect(await gallery.evaluate((element) => element.getWorkspaceSnapshot().planView)).toBe("edit");
    // Edit opens with that room's settings open and focused.
    const settings = gallery.getByRole("list", { name: "Rooms", exact: true })
      .getByRole("button", { name: "Settings for Living room", exact: true });
    await expect(settings).toHaveAttribute("aria-expanded", "true");
    await expect(settings).toBeFocused();
    await expect(settings).toContainText("Needs attention");
  });

  test("a next run that can't be checked says why and offers Try again", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-legacy-oversized" });
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), planView: "run" }));
    await expect(gallery.locator(".problem")).toHaveText("Can't run this plan until it has 100 rooms or fewer.");
    const intents = await page.evaluateHandle(() => {
      const seen = [];
      document.addEventListener("matic-workspace-intent", (event) => seen.push(event.detail), true);
      return seen;
    });
    await gallery.getByRole("button", { name: "Try again", exact: true }).click();
    expect(await intents.evaluate((seen) => seen)).toContainEqual({ type: "open-workflow", workflow: "plan" });
  });

  test("the Run switch says why it is held", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await settleWorkspace(gallery);
    const enabled = gallery.getByRole("switch", { name: "Plan enabled" });
    await expect(enabled).not.toHaveAttribute("aria-disabled", "true");
    const base = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    const hint ="When it's on, this plan can run from here, from automations and from Home Assistant actions.";
    for (const [patch, reason] of [
      [{ command: "pending", pendingAction: "save-plan" }, "Waiting for Home Assistant to save the plan."],
      [{ command: "pending", pendingAction: "run-plan" }, "Waiting for Home Assistant to check the next run."],
      [{ activity: "cleaning" }, "Can't change this until the robot finishes."],
      [{ host: { connected: true, robotConnected: false } }, "Waiting for Home Assistant to reach the robot again."],
      [{ pageActive: false }, "Waiting for the map to be ready."],
    ]) {
      await gallery.evaluate((element, { value, base }) => {
        element.replaceWorkspaceState({ ...base, ...value, ...(value.host ? { host: { ...base.host, ...value.host } } : {}) });
      }, { value: patch, base });
      await expect(enabled, reason).toHaveAttribute("aria-disabled", "true");
      await expect(enabled, reason).toHaveAccessibleDescription(`${hint} ${reason}`);
      await enabled.dispatchEvent("click");
      expect(await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft.enabled), reason).toBe(true);
    }
  });

  test("Run heads the list After this run while a plan is running", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await settleWorkspace(gallery);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry: { ...state.resources.entry, planRunning: true } } });
    });
    await expect(gallery.getByRole("heading", { name: "After this run", level: 3 })).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "Next run", level: 3 })).toHaveCount(0);
  });

  test("the Run switch pauses a saved plan through Home Assistant and says so", async ({ page }) => {
    const rooms = [
      { room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [3, 0], [3, 3], [0, 3]] },
      { room_id: "hall", name: "Hall", boundary: [[3, 0], [6, 0], [6, 3], [3, 3]] },
    ];
    const planRooms = rooms.map((room) => ({ room_id: room.room_id, cleaning_mode: "vacuum", coverage_setting: "standard" }));
    const fixture = await installPanelFixture(page, {
      moduleSource: "packaged",
      initialPlanCatalog: {
        rooms,
        selected_plan: "daily",
        plans: [{
          id: "daily", name: "Daily clean", enabled: true, run_behavior: "intelligent",
          rooms: planRooms, room_order: planRooms.map((room) => room.room_id),
          return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
        }],
      },
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    await openPlanPicker(panel);
    await panel.getByRole("button", { name: /^Daily clean/ }).click();
    const enabled = panel.getByRole("switch", { name: "Plan enabled" });
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    // From the keyboard, so every engine gives the switch focus (Safari does not on a click).
    await enabled.focus();
    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
    const call = await page.evaluate(() => window.__panelFixture.serviceCalls[0]);
    expect(call).toMatchObject({ domain: "matic_robot", service: "save_plan", data: { plan_id: "daily", enabled: false } });
    await expect(panel.locator("[data-notice-slot], [data-notice-toast]").filter({ hasText: "Plan paused" }).first()).toBeVisible();
    await expect(enabled).toHaveAttribute("aria-checked", "false");
    // Focus stays on the switch after success and after failure.
    await expect(enabled).toBeFocused();
    await page.evaluate(() => window.__panelFixture.failNextService("save_plan"));
    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(2);
    await expect(enabled).toHaveAttribute("aria-checked", "false");
    await expect(enabled).toBeFocused();
  });

  test("Run's summary uses the one-room forms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await settleWorkspace(gallery);
    const oneRoom = (seconds) => gallery.evaluate((element, seconds) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const plans = catalog.plans.map((plan) => ({ ...plan, rooms: plan.rooms.slice(0, 1), roomOrder: plan.roomOrder.slice(0, 1),
        nextRunEstimateSeconds: seconds, nextRunPreview: { ...plan.nextRunPreview, steps: plan.nextRunPreview.steps.slice(0, 1) } }));
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
    }, seconds);
    await oneRoom(1_980);
    await expect(gallery.locator(".summary")).toHaveText("1 room · about 33 min");
    await oneRoom(3_600);
    await expect(gallery.locator(".summary")).toHaveText("1 room · about 1 hr");
    await oneRoom(3_900);
    await expect(gallery.locator(".summary")).toHaveText("1 room · about 1 hr and 5 min");
    await oneRoom(176_400);
    await expect(gallery.locator(".summary")).toHaveText("1 room · about 2 days and 1 hr");
    await oneRoom(31);
    await expect(gallery.locator(".summary")).toHaveText("1 room · about 1 min");
    await oneRoom(null);
    await expect(gallery.locator(".summary")).toHaveText("1 room");
  });

  test("a next run with no usable preview asks to retry it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await settleWorkspace(gallery);
    for (const preview of [null, { previewToken: "not-a-token" }]) {
      await gallery.evaluate((element, preview) => {
        const state = element.getWorkspaceSnapshot();
        const catalog = state.resources.plans.value;
        const plans = catalog.plans.map((plan) => ({ ...plan, nextRunPreview: preview && { ...plan.nextRunPreview, ...preview } }));
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...catalog, plans } } } });
      }, preview);
      await expect(gallery.locator(".problem")).toHaveText("Can't run this plan until you retry its next-run preview.");
      await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    }
  });

  test("an area-blocked Run explains the affected area and opens Your areas", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-areas" });
    await settleWorkspace(gallery);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      const plans = catalog.plans.map((plan) => ({ ...plan,
        nextRunPreview: { ...plan.nextRunPreview, blocker: "area_map_changed", steps: [] },
      }));
      const areas = state.resources.areas.value.areas.map((area) => ({ ...area,
        status: area.id === "entryway" ? "review" : area.status,
        canRebind: area.id === "entryway" ? true : area.canRebind,
      }));
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        plans: { ...state.resources.plans, value: { ...catalog, plans } },
        areas: { ...state.resources.areas, value: { ...state.resources.areas.value, areas } },
      } });
    });
    const affected = gallery.getByRole("listitem").filter({ hasText: "Entryway" });
    await expect(affected).toContainText("Map changed · Check it before cleaning");
    await expect(gallery.getByRole("button", { name: "Run plan Daily clean", exact: true })).toBeDisabled();
    await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
    const blockedState = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    for (const phase of ["paused", "saving"]) {
      await gallery.evaluate((element, { state, phase }) => element.replaceWorkspaceState({
        ...state,
        planDraft: { ...state.planDraft, enabled: phase !== "paused" },
        command: phase === "saving" ? "pending" : "idle",
        pendingAction: phase === "saving" ? "save-plan" : null,
      }), { state: blockedState, phase });
      await expect(gallery.getByRole("listitem").locator(".problem"), phase).toHaveCount(0);
    }
    await gallery.evaluate((element, state) => element.replaceWorkspaceState(state), blockedState);
    await expect(affected).toContainText("Map changed · Check it before cleaning");
    await gallery.getByRole("button", { name: "Your areas", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areas");
  });

  test("turning a paused plan on shows no problem while it saves, then retries the stale preview", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-run-paused" });
    await settleWorkspace(gallery);
    const base = await gallery.evaluate((element) => element.getWorkspaceSnapshot());
    await gallery.evaluate((element, base) => element.replaceWorkspaceState({ ...base, command: "pending", pendingAction: "save-plan",
      planDraft: { ...base.planDraft, enabled: true } }), base);
    await expect(gallery.getByRole("switch", { name: "Plan enabled" })).toHaveAttribute("aria-checked", "true");
    await expect(gallery.locator(".problem")).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
    await expect(gallery.getByText("Can't run this plan until you turn it on.")).toHaveCount(0);
    // The save is done but the preview still says paused: it is stale, so it is retried.
    await gallery.evaluate((element, base) => element.replaceWorkspaceState({ ...base, planDraft: { ...base.planDraft, enabled: true } }), base);
    await expect(gallery.locator(".problem")).toHaveText("Can't run this plan until you retry its next-run preview.");
  });

  test("delete dialogs use a generic title, the bare verb and the saved name", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    const savedPlan = await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        planDraft: { ...state.planDraft, name: "Unsaved rename", dirty: true },
        dialog: "confirmDeletePlan",
      });
      return state.resources.plans.value.plans.find((plan) => plan.id === state.planDraft.id).name;
    });
    const planDialog = gallery.getByRole("dialog", { name: "Delete plan?" });
    await expect(planDialog).toContainText(`Automations that run "${savedPlan}" will stop working, and the robot won't move.`);
    await expect(planDialog).not.toContainText("Unsaved rename");
    await expect(planDialog.getByRole("button", { name: "Delete", exact: true })).toBeVisible();

    await page.evaluate((tag) => document.querySelector(tag).setScenario("area-review-rebind"), GALLERY_TAG);
    const savedArea = await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        areaDraft: { ...state.areaDraft, name: "Unsaved area name", dirty: true },
        dialog: "confirmDeleteArea",
      });
      return state.resources.areas.value.areas.find((area) => area.id === state.areaDraft.id).name;
    });
    const areaDialog = gallery.getByRole("dialog", { name: "Delete area?" });
    await expect(areaDialog).toContainText(`Automations that clean "${savedArea}" will stop working, and the robot won't move.`);
    await expect(areaDialog).not.toContainText("Unsaved area name");
    await expect(areaDialog.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
  });

  // The backend promotes the first remaining item in saved order, paused or
  // not, or none (plans.py:2623-2624, 2159-2160); the dialog says which.
  const openDelete = (gallery, { kind, id, selected, order }) => gallery.evaluate((element, request) => {
    const state = element.getWorkspaceSnapshot();
    const plan = request.kind === "plan";
    const resource = plan ? state.resources.plans : state.resources.areas;
    const scenario = window.__galleryModule.createGalleryState(plan ? "plans" : "area-review-rebind").resources;
    const pool = plan ? scenario.plans.value.plans : scenario.areas.value.areas;
    const extra = (itemId) => ({ ...pool[0], id: itemId, name: itemId[0].toUpperCase() + itemId.slice(1) });
    const items = request.order.map((itemId) => pool.find((item) => item.id === itemId) ?? extra(itemId));
    const name = items.find((item) => item.id === request.id).name;
    const value = { ...resource.value, [plan ? "plans" : "areas"]: items, [plan ? "selectedPlan" : "selectedArea"]: request.selected };
    element.replaceWorkspaceState({
      ...state,
      resources: { ...state.resources, [plan ? "plans" : "areas"]: { ...resource, value } },
      ...(plan
        ? { planDraft: { ...state.planDraft, id: request.id, name }, selection: { ...state.selection, planId: request.id } }
        : { areaDraft: { ...state.areaDraft, id: request.id, name }, selection: { ...state.selection, areaId: request.id } }),
      dialog: plan ? "confirmDeletePlan" : "confirmDeleteArea",
    });
  }, { kind, id, selected, order });

  test("deleting the default plan says which plan becomes the default", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    const dialog = gallery.getByRole("dialog", { name: "Delete plan?" });
    for (const [id, order, expected] of [
      ["weekend", ["daily", "weekend", "guest"], "Daily clean becomes your default plan."],
      ["daily", ["daily", "guest", "weekend"], "Guest prep becomes your default plan."],
      ["daily", ["daily"], "You'll have no default plan."],
    ]) {
      await openDelete(gallery, { kind: "plan", id, selected: id, order });
      await expect(dialog, `deleting default ${id} of ${order}`).toContainText(expected);
    }
    await openDelete(gallery, { kind: "plan", id: "weekend", selected: "daily", order: ["daily", "weekend"] });
    await expect(dialog).toContainText("Automations that run \"Weekend refresh\" will stop working, and the robot won't move.");
    await expect(dialog, "a plan that is not the default changes no default").not.toContainText("default plan");
  });

  test("deleting the selected custom area says which area becomes selected", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const dialog = gallery.getByRole("dialog", { name: "Delete area?" });
    for (const [id, order, expected] of [
      ["entryway", ["porch", "entryway", "desk"], "Porch becomes the selected custom area."],
      ["porch", ["entryway", "desk", "porch"], "Entryway becomes the selected custom area."],
      ["entryway", ["entryway"], "No custom area will be selected."],
    ]) {
      await openDelete(gallery, { kind: "area", id, selected: id, order });
      await expect(dialog, `deleting selected ${id} of ${order}`).toContainText(expected);
    }
    await openDelete(gallery, { kind: "area", id: "entryway", selected: "porch", order: ["porch", "entryway"] });
    await expect(dialog).toContainText("Automations that clean \"Entryway\" will stop working, and the robot won't move.");
    await expect(dialog, "an area that is not selected changes no selection").not.toContainText("custom area");
  });

  test("area review holds its controls while a command runs, so Delete can't seem to run", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const remove = gallery.getByRole("button", { name: "Delete", exact: true });
    const name = gallery.getByRole("textbox", { name: "Area name" });
    await expect(remove).toBeEnabled();
    await expect(name).toBeEditable();
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "pending" }));
    // Held with a reason: focusable, described, inert.
    await expect(remove).toHaveAttribute("aria-disabled", "true");
    await expect(name).toHaveAttribute("aria-disabled", "true");
    await expect(name).toHaveAttribute("readonly", "");
    await remove.click({ force: true });
    await expect(gallery.getByRole("dialog")).toHaveCount(0);
    expect(await gallery.evaluate((element) => element.getWorkspaceSnapshot().dialog)).toBeNull();
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "idle" }));
    await expect(remove).not.toHaveAttribute("aria-disabled", "true");
  });

  test("Delete shows and its dialog stands only while the catalog holds the saved item", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const unresolved = (patch) => gallery.evaluate((element, { patch: kind }) => {
      const state = element.getWorkspaceSnapshot();
      const resources = kind === "area-loading"
        ? { ...state.resources, areas: { status: "loading", value: null, problem: null } }
        : { ...state.resources, plans: { ...state.resources.plans, value: { ...state.resources.plans.value, plans: [] } } };
      element.replaceWorkspaceState({ ...state, resources, ...(kind === "plan-gone" ? { planDraft: { ...state.planDraft, dirty: true } } : {}) });
      const dialog = kind === "area-loading" ? "confirmDeleteArea" : "confirmDeletePlan";
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), dialog });
      return element.getWorkspaceSnapshot().dialog;
    }, { patch });

    await expect(gallery.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
    expect(await unresolved("area-loading"), "a delete dialog for an area the catalog has not loaded").toBeNull();
    await expect(gallery.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
    await expect(gallery.getByRole("dialog")).toHaveCount(0);

    await page.evaluate((tag) => document.querySelector(tag).setScenario("plan-saved-intelligent"), GALLERY_TAG);
    // Delete lives in Edit's More actions; Run has none.
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    await expect(gallery.getByRole("button", { name: "More actions", exact: true })).toBeVisible();
    expect(await unresolved("plan-gone"), "a delete dialog for a plan deleted elsewhere").toBeNull();
    await expect(gallery.getByRole("button", { name: "More actions", exact: true })).toHaveCount(0);
    await expect(gallery.getByRole("dialog")).toHaveCount(0);
  });

  test("a room settings check that fails says so and offers Try again", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms" });
    // The gallery always admits a synthetic preview, so the failed check is
    // rendered by handing the Rooms view that state directly. The view loads
    // lazily, so wait for its rows before writing its state.
    const rows = gallery.getByRole("list", { name: "Rooms to clean" });
    await expect(rows).toBeVisible();
    await rows.evaluate((list, state) => {
      list.getRootNode().host.state = { ...state, manualRoomPreview: { status: "error", value: null, problem: "request-failed" } };
    }, await gallery.evaluate((element) => element.getWorkspaceSnapshot()));
    // The failed check is one line above the rows with
    // its Try again button.
    const problem = gallery.locator(".check-lines .line", { hasText: "room settings" });
    await expect(problem).toContainText("Home Assistant couldn't check the room settings.");
    await expect(problem.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  });
});
