import { expect, test } from "@playwright/test";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { openSavedMaps, spaceTab } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadGallery, panelOf, patchState, snapshot } from "./map_studio_v4_gallery.mjs";
import { chooseRooms, focusedText, roomsGroup } from "./map_studio_v4_home_fixture.mjs";

const recordActions = (page) => page.evaluate((tag) => {
  const element = document.querySelector(tag);
  element.__actions = [];
  element.addEventListener("matic-workspace-action", (event) => element.__actions.push(event.detail));
}, GALLERY_TAG);

const actions = (page) => page.evaluate((tag) => document.querySelector(tag).__actions, GALLERY_TAG);

test.describe("plan origin", () => {
  test("Back from Run names and reaches the origin", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await patchState(gallery, { planOrigin: "home" });
    const toHome = gallery.getByRole("button", { name: "Back to Home" });
    await expect(toHome).toBeVisible();
    await expect(toHome).toContainText("Home");
    await toHome.click();
    expect((await snapshot(page)).workflow).toBe("none");

    await patchState(gallery, { workflow: "plan", planView: "run", planOrigin: "plans" });
    const toPlans = gallery.getByRole("button", { name: "Back to Plans" });
    await expect(toPlans).toBeVisible();
    await expect(toPlans).toContainText("Plans");
    await toPlans.click();
    expect((await snapshot(page)).workflow).toBe("plans");
  });
});

test.describe("room daily limits", () => {
  test("shows a room's cap and dispatches the selected cap from its settings disclosure", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const catalog = state.resources.plans.value;
      element.replaceWorkspaceState({
        ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: {
          ...catalog,
          rooms: catalog.rooms.map((room) => room.roomId === "room-a"
            ? { ...room, dailyLimit: { limit: 3, completedToday: 1, reached: false } }
            : room),
        } } },
      });
      // The gallery handles this event on its shell and stops it there. Listen
      // on that host instead of an ancestor so the assertion sees the intent.
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      shell.addEventListener("matic-workspace-intent", (event) => {
        if (event.detail.type === "set-room-daily-limit") window.__dailyLimitIntent = event.detail;
      }, { capture: true });
    });
    await expect(roomsGroup(gallery).getByText("1 of 3 completed today")).toBeVisible();
    await gallery.locator('[data-room-disclosure="room-a"]').click();
    const cap = gallery.getByRole("combobox", { name: "Daily clean limit for Kitchen" });
    await expect(cap).toHaveValue("3");
    await cap.selectOption("2");
    await expect.poll(() => page.evaluate(() => window.__dailyLimitIntent)).toEqual({
      type: "set-room-daily-limit", roomId: "room-a", limit: 2,
    });
  });

  test("reports held rooms from the admitted manual preview without losing the selection", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready" });
    await gallery.evaluate((element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      for (const roomId of ["room-a", "room-c", "room-d"]) shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "toggle-room", roomId }, bubbles: true, composed: true,
      }));
    });
    // Let the gallery finish normalizing and publishing the admitted preview
    // before replacing the authoritative catalog fixture below.
    await expect.poll(async () => (await snapshot(page)).selection.roomIds).toEqual(["room-b"]);
    await gallery.evaluate((element) => {
      const { withGalleryRoomPreview } = window.__galleryModule;
      const state = element.getWorkspaceSnapshot();
      const catalogState = {
        ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: {
          ...state.resources.plans.value,
          rooms: state.resources.plans.value.rooms.map((room) => room.roomId === "room-b"
            ? { ...room, dailyLimit: { limit: 2, completedToday: 2, reached: true } }
            : room),
        } } },
      };
      element.replaceWorkspaceState(withGalleryRoomPreview(catalogState));
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(roomsGroup(gallery).getByText("Daily limit reached · 2 of 2 completed today")).toBeVisible();
    await expect(panelOf(gallery).getByText("Held by daily clean limits: Living room: 2 of 2 completed today. Change a room limit or refresh room details. Home Assistant keeps each room on hold until it can match the room on the map and confirm today's clean count.")).toBeVisible();
    expect((await snapshot(page)).selection.roomIds).toEqual(["room-b"]);
  });
});

test.describe("no robot", () => {
  for (const narrow of [true, false]) {
    test(`the primary action is a link to the integration page (narrow: ${narrow})`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "empty", narrow });
      const link = gallery.locator(".action-bar").getByRole("link", { name: "Open integration" });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", "/config/integrations/integration/matic_robot");
      await expect(link).toHaveClass(/ms-btn--primary/);
      await expect(gallery.getByRole("link", { name: "Open integration" })).toHaveCount(1);
      await expect(gallery.locator(".action-bar button")).toHaveCount(0);
      await recordActions(page);
      await link.evaluate((element) => element.addEventListener("click", (event) => event.preventDefault()));
      await link.click();
      expect(await actions(page)).toEqual([]);
    });
  }
});

const homeReason = (gallery) => gallery.locator("#home-reason");

// Home's Clean bar (home-clean-bar spec). Pinned shortcuts sit in their own
// Shortcuts section under it; Plans, Activity and robot settings are the
// tabs' and the robot name's.
const cleanBar = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button");

const cleanEverything = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: "Clean everything", exact: true });

const shortcutsGroup = (gallery) => gallery.getByRole("group", { name: "Shortcuts" });

// Every control on home that starts a clean: the Clean bar, then shortcuts.
const homeCards = (gallery) => panelOf(gallery).locator('.clean-bar button, .quick-actions button[data-launcher^="run:"]');

const home = (gallery) => gallery.getByRole("heading", { name: "Home", level: 2 });

const LOCATING = "Waiting for the robot to confirm which floor it is on.";

const BUSY = "You can start a new clean when it's done.";

test.describe("home by state", () => {
  for (const narrow of [true, false]) {
    test(`ready: Home's heading for assistive technology, the Clean bar, the shortcut and no idle action bar (narrow: ${narrow})${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await expect(home(gallery)).toHaveClass(/ms-sr-only/);
      await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
      const group = gallery.getByRole("group", { name: "Ways to clean" });
      // The Clean bar first, then the default plan pinned as a one-tap
      // shortcut in its own section.
      await expect(cleanBar(gallery)).toHaveCount(3);
      await expect(cleanBar(gallery).nth(0)).toHaveText("Clean everything");
      await expect(cleanBar(gallery).nth(1)).toHaveText("Choose rooms");
      await expect(cleanBar(gallery).nth(2)).toHaveAccessibleName("Repeat");
      await expect(shortcutsGroup(gallery).locator(".shortcut")).toHaveCount(1);
      await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName(/^Daily clean/);
      await expect(planCard(gallery).getByRole("button", { name: "Run Daily clean" })).toBeVisible();
      expect(await group.evaluate((element, other) => !!(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), await shortcutsGroup(gallery).elementHandle())).toBe(true);
      for (const name of ["Your plans", "Clean custom area", "Cleaning history", "Map history", "Map details"]) {
        await expect(panelOf(gallery).getByRole("button", { name: new RegExp(`^${name}`) })).toHaveCount(0);
      }
      await expect(panelOf(gallery).locator(".action-bar")).toHaveCount(0);
      await expect(gallery.getByRole("heading", { name: "Map tools" })).toHaveCount(0);
      await expect(panelOf(gallery).getByRole("group", { name: "Map display" })).toHaveCount(0);
      await expect(panelOf(gallery).locator("h3")).toHaveText(["Shortcuts"]);
    });
  }

  test("ready without named rooms holds the Clean bar and says why once (H2)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      element.replaceWorkspaceState({
        ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...plans, rooms: [], plans: [], selectedPlan: null } } },
      });
    });
    const reason = "Can't clean rooms until you name them in the Matic app.";
    await expect(homeReason(gallery)).toHaveText(reason);
    for (const button of [cleanEverything(gallery), chooseRooms(gallery)]) {
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toHaveAccessibleDescription(reason);
    }
    await expect(gallery.getByRole("button", { name: "Repeat", exact: true })).toBeEnabled();
    // No plans, so no shortcut, and the Plans tab stays live.
    await expect(homeCards(gallery)).toHaveCount(3);
    await spaceTab(gallery, "Plans").click();
    expect((await snapshot(page)).workflow).toBe("plans");
    await spaceTab(gallery, "Home").click();
    await expect(homeReason(gallery)).toHaveText(reason);
  });

  test("locating keeps the heading and demotes every card with one shared reason (H3)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "transition" });
    await expect(home(gallery)).toBeAttached();
    await expect(homeReason(gallery)).toHaveText(LOCATING);
    await expect(homeCards(gallery)).toHaveCount(4);
    for (const card of await homeCards(gallery).all()) {
      await expect(card).toHaveAttribute("aria-disabled", "true");
      await expect(card).toHaveAccessibleDescription(new RegExp(LOCATING));
      await expect(card).not.toContainText(LOCATING);
    }
    await chooseRooms(gallery).dispatchEvent("click");
    expect((await snapshot(page)).workflow).toBe("none");
    await expect(spaceTab(gallery, "Activity")).not.toHaveAttribute("aria-disabled", "true");
  });

  for (const scenario of ["cleaning", "cleaning-between-rooms", "returning", "recharging", "starting-command", "stopping-command", "task-in-progress"]) {
    test(`${scenario} is busy: one line, demoted cards, the tabs live (H4)`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(homeReason(gallery)).toHaveText(BUSY);
      await expect(homeCards(gallery)).toHaveCount(4);
      for (const card of await homeCards(gallery).all()) {
        await expect(card).toHaveAttribute("aria-disabled", "true");
        await expect(card).toHaveAccessibleDescription(new RegExp(BUSY));
      }
      await expect(spaceTab(gallery, "Activity")).not.toHaveAttribute("aria-disabled", "true");
      if (scenario === "starting-command") {
        await expect(gallery.getByRole("button", { name: "Stop cleaning" })).toBeVisible();
        await expect(gallery.getByRole("button", { name: "Stop cleaning" })).toBeEnabled();
      }
    });
  }

  test("a busy robot puts Stop in the Now bar on a phone and on a desk", async ({ page }) => {
    const now = (gallery) => gallery.getByRole("region", { name: "Robot status and action" });
    const narrow = await loadGallery(page, { scenario: "cleaning", narrow: true });
    await expect(now(narrow).getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expect(narrow.locator(".action-bar").getByRole("button", { name: "Stop cleaning" })).toHaveCount(0);
    const wide = await loadGallery(page, { scenario: "cleaning", viewport: { width: 1024, height: 768 } });
    await expect(now(wide).getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expect(panelOf(wide).locator(".action-bar")).toHaveCount(0);
  });

  test("paused says how to get back to a new clean (H5)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "paused" });
    await expect(homeReason(gallery)).toHaveText("Resume or stop this clean before starting a new one.");
    await expect(gallery.getByRole("region", { name: "Robot status and action" }).getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await expect(planRun(gallery)).toHaveAttribute("aria-disabled", "true");
  });

  // Map details has one way in, robot settings, so a problem shows only its line.
  test("a robot problem replaces the cards with its line (H7)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "problem" });
    await expect(home(gallery)).toBeAttached();
    await expect(panelOf(gallery).locator(".panel-description")).toHaveText("The robot reported a problem. Check it in the Matic app, then start a new clean.");
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    await expect(panelOf(gallery).locator("h3")).toHaveCount(0);
    await expect(panelOf(gallery).getByRole("button", { name: /diagnostics/i })).toHaveCount(0);
  });

  for (const scenario of ["map-unavailable", "unsupported"]) {
    test(`${scenario}: the map reason, Try again and demoted cards (H8)`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(homeReason(gallery)).toHaveText("Home Assistant can't show the map right now, so cleaning can't start.");
      await expect(homeCards(gallery)).toHaveCount(4);
      for (const card of await homeCards(gallery).all()) {
        await expect(card).toHaveAttribute("aria-disabled", "true");
        await expect(card).toHaveAccessibleDescription(new RegExp("Home Assistant can't show the map right now, so cleaning can't start."));
      }
      await expect(chooseRooms(gallery)).toHaveAttribute("aria-disabled", "true");
      await recordActions(page);
      await panelOf(gallery).getByRole("button", { name: "Try again", exact: true }).click();
      expect(await actions(page)).toEqual([{ id: "recheck-status" }]);
    });
  }

  test("a limited map keeps its line and Try again under the heading", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "map-limited" });
    await expect(homeReason(gallery)).toHaveText("Home Assistant can show this map but can't confirm it well enough to start cleaning.");
    await expect(panelOf(gallery).getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(chooseRooms(gallery)).toHaveAttribute("aria-disabled", "true");
    await expect(chooseRooms(gallery)).toHaveAccessibleDescription(/can't confirm it well enough/);
  });

  test("robot offline hides the Clean bar and keeps the tabs", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "robot-offline" });
    await expect(panelOf(gallery).locator(".panel-description")).toHaveText("Showing the last known map. Cleaning comes back when the robot reconnects.");
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    await expect(spaceTab(gallery, "Plans")).toBeVisible();
  });

  for (const kind of ["reconnecting", "offline", "read-only"]) {
    test(`${kind} retains the map and view controls, holds or hides cleaning, then recovers`, async ({ page }) => {
      const gallery = await loadGallery(page);
      await recordActions(page);
      await gallery.evaluate((element, kind) => {
        const state = element.getWorkspaceSnapshot();
        element.__beforeRecovery = state;
        element.replaceWorkspaceState({ ...state,
          host: { ...state.host, connected: kind !== "reconnecting", robotConnected: kind !== "offline" },
          coherence: "verifying",
          floor: { ...state.floor, readOnly: true },
          map: { ...state.map, exactPose: false },
          notice: kind === "read-only" ? { tone: "warning", key: "v4_notice_saved_map", fallback: "Showing the saved map." } : null,
        });
      }, kind);
      const choices = cleanBar(gallery);
      // No connection or no robot hides the Clean bar; a read-only map holds it.
      await expect(choices).toHaveCount(kind === "read-only" ? 3 : 0);
      for (const choice of await choices.all()) {
        await expect(choice).toHaveAttribute("aria-disabled", "true");
        await choice.click({ force: true });
      }
      expect(await actions(page)).toEqual([]);
      expect((await snapshot(page)).workflow).toBe("none");
      const map = gallery.locator("matic-map-canvas-v4");
      await expect(map.locator(".scene-window")).toBeVisible();
      await expect(map.locator(".map-message")).toHaveCount(0);
      await expect(map.getByRole("button", { name: "View", exact: true })).toBeVisible();
      await expect(map.getByRole("button", { name: "Layers", exact: true })).toBeVisible();
      await map.getByRole("button", { name: "View", exact: true }).click();
      await expect(map.getByRole("button", { name: "Fit map", exact: true })).toBeVisible();
      await expect(map.getByRole("button", { name: "Map controls", exact: true })).toBeVisible();
      await map.getByRole("button", { name: "2D rooms", exact: true }).click();
      expect((await snapshot(page)).view).toBe("top");
      expect(await actions(page)).toEqual([]);
      await gallery.evaluate(element => element.replaceWorkspaceState(element.__beforeRecovery));
      await expect(choices).toHaveCount(3);
      for (const choice of await choices.all()) await expect(choice).not.toHaveAttribute("aria-disabled", "true");
      await expect(homeReason(gallery)).toHaveCount(0);
    });
  }

  test("reconnecting without a retained map keeps the cold-start explanation", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ha-offline" });
    const state = await snapshot(page);
    await patchState(gallery, { map: { ...state.map, available: false } });
    await expect(panelOf(gallery).locator(".panel-description")).toHaveText("Waiting for Home Assistant to reconnect.");
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    await expect(gallery.locator(".map-message")).toHaveText("Reconnecting");
  });

  for (const [scenario, body] of [
    ["access", "Ask a Home Assistant administrator to open this map."],
    ["empty", "Check the Matic (Unofficial) integration, or add it if you haven't set up a robot."],
  ]) {
    test(`${scenario} states the problem once, with no cards and no spaces (H10, H11)`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(panelOf(gallery).locator(".panel-description")).toHaveText(body);
      await expect(panelOf(gallery).locator("h3")).toHaveCount(0);
      await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
      await expect(gallery.getByRole("tablist", { name: "Spaces" })).toHaveCount(0);
      await expect(panelOf(gallery).locator(".host-state")).toHaveCount(0);
    });
  }

  test("an unavailable robot selection states it once and offers the switcher (H11) @household", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "multi-robot" });
    await patchState(gallery, { robots: [{ entryId: "synthetic-entry-two", label: "Second robot" }] });
    await expect(gallery.locator(".robot-name")).toHaveAccessibleName("Settings Selected robot unavailable");
    await expect(panelOf(gallery).locator(".panel-description")).toHaveText("Choose another robot to open its map.");
    await expect(panelOf(gallery).locator("h3")).toHaveCount(0);
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    await panelOf(gallery).getByRole("button", { name: "Choose robot", exact: true }).click();
    await expect(gallery.getByRole("combobox", { name: "Robot", exact: true })).toBeVisible();
  });

  test("a read-only map with no live map to show keeps its line and no cards", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    const { floor, map } = await snapshot(page);
    await patchState(gallery, { floor: { ...floor, readOnly: true }, map: { ...map, available: false } });
    await expect(homeReason(gallery)).toHaveText("Cleaning becomes available automatically when the live map is ready.");
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
  });

  test("a live read-only map keeps Smart Stop understandable and reachable", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, dataMode: "live", activity: "cleaning",
        floor: { ...state.floor, readOnly: true },
        smartStop: { runId: "run-123", target: "Master Bedroom", kind: "room", phase: "finishing_room" } });
    });
    await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
    await expect(gallery.locator('[data-launcher="rooms"]')).toHaveAccessibleDescription("Cleaning is unavailable while the map is read only.");
    await expect(gallery.getByText("Finishing Master Bedroom, then returning to the dock.", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Stop now & dock", exact: true })).toBeEnabled();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, activity: "paused" });
    });
    await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
    await expect(gallery.getByText("Resume to finish this clean, or stop now and dock.", { exact: true })).toBeVisible();
  });

  // MS-HOME-01 / MS-STATUS-02: a notice is visible on home, under the heading,
  // in every layout; at peek it toasts.
  for (const scenario of ["ready", "cleaning"]) {
    test(`${scenario}: a notice shows under the home heading at 390 and 1024`, async ({ page }) => {
      const notice = { tone: "error", key: "v4_notice_stop_unconfirmed", fallback: "Home Assistant couldn't confirm the stop." };
      for (const narrow of [false, true]) {
        const gallery = await loadGallery(page, { scenario, narrow });
        await page.evaluate(({ tag, detail }) => {
          const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
          shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
        }, { tag: GALLERY_TAG, detail: { type: "set-notice", notice } });
        const slot = gallery.locator("[data-notice-slot]");
        await expect(slot).toBeVisible();
        await expect(slot).toContainText(notice.fallback);
        await expect(slot).not.toHaveAttribute("role", /.+/);
        await expect(slot).not.toHaveAttribute("aria-live", /.+/);
        const heading = gallery.locator(".panel-heading");
        await expect(slot).toHaveJSProperty("previousElementSibling.className", await heading.evaluate((element) => element.className));
        if (narrow) {
          await panelOf(gallery).getByRole("button", { name: "Collapse panel", exact: true }).click();
          await expect(panelOf(gallery)).toHaveAttribute("data-detent", "peek");
          await page.evaluate(({ tag, detail }) => {
            const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
            shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
          }, { tag: GALLERY_TAG, detail: { type: "set-notice", notice: { ...notice, fallback: "Again at peek" } } });
          const toast = gallery.getByRole("region", { name: "Notifications" });
          await expect(toast).toBeVisible();
          await expect(toast).toContainText("Again at peek");
        }
      }
    });
  }

  test("forced colors draw a held Clean bar button in GrayText with a border", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const gallery = await loadGallery(page, { scenario: "transition" });
    const probe = await page.evaluate(() => {
      const element = document.createElement("span");
      element.style.color = "GrayText";
      document.body.append(element);
      return getComputedStyle(element).color;
    });
    await expect(chooseRooms(gallery)).toHaveAttribute("aria-disabled", "true");
    expect(await chooseRooms(gallery).evaluate((element) => getComputedStyle(element).color)).toBe(probe);
    const border = await chooseRooms(gallery).evaluate((element) => getComputedStyle(element).borderTopStyle);
    expect(border).not.toBe("none");
  });
});

const planCard = (gallery) => shortcutsGroup(gallery).locator(".shortcut").first();

const planRun = (gallery) => planCard(gallery).getByRole("button", { name: "Run Daily clean" });

test.describe("the plan card", () => {
  test("names the default plan with the picker's lines", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName("Daily clean");
    await expect(planCard(gallery).locator(".shortcut-open strong bdi")).toHaveText("Daily clean");
    await expect(planCard(gallery).locator(".line")).toHaveCount(0);
  });

  // Every due line shows in full (no clamp).
  test("shows due work below, every line in full, all of it in the name", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-due" });
    const lines = planCard(gallery).locator(".line");
    await expect(lines).toHaveText(["Mop due in Kitchen and Living room", "Heavy duty vacuum due in Living room"]);
    await expect(lines.first().locator("svg")).toHaveCount(1);
    expect(await planCard(gallery).locator(".card-lines").evaluate((element) => getComputedStyle(element).webkitLineClamp)).toBe("none");
    await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName("Daily clean");
  });

  // A shortcut that can't run gives Run plan's own reason.
  test("shows a blocked plan's one line with the warning glyph", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-blocked" });
    const line = planCard(gallery).locator(".line");
    await expect(line).toHaveText([/^Can't run this plan until/]);
    await expect(line).toHaveAttribute("data-tone", "warning");
    await expect(line.locator("svg")).toHaveCount(1);
    await expect(planRun(gallery)).toHaveAttribute("aria-disabled", "true");
    await expect(planRun(gallery)).toHaveAccessibleDescription(/^Can't run this plan until/);
  });

  test("shows a paused plan's chip, no due work and why it can't run", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-paused" });
    await expect(planCard(gallery).locator(".ms-chip")).toHaveText("Paused");
    await expect(planCard(gallery).locator(".line")).toHaveText(["Can't run this plan until you turn it on."]);
    await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName("Daily clean");
    await expect(planRun(gallery)).toHaveAccessibleDescription("Can't run this plan until you turn it on.");
  });

  test("a shortcut held on Run comes back to the shortcut by Back and by Escape", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await planCard(gallery).locator(".shortcut-open").click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "run", planOrigin: "home" });
    await gallery.getByRole("button", { name: "Back to Home" }).click();
    expect((await snapshot(page)).workflow).toBe("none");
    await expect.poll(() => focusedText(page)).toMatch(/^button Daily clean/);

    await page.keyboard.press("Enter");
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "run", planOrigin: "home" });
    await page.keyboard.press("Escape");
    expect((await snapshot(page)).workflow).toBe("none");
    await expect.poll(() => focusedText(page)).toMatch(/^button Daily clean/);
  });

  // The installed panel routes a shortcut's select-plan and Run plan through
  // EffectController (Codex, #254): the run goes out once, and a rejection
  // lands back on home with its notice and the shortcut focused.
  test("the installed panel runs a shortcut once and a rejection returns home to it with its notice", async ({ page }) => {
    const rooms = ["kitchen", "hall"].map((id, index) => ({
      room_id: id, name: id === "kitchen" ? "Kitchen" : "Hall",
      boundary: [[index * 6, 0], [index * 6 + 6, 0], [index * 6 + 6, 5], [index * 6, 5]],
    }));
    const planRooms = rooms.map((room) => ({ room_id: room.room_id, cleaning_mode: "vacuum", coverage_setting: "standard" }));
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialPlanCatalog: {
      rooms, selected_plan: "daily",
      plans: [{
        id: "daily", name: "Daily", enabled: true, run_behavior: "ordered", rooms: planRooms,
        room_order: planRooms.map((room) => room.room_id), return_to_base: true,
        finish_current_room: false, finish_current_room_threshold: 50,
        next_run_preview: {
          preview_token: "e".repeat(64),
          entries: rooms.map((room) => ({ kind: "room", room_id: room.room_id, name: room.name, cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] })),
          mission_boundaries: [],
          blocker: null,
        },
      }],
    }, userData: { "matic_robot_home_shortcuts.synthetic-entry": { pins: [{ kind: "plan", id: "daily" }] } } });
    const panel = page.locator(fixture.panelTag);
    const state = () => page.evaluate((tag) => {
      const { workflow, planView, planOrigin } = document.querySelector(tag).getWorkspaceSnapshot();
      return { workflow, planView, planOrigin };
    }, fixture.panelTag);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const run = panel.locator('.shortcut button[data-launcher="run:plan:daily"]');
    await expect(run).toHaveAccessibleName(/^Run Daily/);
    await expect(run).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await page.evaluate(() => window.__panelFixture.failNextService("run_selected_plan", {
      translation_domain: "matic_robot",
      translation_key: "coverage_native_session_active",
    }));
    await run.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service))).toEqual(["run_selected_plan"]);
    await expect.poll(state).toMatchObject({ workflow: "none" });
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().notice?.key, fixture.panelTag)).toBe("v4_notice_coverage_robot_busy");
    await expect.poll(() => focusedText(page)).toMatch(/^button Run Daily/);
  });

  test("a plan shortcut retired by switching plans cannot start after its catalog read", async ({ page }) => {
    const rooms = [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }];
    const plan = (id, name) => ({
      id, name, enabled: true, run_behavior: "ordered",
      rooms: [{ room_id: "kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
      room_order: ["kitchen"], return_to_base: true, finish_current_room: false,
      finish_current_room_threshold: 50,
      next_run_preview: {
        preview_token: "e".repeat(64),
        entries: [{ kind: "room", room_id: "kitchen", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
        mission_boundaries: [], blocker: null,
      },
    });
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialPlanCatalog: {
      rooms, selected_plan: "daily", plans: [plan("daily", "Daily"), plan("weekend", "Weekend")],
    }, userData: { "matic_robot_home_shortcuts.synthetic-entry": { pins: [{ kind: "plan", id: "daily" }] } } });
    const panel = page.locator(fixture.panelTag);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const run = panel.locator('.shortcut button[data-launcher="run:plan:daily"]');
    await expect(run).toBeVisible();
    await page.evaluate(() => window.__panelFixture.deferNextPlansRead());

    await run.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingPlanReadCount())).toBe(1);
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().pendingAction, fixture.panelTag))
      .toBe("run-plan");

    await panel.getByRole("button", { name: "Back to Home", exact: true }).click();
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().workflow, fixture.panelTag))
      .toBe("none");
    await spaceTab(panel, "Plans").click();
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().workflow, fixture.panelTag))
      .toBe("plan");
    await panel.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await panel.getByRole("button", { name: /^Weekend/ }).click();
    await panel.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await page.evaluate(() => window.__panelFixture.releasePlansRead());

    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().command, fixture.panelTag))
      .toBe("idle");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });

  // A catalog being reread or that failed keeps its last list, so the
  // shortcut stays, gated as its Run view is; the picker reports the status.
  for (const status of ["loading", "error"]) {
    test(`a retained catalog while ${status} keeps the shortcut and Choose rooms`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready" });
      await gallery.evaluate((element, next) => {
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, status: next, problem: next === "error" ? "plans-unavailable" : null } } });
      }, status);
      await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName(/^Daily clean/);
      await expect(chooseRooms(gallery)).not.toHaveAttribute("aria-disabled", "true");
    });
  }

  for (const narrow of [true, false]) {
    test(`the Plans tab opens the picker and Home takes its focus back (UX9, narrow: ${narrow})${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await spaceTab(gallery, "Plans").click();
      expect((await snapshot(page)).workflow).toBe("plans");
      // A tab keeps its own focus.
      await expect(spaceTab(gallery, "Plans")).toBeFocused();
      // A plan opened from the picker still returns to the picker, and the picker to home.
      await gallery.getByRole("button", { name: /^Daily clean/ }).click();
      expect((await snapshot(page)).planOrigin).toBe("plans");
      await gallery.getByRole("button", { name: "Back to Plans" }).click();
      await expect(gallery.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
      await spaceTab(gallery, "Home").click();
      expect((await snapshot(page)).workflow).toBe("none");
      await spaceTab(gallery, "Plans").click();
      // Plans is a root, so Escape leaves it open.
      await page.keyboard.press("Escape");
      expect((await snapshot(page)).workflow).toBe("plans");
    });
  }

  test("a busy robot holds the Clean bar but not the Plans tab, and the Clean bar stands alone when nothing is pinned", async ({ page }) => {
    const busy = await loadGallery(page, { scenario: "cleaning" });
    await expect(chooseRooms(busy)).toHaveAttribute("aria-disabled", "true");
    await spaceTab(busy, "Plans").click();
    expect((await snapshot(page)).workflow).toBe("plans");
    const picker = await loadGallery(page, { scenario: "ready" });
    await picker.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, homePins: { status: "ready", pins: [] } });
    });
    await expect(homeCards(picker)).toHaveCount(3);
    await expect(picker.getByRole("heading", { name: "Shortcuts" })).toHaveCount(0);
  });

  test("the picker still returns to its row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    await openPlanPicker(gallery);
    await expect(gallery.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    expect((await snapshot(page)).planOrigin).toBe("plans");
    await gallery.getByRole("button", { name: "Back to Plans" }).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await expect.poll(() => focusedText(page)).toMatch(/^button Daily clean/);
  });

  // A pinned plan that is gone or on another floor shows no shortcut.
  test("a pinned plan that is missing shows nothing, and the Plans tab still opens the picker", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, homePins: { status: "ready", pins: [{ kind: "plan", id: "gone" }] } });
    });
    await expect(homeCards(gallery)).toHaveCount(3);
    await spaceTab(gallery, "Plans").click();
    expect((await snapshot(page)).workflow).toBe("plans");
    await spaceTab(gallery, "Home").click();
    expect((await snapshot(page)).workflow).toBe("none");
  });

  // The host moves a Run whose plan was deleted to the picker itself
  // (effects.ts, catalog-writes.ts); this pins the shell's own Back when the
  // plan is already gone.
  test("Escape from a Run whose plan is gone returns home with focus on the card or heading", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await planCard(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Daily clean" })).toBeVisible();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, plans: [], selectedPlan: null } } } });
    });
    await page.keyboard.press("Escape");
    expect((await snapshot(page)).workflow).toBe("none");
    // The shortcut is gone with its plan, so the heading takes focus.
    await expect.poll(() => focusedText(page)).toBe("h2 Home");
  });

  test("a long shortcut name wraps in full without widening its card", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    const short = await planCard(gallery).boundingBox();
    const name = "A very long plan name that goes on and on past the width of the card";
    await gallery.evaluate((element, longName) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, plans: plans.value.plans.map((plan) => ({ ...plan, name: longName })) } } } });
    }, name);
    await expect(planCard(gallery).locator(".shortcut-open")).toHaveAccessibleName(name);
    await expect(planCard(gallery).locator(".shortcut-open strong bdi")).toHaveText(name);
    const title = planCard(gallery).locator(".card-name");
    const widths = await title.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(widths.scroll, JSON.stringify(widths)).toBeLessThanOrEqual(widths.client + 1);
    // The card itself stays inside the sheet.
    const sheet = await panelOf(gallery).boundingBox();
    const card = await planCard(gallery).boundingBox();
    expect(card.x + card.width).toBeLessThanOrEqual(sheet.x + sheet.width);
    expect((await planCard(gallery).boundingBox()).height).toBeGreaterThan(short.height);
  });

  test("every launcher takes focus back when its place closes (MS-KEY-01)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    const back = async () => {
      await gallery.getByRole("button", { name: "Back to Home", exact: true }).click();
      expect((await snapshot(page)).workflow).toBe("none");
    };
    await chooseRooms(gallery).focus();
    await page.keyboard.press("Enter");
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);

    await chooseRooms(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    await back();
    await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);

    // Robot settings hand focus back to the robot's name.
    await gallery.locator(".robot-name").click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Robot" })).toBeVisible();
    await back();
    await expect(gallery.locator(".robot-name")).toBeFocused();

    // A space's root takes focus back on the row that opened the place.
    await spaceTab(gallery, "Plans").click();
    await gallery.getByRole("button", { name: /^Custom areas/ }).click();
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await expect.poll(() => focusedText(page)).toMatch(/^button Custom areas/);
    await openSavedMaps(gallery);
    await gallery.getByRole("button", { name: "Back to Activity", exact: true }).click();
    await expect.poll(() => focusedText(page)).toMatch(/^button Maps/);
    await spaceTab(gallery, "Home").click();

    // A workflow opened another way after a card press drops the card.
    await chooseRooms(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    await gallery.locator(".robot-name").click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Robot" })).toBeVisible();
    // Robot settings go back to the place they were opened from.
    await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
    await expect(gallery.locator(".robot-name")).toBeFocused();
    await back();
    await expect.poll(() => focusedText(page)).toMatch(/^h2 Home/);
  });

  // Due lines show in full. On a phone the Clean bar and the pinned shortcut
  // under it fit the half sheet whole.
  test("the Clean bar and the shortcut fit the half sheet at 390 and at 320 @mobile", async ({ page }) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 844 }]) {
      const gallery = await loadGallery(page, { scenario: "home-plan-due", viewport });
      const body = panelOf(gallery).locator(".sheet-body");
      const box = await body.boundingBox();
      const shortcut = await planCard(gallery).boundingBox();
      expect(shortcut.y).toBeGreaterThanOrEqual(box.y);
      expect(shortcut.y + shortcut.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
      const rooms = await chooseRooms(gallery).boundingBox();
      expect(rooms.y).toBeGreaterThanOrEqual(box.y);
      expect(rooms.y + rooms.height).toBeLessThanOrEqual(shortcut.y);
    }
  });
});
