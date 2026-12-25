// Home and rooms. Home has one heading per state and four clean actions, Rooms a
// settings disclosure, check lines and `.ms-check` rows, and the narrow
// Map options stay in the map rail; robot map settings live with Robot.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { paintOverlayOnCanvas } from "./map_studio_v4_overlay_canvas.mjs";
import { installPanelFixture, openPlanPicker, openQueueChanges } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, patchState, snapshot } from "./map_studio_v4_gallery_fixture.mjs";
import { openSavedMaps, spaceTab } from "./map_studio_v4_space_nav.mjs";

const HARNESS = "/home-rooms-test.js";

// The store and gallery fixtures, bundled from source, for reducer-level
// assertions that need no rendering.
async function loadStoreHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state"; export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { GestureController } from "./frontend/map-studio-v4/gesture-controller"; export { roomsSummary, roomTapAnnouncement } from "./frontend/map-studio-v4/rooms-view"; export { render } from "lit"; export { extendLiveTrail, watchRuns } from "./frontend/map-studio-v4/run-history-data";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route(`**${HARNESS}`, (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

const recordActions = (page) => page.evaluate((tag) => {
  const element = document.querySelector(tag);
  element.__actions = [];
  element.addEventListener("matic-workspace-action", (event) => element.__actions.push(event.detail));
}, GALLERY_TAG);

const actions = (page) => page.evaluate((tag) => document.querySelector(tag).__actions, GALLERY_TAG);

const twoRooms = (state, activity = state.activity) => ({
  ...state,
  activity,
  selection: {
    ...state.selection,
    roomIds: ["room-a", "room-b"],
    roomSettings: [
      { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" },
      { roomId: "room-b", cleaningMode: "vacuum", coverageSetting: "standard" },
    ],
  },
});

test.describe("plan origin", () => {
  test("Back from Run names and reaches the origin", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await patchState(gallery, { planOrigin: "home" });
    const toHome = gallery.getByRole("button", { name: "Back to Home" });
    await expect(toHome).toBeVisible();
    await toHome.click();
    expect((await snapshot(page)).workflow).toBe("none");

    await patchState(gallery, { workflow: "plan", planView: "run", planOrigin: "plans" });
    const toPlans = gallery.getByRole("button", { name: "Back to Plans" });
    await expect(toPlans).toBeVisible();
    await toPlans.click();
    expect((await snapshot(page)).workflow).toBe("plans");
  });
});

/** The panel's heading while a chosen room's settings are open. */
const openRoom = (gallery, name) => gallery.getByRole("heading", { level: 2, name, exact: true });

test.describe("room daily limits", () => {
  test("shows a room's cap and dispatches the selected cap from its settings", async ({ page }) => {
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
    const limits = gallery.getByRole("region", { name: "Limits", exact: true });
    await expect(limits).toContainText("1 of 3 completed today");
    await limits.getByText("Daily clean limit", { exact: true }).click();
    const cap = gallery.getByRole("group", { name: "Daily clean limit for Kitchen" });
    await expect(cap.getByRole("button", { pressed: true })).toHaveText("3");
    await expect(cap).toHaveAccessibleDescription("Saves immediately for all plans and one-time cleans.");
    await cap.getByRole("button", { name: "2", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__dailyLimitIntent)).toEqual({
      type: "set-room-daily-limit", roomId: "room-a", limit: 2,
    });
    await expect(cap.getByRole("button", { pressed: true })).toHaveText("3");
    await cap.getByRole("button", { name: "No limit" }).click();
    await expect.poll(() => page.evaluate(() => window.__dailyLimitIntent)).toEqual({
      type: "set-room-daily-limit", roomId: "room-a", limit: null,
    });
  });

  test("daily limits count only rooms that will run @mobile", async ({ page }, info) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
    await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans;
      const rooms = plans.value.rooms.map(room => room.roomId === "room-a"
        ? { ...room, dailyLimit: { limit: 2, completedToday: 2, reached: true } } : room);
      const resources = { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } };
      element.replaceWorkspaceState(window.__galleryModule.withGalleryRoomPreview({ ...state, resources }, { reasons: {}, effective: {} }));
    });
    await expect(checkLines(gallery)).toHaveText(["Skipping Kitchen this time."]);
    await expect(gallery.getByRole("button", { name: "Clean 3 rooms", exact: true })).toBeEnabled();
    await expect(roomsGroup(gallery).getByRole("checkbox", { checked: true })).toHaveCount(4);
    await panelOf(gallery).screenshot({ path: info.outputPath("daily-skip.png"), scale: "css", animations: "disabled" });
  });

  for (const unverified of [false, true]) {
    test(`all daily limits blocked with unverified count ${unverified} @mobile`, async ({ page }, info) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
      await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
      await gallery.evaluate((element, uncertain) => {
        const state = element.getWorkspaceSnapshot();
        const plans = state.resources.plans;
        const rooms = plans.value.rooms.map(room => ({ ...room, dailyLimit: uncertain
          ? { limit: 2, completedToday: 0, reached: true, reason: "completion_history_unverified" }
          : { limit: 2, completedToday: 2, reached: true } }));
        const resources = { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } };
        element.replaceWorkspaceState(window.__galleryModule.withGalleryRoomPreview({ ...state, resources }));
      }, unverified);
      await expect(gallery.getByRole("button", { name: "Clean rooms", exact: true })).toBeDisabled();
      const edit = gallery.getByRole("button", { name: "Edit limit for Kitchen" });
      if (unverified) {
        await expect(edit).toHaveCount(0);
        const before = (await snapshot(page)).manualRoomPreviewRetry;
        await primaryReason(gallery).getByRole("button", { name: "Try again" }).click();
        await expect.poll(async () => (await snapshot(page)).manualRoomPreviewRetry).toBe(before + 1);
      } else {
        await expect(edit).toBeVisible();
        await expect(roomsGroup(gallery).getByText("2 of 2 completed today")).toHaveCount(4);
        await expect(roomsGroup(gallery).getByText("Edit limit", { exact: true })).toHaveCount(0);
        expect((await edit.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await panelOf(gallery).screenshot({ path: info.outputPath("daily-blocked.png"), scale: "css", animations: "disabled" });
        await edit.click();
        const limit = gallery.getByRole("group", { name: "Daily clean limit for Kitchen" });
        await expect(limit.getByRole("button", { pressed: true })).toBeFocused();
        await expect(limit.getByRole("button", { pressed: true })).toHaveText("2");
        await expect(limit).toBeInViewport();
        await expect(roomsGroup(gallery)).toHaveCount(0);
        await panelOf(gallery).screenshot({ path: info.outputPath("daily-edit.png"), scale: "css", animations: "disabled" });
        await limit.getByRole("button", { name: "Custom" }).click();
        const entry = limit.getByRole("textbox");
        await expect(entry).toBeFocused();
        await entry.fill("2");
        await expect(limit.getByRole("button", { name: "Save" })).toBeDisabled();
        await entry.fill("5");
        await expect(entry).toHaveAccessibleDescription(/Saves immediately for all plans and one-time cleans/);
        await expect(limit.getByRole("button", { name: "Save" })).toBeEnabled();
        await panelOf(gallery).screenshot({ path: info.outputPath("custom-limit.png"), scale: "css", animations: "disabled" });
        await limit.getByRole("button", { name: "Cancel" }).click();
        await limit.getByRole("button", { name: "3", exact: true }).click();
        // The gallery has no write service. Keep the confirmed limit until refreshed.
        await expect(limit.getByRole("button", { pressed: true })).toHaveText("2");
        await gallery.evaluate((element) => {
          const state = element.getWorkspaceSnapshot();
          const plans = state.resources.plans;
          const rooms = plans.value.rooms.map(room => room.roomId === "room-a"
            ? { ...room, dailyLimit: { limit: 3, completedToday: 2, reached: false } } : room);
          const resources = { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } };
          element.replaceWorkspaceState(window.__galleryModule.withGalleryRoomPreview({ ...state, resources }));
        });
        await expect(limit.getByRole("button", { pressed: true })).toHaveText("3");
        await expect(gallery.getByRole("button", { name: "Clean 1 room", exact: true })).toBeEnabled();
        await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
        await expect(gallery.getByRole("button", { name: "Settings for Kitchen" })).toBeFocused();
      }
      await expect(roomsGroup(gallery).getByRole("checkbox", { checked: true })).toHaveCount(4);
    });
  }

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
    await expect(roomsGroup(gallery).getByText("2 of 2 completed today")).toBeVisible();
    await expect(primaryReason(gallery)).toHaveText("Daily limits reset at midnight.");
    await expect(gallery.getByRole("button", { name: "Clean rooms", exact: true })).toBeDisabled();
    await expect(checkLines(gallery)).toHaveCount(0);
    expect((await snapshot(page)).selection.roomIds).toEqual(["room-b"]);
  });
});

test.describe("no robot", () => {
  for (const narrow of [true, false]) {
    test(`the primary action is a link to the integration page (narrow: ${narrow})`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "empty", narrow });
      const link = gallery.locator(".action-bar").getByRole("link", { name: "Open integration settings" });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", "/config/integrations/integration/matic_robot");
      await expect(link).toHaveClass(/ms-btn--primary/);
      await expect(gallery.getByRole("link", { name: "Open integration settings" })).toHaveCount(1);
      await expect(gallery.locator(".action-bar button")).toHaveCount(0);
      await recordActions(page);
      await link.evaluate((element) => element.addEventListener("click", (event) => event.preventDefault()));
      await link.click();
      expect(await actions(page)).toEqual([]);
    });
  }
});

// ---- Home by state ----------------------

const panelOf = (gallery) => gallery.getByRole("complementary", { name: "Cleaning panel" });
const homeReason = (gallery) => gallery.locator("#home-reason");
// Home's Clean bar (home-clean-bar spec). Pinned shortcuts sit in their own
// Shortcuts section under it; Plans, Activity and robot settings are the
// tabs' and the robot name's.
const cleanBar = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button");
const cleanEverything = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: "Clean everything", exact: true });
const chooseRooms = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: "Choose rooms", exact: true });
const shortcutsGroup = (gallery) => gallery.getByRole("group", { name: "Shortcuts" });
// Every control on home that starts a clean: the Clean bar, then shortcuts.
const homeCards = (gallery) => panelOf(gallery).locator('.clean-bar > button, .quick-actions button[data-launcher^="run:"]');
const home = (gallery) => gallery.getByRole("heading", { name: "Home", level: 2 });
const BUSY = "You can start a new clean when it's done.";

test.describe("home by state", () => {
  for (const narrow of [true, false]) {
    test(`ready: Home's heading for assistive technology, the Clean bar, the shortcut and no idle action bar (narrow: ${narrow})${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await expect(home(gallery)).toHaveClass(/ms-sr-only/);
      await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
      const group = gallery.getByRole("group", { name: "Ways to clean" });
      // The Clean bar first, then the first plan pinned as a one-tap
      // shortcut in its own section.
      await expect(cleanBar(gallery)).toHaveCount(4);
      await expect(cleanBar(gallery).nth(0)).toHaveText("Clean everything");
      await expect(cleanBar(gallery).nth(1)).toHaveText("Choose rooms");
      await expect(cleanBar(gallery).nth(2)).toHaveText("Clean an area");
      await expect(cleanBar(gallery).nth(3)).toHaveAccessibleName(/^Repeat last clean, /);
      await expect(shortcutsGroup(gallery).locator(".saved-row")).toHaveCount(1);
      await expect(planCard(gallery).locator(".saved-row__open")).toHaveAccessibleName(/^Daily clean/);
      await expect(planCard(gallery).getByRole("button", { name: "Run Daily clean" })).toBeVisible();
      expect(await group.evaluate((element, other) => !!(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), await shortcutsGroup(gallery).elementHandle())).toBe(true);
      for (const name of ["Your plans", "Clean custom area", "Cleaning history", "Map history", "Map details"]) {
        await expect(panelOf(gallery).getByRole("button", { name: new RegExp(`^${name}`) })).toHaveCount(0);
      }
      await expect(panelOf(gallery).locator(".action-bar")).toHaveCount(0);
      await expect(gallery.getByRole("heading", { name: "Map tools" })).toHaveCount(0);
      await expect(panelOf(gallery).getByRole("group", { name: "Map display" })).toHaveCount(0);
      await expect(shortcutsGroup(gallery)).toHaveAccessibleName("Shortcuts");
      await expect(panelOf(gallery).locator("h3")).toHaveCount(0);
    });
  }

  test("Home action icons keep their color while optional actions load", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    const icons = gallery.locator(".clean-bar [data-launcher] .ms-icon");
    const colors = () => icons.evaluateAll((items) => items.map((item) => getComputedStyle(item).color));
    await expect(cleanBar(gallery)).toHaveCount(4);
    await expect(icons).toHaveCount(2);
    const loaded = await colors();
    await patchState(gallery, { optionalUiReady: false });
    await expect(cleanBar(gallery)).toHaveCount(3);
    expect(await colors()).toEqual(loaded);
  });

  test("ready without named rooms offers area cleaning and Repeat (H2)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      element.replaceWorkspaceState({
        ...state,
        resources: { ...state.resources, plans: { ...state.resources.plans, value: { ...plans, rooms: [], plans: [] } } },
      });
    });
    const reason = "Name rooms in the Matic app to clean by room.";
    await expect(homeReason(gallery)).toHaveText(reason);
    await expect(cleanEverything(gallery)).toHaveCount(0);
    await expect(chooseRooms(gallery)).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Clean an area", exact: true })).toBeEnabled();
    await expect(gallery.getByRole("button", { name: /^Repeat last clean/ })).toBeEnabled();
    await expect(homeCards(gallery)).toHaveCount(2);
    await spaceTab(gallery, "Plans").click();
    expect((await snapshot(page)).workflow).toBe("plans");
    await spaceTab(gallery, "Home").click();
    await expect(homeReason(gallery)).toHaveText(reason);
  });

  test("locating keeps navigation available without disabled cleaning actions (H3)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "transition" });
    await expect(home(gallery)).toBeAttached();
    await expect(gallery.locator(".now-detail")).toHaveText("Confirming the current floor");
    await expect(homeReason(gallery)).toHaveCount(0);
    await expect(homeCards(gallery)).toHaveCount(0);
    await expect(spaceTab(gallery, "Activity")).toBeEnabled();
  });

  for (const scenario of ["cleaning", "cleaning-between-rooms", "returning", "recharging", "task-in-progress"]) {
    test(`${scenario} is busy: the clean in place of the Clean bar, demoted shortcuts, the tabs live (H4)`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(gallery.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
      // A trip home after a clean has ended leaves the choices in view, held.
      const choices = gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button");
      if (scenario === "returning") for (const choice of await choices.all()) await expect(choice).toHaveAttribute("aria-disabled", "true");
      else await expect(choices).toHaveCount(0);
      await expect(homeReason(gallery)).toHaveText(scenario === "returning" ? "Waiting for the robot to finish what it's doing." : BUSY);
      // Only the pinned shortcut is left to start a clean, and it waits.
      await expect(homeCards(gallery)).toHaveCount(scenario === "returning" ? 5 : 1);
      for (const card of await homeCards(gallery).all()) {
        await expect(card).toHaveAttribute("aria-disabled", "true");
        await expect(card).toHaveAccessibleDescription(new RegExp(scenario === "returning" ? "Waiting for the robot to finish" : BUSY));
      }
      await expect(spaceTab(gallery, "Activity")).not.toHaveAttribute("aria-disabled", "true");
    });
  }

  for (const [scenario, title] of [["starting-command", "Starting"], ["stopping-command", "Stopping"]]) {
    test(`${scenario} keeps one waiting message and navigation without launchers`, async ({page}) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(gallery.locator(".now-title")).toHaveText(title);
      await expect(gallery.locator(".now-detail")).toHaveText("Waiting for the robot");
      await expect(homeReason(gallery)).toHaveCount(0);
      await expect(homeCards(gallery)).toHaveCount(0);
      await expect(spaceTab(gallery, "Activity")).toBeEnabled();
      const stop = gallery.getByRole("button", { name: "Stop cleaning" });
      if (scenario === "starting-command") {
        await expect(stop).toBeVisible();
        await expect(stop).toBeEnabled();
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
  // The ways to clean stay, held: map_studio_v4_home_held.spec.mjs.
  test("a robot problem gives its line and no diagnostics (H7)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "problem" });
    await expect(home(gallery)).toBeAttached();
    await expect(panelOf(gallery).locator(".now-detail")).toHaveText("Replace the bag and close the lid.");
    await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
    await expect(panelOf(gallery).getByRole("button", { name: /diagnostics/i })).toHaveCount(0);
  });

  for (const [scenario, reason] of [["map-unavailable", "Cleaning needs a live map."],
    ["unsupported", "Start cleans in the Matic app, and check for a Matic (Unofficial) update."]]) {
    test(`${scenario}: the map reason and one recovery action (H8)`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario });
      await expect(home(gallery)).toBeAttached();
      await expect(panelOf(gallery).locator(".now-detail")).toHaveText(reason);
      await expect(homeReason(gallery)).toHaveCount(0);
      await expect(homeCards(gallery)).toHaveCount(0);
      await expect(chooseRooms(gallery)).toHaveCount(0);
      await recordActions(page);
      await panelOf(gallery).getByRole("button", { name: "Try again", exact: true }).click();
      expect(await actions(page)).toEqual([{ id: "recheck-status" }]);
    });
  }

  test("a limited map keeps the reason and one map check", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "map-limited" });
    await expect(panelOf(gallery).locator(".now-detail")).toHaveText("You can still clean everything. Choosing rooms needs the map.");
    await expect(panelOf(gallery).getByRole("button", { name: "Check map again", exact: true })).toBeVisible();
    await expect(chooseRooms(gallery)).toHaveCount(0);
    await expect(homeCards(gallery)).toHaveText(["Clean everything"]);
  });

  test("robot offline holds the Clean bar, says why and keeps the tabs", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "robot-offline" });
    await expect(homeReason(gallery)).toHaveText("You can clean once it's connected again.");
    await expect(gallery.locator(".now-detail")).toHaveText("Showing the last map. Check power and Wi-Fi.");
    await expect(cleanBar(gallery)).toHaveCount(4);
    for (const choice of await cleanBar(gallery).all()) await expect(choice).toHaveAttribute("aria-disabled", "true");
    await expect(spaceTab(gallery, "Plans")).toBeVisible();
  });

  for (const kind of ["reconnecting", "offline", "read-only"]) {
    test(`${kind} retains the map and view controls, holds cleaning, then recovers`, async ({ page }) => {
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
      await expect(choices).toHaveCount(4);
      if (kind !== "read-only") await expect(homeReason(gallery)).toHaveText("You can clean once it's connected again.");
      for (const choice of await choices.all()) {
        await expect(choice).toHaveAttribute("aria-disabled", "true");
        await choice.click({ force: true });
      }
      expect(await actions(page)).toEqual([]);
      expect((await snapshot(page)).workflow).toBe("none");
      const map = gallery.locator("matic-map-canvas-v4");
      await expect(map.locator(".scene-window")).toBeVisible();
      await expect(map.locator(".map-message")).toHaveCount(0);
      await expect(map.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
      await expect(map.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
      await map.getByRole("button", { name: "Map options", exact: true }).click();
      await expect(map.getByRole("button", { name: "Fit map", exact: true })).toBeVisible();
      await expect(map.getByRole("button", { name: "Map controls", exact: true })).toBeVisible();
      await map.getByRole("button", { name: "2D rooms", exact: true }).click();
      expect((await snapshot(page)).view).toBe("top");
      expect(await actions(page)).toEqual([]);
      await gallery.evaluate(element => element.replaceWorkspaceState(element.__beforeRecovery));
      await expect(choices).toHaveCount(4);
      for (const choice of await choices.all()) await expect(choice).not.toHaveAttribute("aria-disabled", "true");
      await expect(homeReason(gallery)).toHaveCount(0);
    });
  }

  test("reconnecting without a retained map keeps the cold-start explanation", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ha-offline" });
    const state = await snapshot(page);
    await patchState(gallery, { map: { ...state.map, available: false } });
    await expect(gallery.locator(".now-title")).toHaveText("Reconnecting to Home Assistant");
    await expect(gallery.getByText("Last known map · read only")).toHaveCount(0);
    await expect(cleanBar(gallery)).toHaveCount(4);
    for (const choice of await cleanBar(gallery).all()) await expect(choice).toHaveAttribute("aria-disabled", "true");
    await expect(gallery.locator(".map-message")).toHaveText("Map unavailable");
  });

  test("empty states the problem once, with no cards and no spaces (H10, H11)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "empty" });
    await expect(home(gallery)).toBeAttached();
    await expect(panelOf(gallery).locator(".panel-description")).toHaveCount(0);
    await expect(panelOf(gallery).locator("h3")).toHaveCount(0);
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    await expect(gallery.getByRole("tablist", { name: "Spaces" })).toHaveCount(0);
    await expect(panelOf(gallery).locator(".host-state")).toHaveCount(0);
  });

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
    await expect(homeReason(gallery)).toHaveText("The live map will return automatically.");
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
    await expect(homeReason(gallery)).toHaveText("The live map will return automatically.");
    await expect(gallery.locator('[data-launcher="rooms"]')).toHaveAccessibleDescription("The live map will return automatically.");
    await expect(gallery.locator(".now-title")).toHaveText("Finishing Master Bedroom");
    await expect(gallery.getByRole("button", { name: "Stop now and dock", exact: true })).toBeEnabled();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, activity: "paused" });
    });
    await expect(homeReason(gallery)).toHaveText("The live map will return automatically.");
    await expect(gallery.getByText("Resume to finish, then dock.", { exact: true })).toBeVisible();
  });

  // MS-HOME-01 / MS-STATUS-02: a notice is visible on home, under the heading,
  // in every layout; at peek it toasts. An error toasts first and moves under
  // the heading when the toast hides, so it shows once.
  for (const scenario of ["ready", "cleaning"]) {
    test(`${scenario}: a notice shows under the home heading at 390 and 1024`, async ({ page }) => {
      const notice = { tone: "error", key: "v4_notice_stop_unconfirmed", fallback: "Home Assistant couldn't confirm the stop." };
      for (const narrow of [false, true]) {
        const gallery = await loadGallery(page, { scenario, narrow });
        await page.evaluate(({ tag, detail }) => {
          const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
          shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
        }, { tag: GALLERY_TAG, detail: { type: "set-notice", notice } });
        await gallery.locator("[data-notice-toast]").getByRole("button", { name: "Hide notification", exact: true }).click();
        const slot = gallery.locator("[data-notice-slot]");
        await expect(slot).toBeVisible();
        await expect(slot).toContainText(notice.fallback);
        await expect(slot).not.toHaveAttribute("role", /.+/);
        await expect(slot).not.toHaveAttribute("aria-live", /.+/);
        const heading = gallery.locator(".panel-heading");
        await expect(slot).toHaveJSProperty("previousElementSibling.className", await heading.evaluate((element) => element.className));
        if (narrow) {
          await panelOf(gallery).getByRole("button", { name: "Collapse panel", exact: true }).press("Enter");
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
    const gallery = await loadGallery(page, { scenario: "ready" });
    // A saved floor on Home holds the Clean bar.
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, dataMode: "history", selection: { ...state.selection, floorId: "saved-floor" } });
    });
    const probe = await page.evaluate(() => {
      const element = document.createElement("span");
      element.style.color = "GrayText";
      document.body.append(element);
      return getComputedStyle(element).color;
    });
    await expect(chooseRooms(gallery)).toHaveAttribute("aria-disabled", "true");
    // toHaveCSS waits out the 120 ms colour transition the held state starts.
    await expect(chooseRooms(gallery)).toHaveCSS("color", probe);
    const border = await chooseRooms(gallery).evaluate((element) => getComputedStyle(element).borderTopStyle);
    expect(border).not.toBe("none");
  });
});

// ---- The plan card -------

// The deepest focused element, through shadow roots, as name-ish text.
const focusedText = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active ? `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.textContent.replace(/\s+/g, " ").trim()}` : null;
});

const planCard = (gallery) => shortcutsGroup(gallery).locator(".saved-row").first();
const planRun = (gallery) => planCard(gallery).getByRole("button", { name: "Run Daily clean" });

test.describe("the plan card", () => {
  test("names the plan with the picker's lines", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await expect(planCard(gallery).locator(".saved-row__open")).toHaveAccessibleName("Daily clean 3 rooms · Smart Order");
    await expect(planCard(gallery).locator(".saved-row__open .ms-row__title bdi")).toHaveText("Daily clean");
    await expect(planCard(gallery).locator(".line")).toHaveCount(0);
  });

  test("the shortcut keeps due work in the next run preview", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-due" });
    await expect(planCard(gallery).locator(".line")).toHaveCount(0);
    await planCard(gallery).locator(".saved-row__open").click();
    await gallery.locator("[data-plan-preview]").click();
    await expect(gallery.getByText("Mop due in Kitchen and Living room", { exact: true })).toBeVisible();
    await expect(gallery.getByText("Heavy duty vacuum due in Living room", { exact: true })).toBeVisible();
  });

  test("Review opens the room whose schedule needs a reset", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-blocked" });
    const card = planCard(gallery);
    await expect(card.locator(".line")).toHaveCount(0);
    await expect(planRun(gallery)).toHaveCount(0);
    const review = card.getByRole("button", { name: "Review" });
    await expect(review).toHaveAccessibleDescription("Reset Kitchen's progress to run this plan.");
    await review.click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit", expandedRoom: "room-a" });
    await expect(gallery.getByRole("button", { name: "Reset progress for Kitchen" })).toBeVisible();
  });

  test("a paused shortcut opens settings without a warning or Run button", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-paused" });
    await expect(planCard(gallery).locator(".ms-chip")).toHaveText("Paused");
    await expect(planCard(gallery).locator(".line")).toHaveCount(0);
    await expect(planCard(gallery).locator(".saved-row__open")).toHaveAccessibleName(/^Daily clean Paused/);
    await expect(planRun(gallery)).toHaveCount(0);
    await planCard(gallery).locator(".saved-row__open").click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit" });
  });

  test("a plan shortcut opens settings and returns by Done or Escape", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await planCard(gallery).locator(".saved-row__open").click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit", planOrigin: "home" });
    await gallery.getByRole("button", { name: "Done" }).click();
    expect((await snapshot(page)).workflow).toBe("none");
    await expect.poll(() => focusedText(page)).toMatch(/^button Daily clean/);

    await page.keyboard.press("Enter");
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit", planOrigin: "home" });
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
      rooms,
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
    const run = panel.locator('.saved-row button[data-launcher="run:plan:daily"]');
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

  // A catalog being reread or that failed keeps its last list, so the
  // shortcut stays, gated as its Run view is; the picker reports the status.
  for (const status of ["loading", "error"]) {
    test(`a retained catalog while ${status} keeps the shortcut and Choose rooms`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready" });
      await gallery.evaluate((element, next) => {
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, status: next, problem: next === "error" ? "plans-unavailable" : null } } });
      }, status);
      await expect(planCard(gallery).locator(".saved-row__open")).toHaveAccessibleName(/^Daily clean/);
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
      await gallery.getByRole("button", { name: "Done" }).click();
      await expect(gallery.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
      await spaceTab(gallery, "Home").click();
      expect((await snapshot(page)).workflow).toBe("none");
      await spaceTab(gallery, "Plans").click();
      // Plans is a root, so Escape leaves it open.
      await page.keyboard.press("Escape");
      expect((await snapshot(page)).workflow).toBe("plans");
    });
  }

  test("a busy robot replaces the Clean bar but not the Plans tab, and the Clean bar stands alone when nothing is pinned", async ({ page }) => {
    const busy = await loadGallery(page, { scenario: "cleaning" });
    await expect(chooseRooms(busy)).toHaveCount(0);
    await spaceTab(busy, "Plans").click();
    expect((await snapshot(page)).workflow).toBe("plans");
    const picker = await loadGallery(page, { scenario: "ready" });
    await picker.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, homePins: { status: "ready", pins: [] } });
    });
    await expect(homeCards(picker)).toHaveCount(4);
    await expect(picker.getByRole("heading", { name: "Shortcuts" })).toHaveCount(0);
  });

  test("the picker still returns to its row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plans" });
    await openPlanPicker(gallery);
    await expect(gallery.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    expect((await snapshot(page)).planOrigin).toBe("plans");
    await gallery.getByRole("button", { name: "Done" }).click();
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
    await expect(homeCards(gallery)).toHaveCount(4);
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
    await planCard(gallery).locator(".saved-row__open").click();
    await gallery.locator("[data-plan-preview]").click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Daily clean" })).toBeVisible();
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, plans: [] } } } });
    });
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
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
    await expect(planCard(gallery).locator(".saved-row__open")).toHaveAccessibleName(`${name} 3 rooms · Smart Order`);
    await expect(planCard(gallery).locator(".saved-row__open .ms-row__title bdi")).toHaveText(name);
    const title = planCard(gallery).locator(".ms-row__title bdi");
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
    await expect(gallery.getByRole("heading", { level: 2, name: "Robot settings" })).toBeVisible();
    await back();
    await expect(gallery.locator(".robot-name")).toBeFocused();

    // A space's root takes focus back on the row that opened the place.
    await spaceTab(gallery, "Plans").click();
    await gallery.getByRole("button", { name: /^Custom areas/ }).click();
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    await expect.poll(() => focusedText(page)).toMatch(/^button Custom areas/);
    await openSavedMaps(gallery);
    await gallery.getByRole("button", { name: "Back to Activity", exact: true }).click();
    await expect(gallery.locator(".map-entry button").first()).toBeFocused();
    await spaceTab(gallery, "Home").click();

    // A workflow opened another way after a card press drops the card.
    await chooseRooms(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    await gallery.locator(".robot-name").click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Robot settings" })).toBeVisible();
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
      // Wait for the sheet to finish moving before comparing its children.
      await expect(async () => {
        const box = await body.boundingBox();
        const shortcut = await planCard(gallery).boundingBox();
        expect(shortcut.y).toBeGreaterThanOrEqual(box.y);
        expect(shortcut.y + shortcut.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
        const rooms = await chooseRooms(gallery).boundingBox();
        expect(rooms.y).toBeGreaterThanOrEqual(box.y);
        expect(rooms.y + rooms.height).toBeLessThanOrEqual(shortcut.y);
      }).toPass({ timeout: 3000 });
    }
  });
});

// View and Layers stay with the map; Map display and numeric zoom live in
// Robot settings, as defined in docs/redesign/settings.md.
const canvasOf = (gallery) => gallery.locator("matic-map-canvas-v4");
const viewButton = (gallery) => canvasOf(gallery).getByRole("button", { name: "Map options", exact: true });
const viewPanel = (gallery) => canvasOf(gallery).getByRole("group", { name: "View", exact: true });
const openView = async (gallery) => {
  await viewButton(gallery).click();
  await expect(viewPanel(gallery)).toBeVisible();
  return viewPanel(gallery);
};
const detailsButton = (gallery) => gallery.getByRole("button", { name: "Map display", exact: true });
const detailsMenu = (gallery) => gallery.getByRole("menu", { name: "Map display" });
const snapshotFor = (gallery) => gallery.evaluate((element) => element.getWorkspaceSnapshot());
const openOptions = async (gallery) => {
  if ((await snapshotFor(gallery)).workflow !== "robot") await gallery.locator(".robot-name").click();
  await detailsButton(gallery).click();
  await expect(detailsMenu(gallery)).toBeVisible();
  return detailsMenu(gallery);
};

test.describe("View, Layers and robot map settings", () => {
  test("View offers three choices and keeps map help in its menu @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    const view = await openView(gallery);
    await expect(view.getByRole("button", { name: "3D", exact: true })).toBeVisible();
    await expect(view.getByRole("button", { name: "2D photo", exact: true })).toBeVisible();
    await expect(view.getByRole("button", { name: "2D rooms", exact: true })).toBeVisible();
    await view.getByRole("button", { name: "Map controls", exact: true }).click();
    const help = gallery.getByRole("dialog", { name: "How to move the map" });
    await expect(help.locator("dt")).toHaveText(["Touch"]);
    await expect(help).toContainText("Drag to move the map · pinch to zoom · twist two fingers to rotate");
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
  });

  test("Map display is in Robot settings and detail changes keep the menu open", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1180, height: 760 } });
    const menu = await openOptions(gallery);
    await expect(menu.getByRole("group", { name: "Map detail" })).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: "Auto detail" })).toHaveAttribute("aria-checked", "true");
    await expect(menu.getByRole("group", { name: "Map display" })).toHaveCount(0);
    await menu.getByRole("menuitemradio", { name: "Efficient" }).click();
    await expect.poll(async () => (await snapshotFor(gallery)).quality).toBe("efficient");
    await expect(menu).toBeVisible();
    await expect(detailsButton(gallery)).toHaveAccessibleDescription("Efficient");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(detailsButton(gallery)).toBeFocused();
  });

  test("View and Layers are absent when there is no admitted scene", async ({ page }) => {
    for (const scenario of ["empty", "transition"]) {
      const gallery = await loadGallery(page, { scenario });
      await expect(gallery.getByRole("combobox", { name: "Choose floor" })).toHaveCount(0);
      await expect(viewButton(gallery)).toHaveCount(0);
      await expect(canvasOf(gallery).getByRole("button", { name: "Map options", exact: true })).toHaveCount(0);
    }
  });

  test("Escape closes View before leaving Rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await chooseRooms(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    const menu = await openView(gallery);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    expect((await snapshot(page)).workflow).toBe("rooms");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
  });
  test("the multi-robot header at 320 keeps a 44 px robot name and an unclipped title (R24)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "multi-robot", viewport: { width: 320, height: 844 } });
    const robot = gallery.locator(".robot-name");
    await expect(robot).toBeVisible();
    expect((await robot.boundingBox()).height).toBeGreaterThanOrEqual(44);
    const title = gallery.getByRole("heading", { level: 1, name: "Matic Map" });
    expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const bar = gallery.locator(".app-bar");
    expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(robot.locator("bdi")).toHaveCSS("text-overflow", "ellipsis");
  });
});

// The Rooms view: settings, due work, Clean, the selection gate and keyboard.
const roomsGroup = (gallery) => gallery.getByRole("list", { name: "Rooms to clean", exact: true });
const roomBox = (gallery, name) => roomsGroup(gallery).getByRole("checkbox", { name: new RegExp(`^${name}( |$)`) });
const primary = (gallery) => gallery.getByRole("button", { name: /^Clean( \d+)? rooms?$/ });
const primaryReason = (gallery) => gallery.locator("#primary-reason");
const settingsRow = (gallery) => gallery.getByRole("button", { name: /^Cleaning settings/ });
const checkLines = (gallery) => gallery.locator(".check-lines .line");
const description = (gallery) => gallery.getByRole("region", { name: "Choose rooms", exact: true }).locator("p").first();
const listHeader = (gallery) => gallery.locator(".list-header");
// Playwright refuses selectOption on an aria-disabled select, so a held
// select is changed the way a browser would report it.
const forceSelect = (select, value) => select.evaluate((element, next) => {
  element.value = next;
  element.dispatchEvent(new Event("change", { bubbles: true }));
}, value);
const plansResource = (gallery, patch) => gallery.evaluate((element, applied) => {
  const state = element.getWorkspaceSnapshot();
  element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, ...applied } } });
}, patch);
const roomPreview = (gallery, patch) => gallery.evaluate((element, applied) => {
  const state = element.getWorkspaceSnapshot();
  element.replaceWorkspaceState({ ...state, manualRoomPreview: { ...state.manualRoomPreview, ...applied } });
}, patch);

for (const narrow of [true, false]) {
  test.describe(`the Rooms view (narrow: ${narrow})`, () => {
    test(`starts with no selection: header, collapsed settings, plain rows and a disabled Clean (R1)${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms", narrow });
      await expect(description(gallery)).toHaveText("Tap the map or choose from the list.");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum · Optimal");
      await expect(settingsRow(gallery)).toHaveAttribute("aria-haspopup", "dialog");
      await expect(gallery.getByRole("dialog", { name: "Cleaning settings" })).toHaveCount(0);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      await expect(boxes).toHaveCount(4);
      for (const [index, name] of ["Kitchen", "Living room", "Office", "Bedroom"].entries()) {
        await expect(boxes.nth(index)).toHaveAccessibleName(name);
      }
      await expect(gallery.getByRole("button", { name: /^Settings for / })).toHaveCount(0);
      await expect(primary(gallery)).toHaveAttribute("aria-disabled", "true");
      await expect(primaryReason(gallery)).toHaveText("Select a room to start cleaning.");
      for (const text of ["Ready", "Select rooms here", "Override shared schedule settings", "Effective cleaning preview"]) {
        await expect(panelOf(gallery).getByText(text)).toHaveCount(0);
      }
      await expect(checkLines(gallery)).toHaveCount(0);
    });

    test(`a tap on the name selects the room: the label is the 44 px target${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms", narrow });
      // A label has no role: it is the checkbox's own label, the whole tap target.
      const label = roomBox(gallery, "Kitchen").locator("xpath=ancestor::label");
      expect((await label.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).selection.roomIds).toEqual(["room-a"]);
      await expect(roomBox(gallery, "Kitchen")).toBeChecked();
      await expect(listHeader(gallery)).toContainText("1 room");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    });

    test("shows Checking settings… on a selected row while the check runs (R2)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await roomPreview(gallery, { status: "loading", value: null });
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleName("Kitchen Checking settings…");
      await expect(primary(gallery)).toHaveAttribute("aria-disabled", "true");
      await expect(primaryReason(gallery)).toHaveText("Waiting for the room settings check.");
    });

    test("shows each room's effective setting and the check lines above the rows (R3)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleName("Kitchen Mop due");
      await expect(roomBox(gallery, "Living room")).toHaveAccessibleName("Living room Vacuum · Heavy duty");
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName("Office");
      await expect(checkLines(gallery)).toHaveText([
        "Mop due in Kitchen",
        "Heavy duty vacuum due in Living room",
      ]);
      const lines = await checkLines(gallery).first().boundingBox();
      const rows = await roomsGroup(gallery).boundingBox();
      expect(lines.y).toBeLessThan(rows.y);
      await expect(listHeader(gallery)).toContainText("4 rooms");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toBeVisible();
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum · Optimal");
      await expect(primary(gallery)).toHaveText("Clean 4 rooms");
      await expect(primary(gallery)).not.toHaveAttribute("aria-disabled", "true");
    });

    test("the settings row opens the whole-clean modal with selects and the due switch", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const body = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await expect(body).toBeVisible();
      await expect(body.getByRole("combobox", { name: "Cleaning mode" })).toHaveValue("vacuum");
      await expect(body.getByRole("combobox", { name: "Vacuum coverage" })).toHaveValue("standard");
      const due = body.getByRole("switch", { name: "Use shared routines" });
      await expect(due).toHaveAttribute("aria-checked", "true");
      await expect(due).toHaveAccessibleDescription(/Follow each room's cleaning routine/);
      await due.click();
      await expect.poll(async () => (await snapshot(page)).selection.useRoomSchedule).toBe(false);
      await expect(due).toHaveAttribute("aria-checked", "false");
      await expect(due).toBeVisible();

      const plain = await loadGallery(page, { scenario: "rooms", narrow });
      await settingsRow(plain).click();
      await expect(plain.getByRole("dialog", { name: "Cleaning settings" }).getByRole("combobox")).toHaveCount(2);
      await expect(plain.getByRole("switch")).toHaveCount(0);
    });

    test("a whole-clean change rewrites every room; a per-room change makes the value mixed", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await dialog.getByRole("combobox", { name: "Cleaning mode" }).selectOption("vacuum_and_mop");
      await expect.poll(async () => (await snapshot(page)).selection.roomSettings.map((room) => room.cleaningMode))
        .toEqual(["vacuum_and_mop", "vacuum_and_mop", "vacuum_and_mop", "vacuum_and_mop"]);
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum and mop · Optimal");
      await dialog.getByRole("button", { name: "Done" }).click();
      await gallery.getByRole("button", { name: "Settings for Office" }).click();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Office" }).selectOption("mop");
      await expect.poll(async () => (await snapshot(page)).selection.roomSettings.find((room) => room.roomId === "room-c").cleaningMode).toBe("mop");
      await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum and mop · Optimal");
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName("Office Mop");
      // A room override stays visible on its row; the settings modal continues
      // to show the whole-clean setting.
      const state = await snapshot(page);
      await patchState(gallery, { selection: { ...state.selection, roomIds: ["room-c"] } });
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum and mop · Optimal");
      await settingsRow(gallery).click();
      await expect(gallery.getByRole("dialog", { name: "Cleaning settings" }).getByRole("combobox", { name: "Cleaning mode" })).toHaveValue("vacuum_and_mop");
      await patchState(gallery, { selection: { ...state.selection, roomIds: ["room-a"] } });
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum and mop · Optimal");
    });

    test("a room opens over the list, and Mop leaves out vacuum coverage (R28)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      const box = await kitchen.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await kitchen.click();
      await expect(openRoom(gallery, "Kitchen")).toBeFocused();
      await expect(gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" })).toBeVisible();
      await expect(gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" })).toBeVisible();
      // The page a plan uses, without what only a plan's room has.
      const sheet = gallery.locator("[data-room-sheet]");
      for (const name of ["Cleaning", "Stopping", "Limits"]) await expect(sheet.getByRole("region", { name, exact: true })).toBeVisible();
      await expect(sheet.getByRole("switch", { name: /^Tiptoe/ })).toHaveCount(0);
      await expect(roomsGroup(gallery)).toHaveCount(0);
      await expect(gallery.getByRole("button", { name: "Clean 4 rooms", exact: true })).toBeVisible();
      await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
      await expect(kitchen).toBeFocused();
      await expect(gallery.getByRole("combobox", { name: / for Kitchen$/ })).toHaveCount(0);

      await kitchen.click();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("mop");
      const coverage = gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" });
      await expect(coverage).toHaveCount(0);
      await expect(gallery.getByRole("switch", { name: "Double-pass mopping" })).toHaveCount(0);
      const before = (await snapshot(page)).selection.roomSettings.find((room) => room.roomId === "room-a").coverageSetting;
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("vacuum_and_mop");
      await expect(coverage).toHaveValue(before);
      await expect(gallery.getByRole("switch", { name: "Double-pass mopping" })).toHaveCount(0);
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("vacuum");
      await expect(coverage).toHaveValue(before);
    });

    test("the settings modal stays in view, and Escape closes it back to the settings row", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(settingsRow(gallery)).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
    });

    test("Escape peels the menu, then the room, then Rooms (Review Focus 4)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await chooseRooms(gallery).click();
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      await kitchen.click();
      await expect(openRoom(gallery, "Kitchen")).toBeVisible();
      const view = gallery.getByRole("button", { name: "Map options", exact: true });
      await view.click();
      await expect(gallery.getByRole("group", { name: "View", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(gallery.getByRole("group", { name: "View", exact: true })).toHaveCount(0);
      await expect(view).toHaveAttribute("aria-expanded", "false");
      await expect(view).toBeFocused();
      await expect(openRoom(gallery, "Kitchen")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(kitchen).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
      await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);
    });

    test("Escape closes an open room first and leaves Rooms second (§5 Keyboard)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await chooseRooms(gallery).click();
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      await kitchen.click();
      await gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" }).focus();
      await page.keyboard.press("Escape");
      await expect(openRoom(gallery, "Kitchen")).toBeVisible();
      await openRoom(gallery, "Kitchen").focus();
      await page.keyboard.press("Escape");
      await expect(kitchen).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
      await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);
    });

    test("a failed or blocked check shows one line above the rows (R4)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-failed", narrow });
      await expect(checkLines(gallery)).toHaveCount(1);
      await expect(checkLines(gallery).first()).toContainText("Home Assistant couldn't confirm the cleaning settings for these rooms.");
      await expect(primaryReason(gallery)).toHaveText("Can't start until Home Assistant checks the room settings.");
      const retries = (await snapshot(page)).manualRoomPreviewRetry;
      await gallery.locator(".check-lines").getByRole("button", { name: "Try again" }).click();
      await expect.poll(async () => (await snapshot(page)).manualRoomPreviewRetry).toBe(retries + 1);

      const blocked = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await blocked.evaluate((element) => {
        const { withGalleryRoomPreview } = window.__galleryModule;
        const state = element.getWorkspaceSnapshot();
        // A conflict can arrive without due flags in the room catalog.
        const plans = state.resources.plans;
        const rooms = plans.value.rooms.map(room => ({ ...room, sharedCadenceProgress: null, sharedCadenceReasons: [] }));
        const resources = { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } };
        element.replaceWorkspaceState(withGalleryRoomPreview({ ...state, resources, selection: { ...state.selection,
          roomSettings: state.selection.roomSettings.map((room) => room.roomId === "room-a" ? { ...room, cleaningMode: "mop" } : room) } },
        { blocker: "invalid_cadence_policy" }));
      });
      await expect(checkLines(blocked).last()).toHaveText("Turn off \"Use shared routines\" to use this cleaning mode.");
      await expect(primaryReason(blocked)).toHaveText("Can't start until you change the settings noted above.");
      await settingsRow(blocked).click();
      await blocked.getByRole("switch", { name: "Use shared routines" }).click();
      await expect(checkLines(blocked).last()).toHaveText("These rooms can't be cleaned with the current settings. Change the settings or the rooms, then try again.");
    });

    test("a row keeps its own schedule problem as a third line (R20)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await gallery.evaluate((element) => {
        const { withGalleryRoomPreview } = window.__galleryModule;
        element.replaceWorkspaceState(withGalleryRoomPreview(element.getWorkspaceSnapshot(), { reasons: { "room-c": ["coverage_requires_vacuum"] } }));
      });
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName(/^Office The vacuum rotation needs a cleaning mode/);
      await expect(roomsGroup(gallery).locator(".problem-line .ms-icon")).toHaveCount(1);
    });

    test("at the limit the header line has no live role and unselected rows are held by it (R5)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "room-limit", narrow });
      // The scenario selects all 100 rooms; a 101st shows the held row.
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        const plans = state.resources.plans.value;
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
          value: { ...plans, rooms: [...plans.rooms, { roomId: "room-extra", name: "Pantry" }] } } } });
      });
      const limit = gallery.locator("#rooms-limit");
      await expect(limit).toHaveText("Up to 100 rooms fit in one clean, so remove one to add another.");
      await expect(limit).not.toHaveAttribute("role", /./);
      await expect(gallery.getByRole("status").filter({ hasText: "Up to 100 rooms" })).toHaveCount(0);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      await expect(boxes).toHaveCount(101);
      const spare = boxes.nth(100);
      await expect(spare).not.toBeChecked();
      await expect(spare).toHaveAttribute("aria-disabled", "true");
      await expect(spare).toHaveAccessibleDescription("Up to 100 rooms fit in one clean, so remove one to add another.");
      await spare.dispatchEvent("click");
      expect((await snapshot(page)).selection.roomIds).toHaveLength(100);
      await expect(spare).not.toBeChecked();
    });

    test("a busy robot holds every control with one shared description and no summary (R7, R10)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-busy", narrow });
      const busy = "Can't change rooms until the robot finishes or stops.";
      await expect(description(gallery)).toHaveText(busy);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      for (let index = 0; index < await boxes.count(); index += 1) {
        await expect(boxes.nth(index)).toHaveAttribute("aria-disabled", "true");
        await expect(boxes.nth(index)).toHaveAccessibleDescription(busy);
      }
      const clear = listHeader(gallery).getByRole("button", { name: "Clear", exact: true });
      await expect(clear).toHaveAttribute("aria-disabled", "true");
      await expect(clear).toHaveAccessibleDescription(busy);
      const before = (await snapshot(page)).selection;
      await boxes.first().dispatchEvent("click");
      await clear.dispatchEvent("click");
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      const mode = dialog.getByRole("combobox", { name: "Cleaning mode" });
      await expect(mode).toHaveAttribute("aria-disabled", "true");
      await expect(mode).toHaveAccessibleDescription(busy);
      await forceSelect(mode, "mop");
      await expect(mode).toHaveValue("vacuum");
      const due = dialog.getByRole("switch", { name: "Use shared routines" });
      await expect(due).toHaveAttribute("aria-disabled", "true");
      await due.dispatchEvent("click");
      await dialog.getByRole("button", { name: "Done" }).click();
      await gallery.getByRole("button", { name: "Settings for Kitchen" }).click();
      const room = gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" });
      await expect(room).toHaveAttribute("aria-disabled", "true");
      await forceSelect(room, "mop");
      await expect(room).toHaveValue("vacuum");
      expect((await snapshot(page)).selection).toEqual(before);
      await expect(gallery.locator(".action-summary")).toHaveCount(0);
    });

    test("rows held by a map that is not ready say so to screen readers", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await patchState(gallery, { coherence: "verifying" });
      await expect(roomBox(gallery, "Kitchen")).toHaveAttribute("aria-disabled", "true");
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleDescription("Waiting for the map to be ready.");
    });

    test("empty, loading and failed catalogs take the description slot (R9)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-empty", narrow });
      await expect(description(gallery)).toHaveText("Name rooms in the Matic app to see them here.");
      await expect(gallery.getByRole("heading", { level: 3, name: "Rooms to clean" })).toHaveCount(0);
      await expect(settingsRow(gallery)).toHaveCount(0);
      await expect(listHeader(gallery)).toHaveCount(0);
      await expect(primaryReason(gallery)).toHaveText("Select a room to start cleaning.");

      await plansResource(gallery, { status: "loading", value: null });
      await expect(panelOf(gallery).getByRole("status").filter({ hasText: "Loading rooms and plans…" })).toBeVisible();
      await plansResource(gallery, { status: "error", value: null });
      await expect(panelOf(gallery).getByRole("alert").filter({ hasText: "Home Assistant couldn't load rooms and plans." })).toBeVisible();
      await expect(panelOf(gallery).getByRole("button", { name: "Try again" })).toBeVisible();
    });
  });
}

test.describe("the Rooms view: RTL and forced colors", () => {
  test("mirrors the chevrons and keeps the Settings button inside its row in RTL", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await settingsRow(gallery).click();
    const modal = gallery.getByRole("dialog", { name: "Cleaning settings" });
    await expect(modal).toBeVisible();
    await expect.poll(() => settingsRow(gallery).locator(".ms-icon").evaluate((element) => {
      const { rotate, scale, transform } = getComputedStyle(element);
      return scale === "-1 1" || rotate === "-90deg" || /matrix\(-?0(\.0+)?, -?1, 1, -?0(\.0+)?/.test(transform) ? "mirrored" : `${scale} ${rotate} ${transform}`;
    })).toBe("mirrored");
    await modal.getByRole("button", { name: "Done" }).click();
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
    // The row is a bare li with no role of its own: the listitem that holds the button.
    const row = await kitchen.locator("xpath=ancestor::li").boundingBox();
    const button = await kitchen.boundingBox();
    expect(button.x).toBeGreaterThanOrEqual(row.x - 0.5);
    expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  });

  // Walkthrough item 4. Chromium's emulation resolves Highlight to a
  // translucent fill and HighlightText to white, and `forced-color-adjust:
  // auto` paints a Canvas backplate behind text, so a Highlight/HighlightText
  // button must opt out of the backplate or its label sits white on white.
  // The share of light pixels inside the label's box tells the two apart: a
  // backplate fills it; glyphs on the Highlight fill do not.
  test("forced colors keep the primary and Stop labels readable and every button's text off its fill", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "forced-colours emulation is Chromium's");
    await page.emulateMedia({ forcedColors: "active" });
    const lightShare = async (locator) => {
      // Measure where the label comes to rest: the sheet's height still eases (0.12 s) after a late block.
      await locator.evaluate((element) => new Promise((resolve) => {
        let [last, still] = ["", 0];
        const tick = () => {
          const now = JSON.stringify(element.getBoundingClientRect());
          [still, last] = [now === last ? still + 1 : 0, now];
          if (still >= 10) resolve(); else requestAnimationFrame(tick);
        };
        tick();
      }));
      const box = await locator.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height) };
      });
      const png = await page.screenshot({ clip: box, animations: "disabled" }); // settled colours only
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        let light = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 600) light += 1;
        }
        return light / (pixels.length / 4);
      }, png.toString("base64"));
    };
    for (const [scenario, name, viewport] of [
      ["rooms-ready", "Clean 4 rooms", { width: 1024, height: 768 }],
      ["cleaning", "Stop cleaning", { width: 390, height: 844 }],
    ]) {
      const gallery = await loadGallery(page, { scenario, narrow: viewport.width < 600, viewport });
      // The primary is in the action bar; Stop is in the Now bar.
      const button = gallery.locator(name === "Stop cleaning" ? ".now-bar" : ".action-bar").getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      // On a phone, Home's live block arrives with its chunk and grows the sheet under the Now bar.
      if (name === "Stop cleaning") await expect(gallery.getByRole("region", { name: "Robot status and action", exact: true })).toBeVisible();
      await expect(button).toHaveCSS("forced-color-adjust", "none");
      expect(await lightShare(button)).toBeLessThan(0.6);
      const clashes = await gallery.evaluate((root) => {
        const found = [];
        const walk = (node) => {
          for (const element of node.querySelectorAll(".ms-btn, .ms-chip")) {
            const { color, backgroundColor } = getComputedStyle(element);
            if (color === backgroundColor) found.push(`${element.className}: ${color}`);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
          for (const element of node.querySelectorAll("*")) if (element.shadowRoot) walk(element.shadowRoot);
        };
        walk(root.shadowRoot ?? root);
        return found;
      });
      expect(clashes).toEqual([]);
    }
  });
});

// ---- Cleaning history (PRO-60) and the robot trail (PRO-83) ---------------

test.describe("cleaning history", () => {
  test("entering Activity refreshes a clean that started while Home was open", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const finished = { id: "older-run", outcome: "finished" };
      const running = { runId: "new-run", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      const store = new WorkspaceStore({
        ...createGalleryState("ready"),
        lastRun: running,
        resources: {
          ...createGalleryState("ready").resources,
          runs: { status: "ready", value: { runs: [finished] }, problem: null },
        },
      });
      let count = 0;
      const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };
      const stop = watchRuns(store, () => { count += 1; });
      await settle();
      const whileHome = count;
      store.replace({ ...store.value, workflow: "runs" });
      await settle();
      stop();
      return [whileHome, count];
    }, HARNESS);
    expect(reads).toEqual([0, 1]);
  });

  test("polls an open history only while it still contains a running clean", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore(createGalleryState("ready"));
      const running = { id: "run-1", outcome: "running" };
      store.replace({
        ...store.value,
        workflow: "runs",
        resources: {
          ...store.value.resources,
          runs: { status: "ready", value: { runs: [running] }, problem: null },
        },
      });
      let reads = 0;
      const stop = watchRuns(store, () => { reads += 1; });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const whileRunning = reads;
      store.replace({
        ...store.value,
        resources: {
          ...store.value.resources,
          runs: { ...store.value.resources.runs, value: { runs: [{ ...running, outcome: "finished" }] } },
        },
      });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      stop();
      return [whileRunning, reads];
    }, HARNESS);
    expect(reads[0]).toBe(1);
    expect(reads[1]).toBe(1);
  });

  test("does not overlap a slow history read or reschedule after unsubscribe", async ({ page }) => {
    await loadStoreHarness(page);
    const calls = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore(createGalleryState("ready"));
      store.replace({ ...store.value, workflow: "runs", resources: { ...store.value.resources,
        runs: { status: "ready", value: { runs: [{ id: "run-1", outcome: "running" }] }, problem: null } } });
      let resolveRead;
      let reads = 0;
      const pending = new Promise((resolve) => { resolveRead = resolve; });
      const stop = watchRuns(store, () => { reads += 1; return pending; });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const duringRead = reads;
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const beforeStop = reads;
      stop();
      resolveRead();
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      return [duringRead, beforeStop, reads];
    }, HARNESS);
    expect(calls).toEqual([1, 1, 1]);
  });

  test("shows runs in the Activity timeline with type and room filters", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
    await expect(timeline.locator(".entry")).toHaveCount(3);
    await expect(timeline.locator(".day")).toHaveCount(3);
    await expect(timeline.locator('[data-run="run-3"]').locator("xpath=ancestor::article")).toContainText("Stopped early · Low battery");

    const day = timeline.locator("label.date-filter select");
    await expect(day.locator("option")).toHaveCount(4);
    await day.selectOption("2026-10-29");
    await expect(timeline.locator(".day")).toHaveCount(1);
    await expect(timeline.locator(".entry")).toHaveCount(1);
    await day.selectOption("");
    await expect(timeline.locator(".entry")).toHaveCount(3);

    await timeline.getByLabel("Room").selectOption("Kitchen");
    await expect(timeline.locator(".entry")).toHaveCount(2);
    const currentRun = timeline.locator('[data-run="run-3"]');
    await currentRun.click();
    await expect(currentRun).toHaveAttribute("aria-expanded", "true");
    await expect(timeline.locator(".guidance")).toHaveCount(0);
    await expect(timeline.locator("dt")).toHaveText(["Kitchen", "Living room", "Office"]);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const runs = state.resources.runs.value;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: {
        ...state.resources.runs,
        value: { ...runs, runs: runs.runs.map((run) => run.id === "run-2"
          ? { ...run, ending: "smart_stop", smartStopTarget: { kind: "room", id: "room-kitchen", name: "Kitchen" } }
          : run) },
      } } });
    });
    await timeline.locator('[data-run="run-2"]').click();
    await expect(timeline.locator('[data-run="run-2"]').locator("xpath=ancestor::article")).toContainText("Smart Stop · Finished Kitchen and docked");
  });

  test("Smart Stop history distinguishes confirmed targets from older dock records @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
    const row = gallery.locator('[data-run="run-2"]');
    for (const [target, label] of [
      [null, "Smart Stop · Docked"],
      [{ kind: "area", id: "area-1", name: "Breakfast nook" }, "Smart Stop · Finished Breakfast nook and docked"],
      [{ kind: "room", id: "room-living", name: "Living room" }, "Smart Stop · Finished Living room and docked"],
    ]) {
      await gallery.evaluate((element, smartStopTarget) => {
        const state = element.getWorkspaceSnapshot();
        const runs = state.resources.runs;
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: {
          ...runs, value: { ...runs.value, runs: runs.value.runs.map((run) => run.id === "run-2"
            ? { ...run, outcome: "not_finished", ending: "smart_stop", smartStopTarget } : run) },
        } } });
      }, target);
      await expect(row.locator("small:not(.run-rooms)")).toHaveText(new RegExp(`${label} · Office not finished$`));
    }
    await row.click();
    const entry = row.locator("xpath=ancestor::article");
    await expect(entry.locator(".result")).toHaveText("Smart Stop · Finished Living room and docked · Office not finished");
    await expect(entry.locator("dd")).toHaveCount(3);
    await expect(entry.locator(".guidance")).toHaveCount(0);
    await entry.screenshot({ path: test.info().outputPath("history-stop.png"), scale: "css", animations: "disabled" });
  });

  test("Smart Stop interruptions never imply a confirmed dock @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
    const row = gallery.locator('[data-run="run-2"]');
    await row.click();
    const entry = row.locator("xpath=ancestor::article");
    for (const [ending, label] of [
      ["unknown", "Smart Stop result unknown"],
      ["home_assistant", "Home Assistant disconnected during the clean"],
      ["connection_lost", "Connection lost during Smart Stop"],
    ]) {
      await gallery.evaluate((element, ending) => {
        const state = element.getWorkspaceSnapshot();
        const runs = state.resources.runs;
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: {
          ...runs, value: { ...runs.value, runs: runs.value.runs.map((run) => run.id === "run-2"
            ? { ...run, ending, outcome: "not_finished", smartStopTarget: { kind: "room", id: "room-living", name: "Living room" },
              rooms: run.rooms.map((room) => room.name === "Living room" ? { ...room, result: "unknown" } : room) } : run) },
        } } });
      }, ending);
      await expect(entry.locator(".result")).toHaveText(`${label} · 1 of 3 rooms`);
      await expect(entry.locator(".guidance")).toHaveText("Check whether the robot docked before starting another clean.");
      await expect(entry.locator("dd")).toHaveText(["Done", "Not reported", "Skipped"]);
    }
    await entry.screenshot({ path: test.info().outputPath("stop-interrupted.png"), scale: "css", animations: "disabled" });
  });

  test("a robot-started run shows the robot's map of the clean once it arrives", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    const robot = timeline.locator('[data-run="robot-1"]');
    const detail = robot.locator("xpath=ancestor::article");
    await robot.click();
    await expect(detail.locator(".ms-meta").filter({ hasText: "Started" })).toHaveText("Started from the Matic app");
    await expect(detail.locator("dd")).toHaveText(["Partly done"]);
    const picture = detail.getByRole("img", { name: "The robot's map of this clean" });
    await expect(picture).toHaveCount(0);
    // A 1×1 WebP stands in for the object URL effects.ts makes from the robot's picture.
    const webp = "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    await patchState(gallery, { runThumbnails: { "robot-1": webp } });
    await expect(picture).toHaveAttribute("src", webp);
    await patchState(gallery, { runThumbnails: {} });
    await expect(picture).toHaveCount(0);
    await expect(detail.getByRole("img")).toHaveCount(0);
  });

  test("an empty history, a failed read and a robot whose history can't be read each say so", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
    const state = await snapshot(page);
    const runs = state.resources.runs;
    await patchState(gallery, { resources: { ...state.resources, runs: { ...runs, value: {
      ...runs.value, entryId: state.resources.entry.entryId, robotHistory: false, runs: [],
    } } } });
    await expect(gallery.getByText("No activity matches these filters.")).toBeVisible();
    await expect(gallery.getByText("Cleans started from the Matic app can't be read right now.")).toBeVisible();

    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, runs: { status: "error", value: null, problem: "runs-unavailable" } } });
    await expect(gallery.getByText("Couldn't load cleaning history.")).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(timeline.locator(".entry")).toHaveCount(0);
  });

  test("shows the next run of a schedule set in the Matic app, even while history loads", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const next = gallery.getByRole("region", { name: "Next clean" });
    await expect(next).toHaveCount(0);
    await patchState(gallery, { nextSchedule: { name: "Weekday mornings", startsAt: new Date(Date.now() + 86_400_000).toISOString(), detail: "Vacuum\nRooms in this order: Kitchen, Office" } });
    await expect(next).toContainText("Weekday mornings");
    await expect(next).toContainText("Rooms in this order: Kitchen, Office");
    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, runs: { status: "error", value: null, problem: "runs-unavailable" } } });
    await expect(next).toContainText("Weekday mornings");
    await expect(gallery.getByText("Couldn't load cleaning history.")).toBeVisible();
    await patchState(gallery, { nextSchedule: { name: "Yesterday", startsAt: "2000-01-01T09:00:00Z", detail: null } });
    await expect(next).toHaveCount(0);
  });

  test("projects the next scheduled run only from the selected robot's calendar", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/schedule-projection.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { HassAdapter } = await import("/schedule-projection.js");
      const calendar = (entry, next) => ({ state: "on", attributes: { matic_entry_id: entry, message: "Run under way", matic_next_run: next } });
      const states = {
        "vacuum.one": { state: "docked", attributes: { matic_entry_id: "one" } },
        "vacuum.two": { state: "docked", attributes: { matic_entry_id: "two" } },
        "calendar.one": calendar("one", { name: "Mornings", start: "2026-11-02T10:30:00-08:00", description: "Vacuum" }),
        "calendar.two": calendar("two", { name: "Evenings", start: "2026-11-02T19:00:00-08:00", description: null }),
      };
      const hass = { connected: true, user: { is_admin: true }, states };
      const read = (entry) => new HassAdapter().project(hass, undefined, entry).nextSchedule;
      const one = read("one");
      const two = read("two");
      states["calendar.one"] = calendar("one", null);
      const none = read("one");
      states["calendar.one"] = calendar("one", { name: "Mornings", start: "not a time" });
      const invalid = read("one");
      states["calendar.one"] = calendar("one", { name: " ", start: "2026-11-02T10:30:00-08:00" });
      const unnamed = read("one");
      delete states["calendar.one"];
      const missing = read("one");
      return { one, two, none, invalid, unnamed, missing };
    });
    expect(result.one).toEqual({ name: "Mornings", startsAt: "2026-11-02T10:30:00-08:00", detail: "Vacuum" });
    expect(result.two).toEqual({ name: "Evenings", startsAt: "2026-11-02T19:00:00-08:00", detail: null });
    expect(result.none).toBeNull();
    expect(result.invalid).toBeNull();
    expect(result.unnamed).toBeNull();
    expect(result.missing).toBeNull();
  });

  test("the live trail grows only during a run and starts empty for the next one", async ({ page }) => {
    await loadStoreHarness(page);
    const steps = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, extendLiveTrail } = await import(harness);
      const ready = createGalleryState("ready");
      const key = ready.resources.entry.mapSessionKey;
      const store = new WorkspaceStore({ ...ready, activity: "cleaning", trail: { id: "live", mapSessionKey: key, segments: [[[0, 0]]] } });
      const pose = (x) => ({ ...ready.resources.pose.value, mapSessionKey: key, position: [x, 0] });
      const points = () => store.value.trail.segments.flat().map(([x]) => x);
      const seen = [];
      extendLiveTrail(store, pose(1));
      extendLiveTrail(store, pose(1.1));
      seen.push(points());
      store.replace({ ...store.value, activity: "docked" });
      extendLiveTrail(store, pose(2));
      seen.push(points());
      store.replace({ ...store.value, activity: "cleaning" });
      extendLiveTrail(store, pose(3));
      seen.push(points());
      store.replace({ ...store.value, lastRun: { runId: "run-2", outcome: "running", completedRoomCount: 0, roomCount: 1 } });
      extendLiveTrail(store, pose(4));
      seen.push(points());
      store.replace({ ...store.value, activity: "recharging" });
      extendLiveTrail(store, pose(5));
      seen.push(points());
      // A new verified map starts the trail over in its own frame.
      extendLiveTrail(store, { ...pose(6), mapSessionKey: "next-map" });
      seen.push([store.value.trail.mapSessionKey, ...points()]);
      return seen;
    }, HARNESS);
    expect(steps).toEqual([[0, 1, 1.1], [0, 1, 1.1], [3], [4], [4, 5], ["next-map", 6]]);
  });

  test("an open history rereads when the run it reports changes", async ({ page }) => {
    await loadStoreHarness(page);
    const reloads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow: "runs" });
      let count = 0;
      const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };
      // A disposed controller's watcher stops; its replacement takes over.
      const stop = watchRuns(store, () => { count += 100; });
      stop();
      watchRuns(store, () => { count += 1; });
      const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      const seen = [];
      store.replace({ ...store.value, lastRun: run });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, activity: "cleaning" });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, lastRun: { ...run, outcome: "partial", completedRoomCount: 1 } });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, workflow: "none", lastRun: { ...run, outcome: "partial", completedRoomCount: 2 } });
      await settle();
      seen.push(count);
      // Once no managed run is running, the robot docking rereads, and so
      // does a task started from the Matic app as it starts and as it ends.
      store.replace({ ...store.value, workflow: "runs", activity: "docked" });
      await settle();
      seen.push(count);
      for (const activity of ["cleaning", "paused", "returning", "docked"]) {
        store.replace({ ...store.value, activity });
        await settle();
        seen.push(count);
      }
      return seen;
    }, HARNESS);
    expect(reloads).toEqual([1, 1, 2, 2, 3, 4, 4, 4, 5]);
  });

  test("a run change during a history read triggers one follow-up read", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow: "runs" });
      let resolveFirst;
      let calls = 0;
      const firstRead = new Promise((resolve) => { resolveFirst = resolve; });
      const stop = watchRuns(store, () => {
        calls += 1;
        return calls === 1 ? firstRead : Promise.resolve();
      });
      const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      store.replace({ ...store.value, lastRun: run });
      store.replace({ ...store.value, lastRun: { ...run, completedRoomCount: 1 } });
      const duringFirstRead = calls;
      resolveFirst();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      const afterFollowUp = calls;
      stop();
      return [duringFirstRead, afterFollowUp];
    }, HARNESS);
    expect(reads).toEqual([1, 2]);
  });

  test("a saved map offers no Robot trail, which only draws on the live map @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", narrow: true });
    const canvas = gallery.locator("matic-map-canvas-v4");
    await canvas.getByRole("button", { name: "Map options", exact: true }).click();
    await expect(canvas.locator(".map-control-panel").getByRole("button", { name: /Robot trail/ })).toHaveCount(0);
  });
});

// ---- Changing a running clean (PRO-77, docs/queue-changes.md) -------------

test.describe("changing a running clean", () => {
  test("keeps queue actions for normalized room phrases, IDs, and explicit room targets", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-live-queue" });
    const queue = gallery.getByRole("region", { name: "This clean" });
    for (const [currentArea, target] of [
      ["the   Living   room", null],
      ["room-b", null],
      ["Navigation alias", { kind: "room", id: "room-b", name: "Living room" }],
    ]) {
      await gallery.evaluate((element, [reportedArea, activeTarget]) => {
        const state = element.getWorkspaceSnapshot();
        const queue = state.resources.queue.value;
        element.replaceWorkspaceState({ ...state, currentArea: reportedArea,
          resources: {...state.resources,queue:{...state.resources.queue,value:{...queue,runId:"run-room",currentRoomId:"room-b",
            steps:[{...queue.steps.find(step=>step.id==="room-b"),position:"current"},{...queue.steps.find(step=>step.id==="room-a"),position:"waiting"}]}}},
          lastRun: {
          ...state.lastRun, runId: "run-room", outcome: "running", target: activeTarget,
        } });
      }, [currentArea, target]);
      await openQueueChanges(queue, "Living room");
      await expect(queue.getByRole("group", { name: "Change Living room" }).getByRole("button", { name: "Skip" })).toBeVisible();
    }
  });

  test("labels a Smart Stop matched by room ID even when the target has no name", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, currentArea: "room-b", lastRun: {
        ...state.lastRun, runId: "running-room", outcome: "running", smartStopEnabled: true,
        target: { kind: "room", id: "room-b", name: null },
      } });
    });
    await expect(gallery.getByRole("button", { name: "Finish after this room", exact: true })).toBeEnabled();
    await patchState(gallery, { currentArea: "room-a" });
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
  });

  for (const smartStopEnabled of [false, true]) {
    test(`shows a custom area without a plan run queue read-only (Smart Stop ${smartStopEnabled ? "on" : "off"})`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "cleaning" });
      await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
      await gallery.evaluate((element, enabled) => {
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({
          ...state,
          currentArea: "Entry rug",
          lastRun: {
            ...state.lastRun,
            runId: "run-area",
            outcome: "running",
            completedRoomCount: 0,
            roomCount: 2,
            target: enabled ? { kind: "area", id: "entry-rug", name: "Entry rug" } : null,
            smartStopEnabled: enabled,
          },
        });
      }, smartStopEnabled);

      const queue = gallery.getByRole("region", { name: "This clean" });
      const status = gallery.getByRole("region", { name: "Robot status and action" });
      if (smartStopEnabled) {
        // The status names the run's area, so there is nothing left to list.
        await expect(status).toContainText("Cleaning Entry rug");
        await expect(queue).toHaveCount(0);
      } else {
        await expect(queue.getByRole("status")).toHaveText("Cleaning custom area: Entry rug");
        await expect(queue.getByRole("button")).toHaveCount(0);
        await expect(queue).not.toContainText("%");
      }

      const stop = smartStopEnabled
        ? gallery.getByRole("button", { name: "Finish after this area", exact: true })
        : gallery.getByRole("button", { name: "Stop cleaning", exact: true });
      await expect(stop).toBeEnabled();
      if (smartStopEnabled) {
        await gallery.evaluate((element) => {
          const state = element.getWorkspaceSnapshot();
          element.replaceWorkspaceState({
            ...state,
            smartStop: { runId: "run-area", target: "Entry rug", kind: "area", phase: "finishing_area" },
          });
        });
        await expect(status).toContainText("Finishing Entry rug");
        await expect(queue).toHaveCount(0);
      }
    });
  }

  test("keeps an unnamed active custom area read-only", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        currentArea: null,
        lastRun: {
          ...state.lastRun,
          runId: "run-area",
          outcome: "running",
          completedRoomCount: 0,
          roomCount: 2,
          target: { kind: "area", id: "entry-rug", name: null },
          smartStopEnabled: false,
        },
      });
    });

    const queue = gallery.getByRole("region", { name: "This clean" });
    await expect(queue.getByRole("status")).toHaveText("Cleaning a custom area");
    await expect(queue.getByRole("combobox")).toHaveCount(0);
    await expect(queue.getByRole("group")).toHaveCount(0);
  });

  test("offers skip, clean next and clean again for the room the robot is in, or one picked", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning-live-queue" });
    await page.evaluate(() => {
      window.__queueActions = [];
      document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
    });
    const queue = gallery.getByRole("region", { name: "This clean" });
    await openQueueChanges(queue);
    const actions = queue.getByRole("group", { name: "Change Kitchen" }).getByRole("button");
    await expect(actions).toHaveText(["Skip", "Clean again"]);
    for (const button of await actions.all()) {
      const box = await button.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    await actions.nth(0).click();
    await openQueueChanges(queue, "Living room");
    // A waiting room is not cleaned again until its settings change.
    const waiting = queue.getByRole("group", { name: "Change Living room" }).getByRole("button");
    await expect(waiting).toHaveText(["Skip"]);
    await queue.getByRole("combobox", { name: "Cleaning mode" }).selectOption("vacuum");
    await expect(waiting).toHaveText(["Skip", "Apply settings"]);
    await waiting.last().click();
    expect(await page.evaluate(() => window.__queueActions.map(({ scope, targetId, ...action }) => action))).toEqual([
      { id: "change-queue", change: "skip_room", kind: "room", name: "Kitchen" },
      { id: "change-queue", change: "clean_room_again", kind: "room", name: "Living room", cleaningMode: "vacuum" },
    ]);

    // While the robot confirms a change, the buttons hold and say so.
    await patchState(gallery, { queuePending: true });
    await expect(queue.getByRole("status")).toHaveText("Waiting for the robot to confirm…");
    await expect(queue.getByRole("button", { name: "Skip" })).toHaveAttribute("aria-disabled", "true");
    await queue.getByRole("button", { name: "Skip" }).click({ force: true });
    expect(await page.evaluate(() => window.__queueActions.length)).toBe(2);

    // Only a robot cleaning a room can take a change.
    await patchState(gallery, { queuePending: false, activity: "paused" });
    await expect(queue.getByRole("button", { name: /^(Skip|Clean next|Clean again)$/ })).toHaveCount(0);
  });

  test("keeps existing coverage when only the cleaning mode changes", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await page.evaluate(() => {
      window.__queueActions = [];
      document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
    });
    const queue = gallery.getByRole("region", { name: "This clean" });
    const dispatched = () => page.evaluate(() => window.__queueActions.map(({ scope, targetId, ...action }) => action));
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: {
        status: "ready", problem: null, value: { entryId: state.selection.entryId, runId: "run-a",
          source: "robot", observedAt: 100, currentRoomId: "room-a", areas: [], past: [], steps: [
            { kind: "room", id: "room-a", name: "Kitchen", position: "current", source: "robot", cleaningMode: null, coverageSetting: null },
          ] },
      } } });
    });
    await openQueueChanges(queue);
    const clean = queue.getByRole("button", { name: /Clean again|Restart room/ });
    await expect(queue.getByRole("combobox", { name: "Coverage" }).locator("option:checked")).toHaveText("No change");
    await clean.click();
    await queue.getByRole("combobox", { name: "Cleaning mode" }).selectOption("mop");
    await clean.click();
    expect(await dispatched()).toEqual([
      { id: "change-queue", change: "clean_room_again", kind: "room", name: "Kitchen" },
      { id: "change-queue", change: "clean_room_again", kind: "room", name: "Kitchen", cleaningMode: "mop" },
    ]);
  });

  test("shows confirmed queue rows and adds a room with its selected settings", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await page.evaluate(() => {
      window.__queueActions = [];
      document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
    });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: {
        status: "ready", problem: null, value: { entryId: state.selection.entryId, runId: "run-a",
          source: "robot", observedAt: 100, currentRoomId: "room-a", areas: [], past: [], steps: [
            { kind: "room", id: "room-a", name: "Kitchen", position: "current", source: "robot", cleaningMode: "vacuum", coverageSetting: "standard" },
          ] },
      } } });
    });
    const queue = gallery.getByRole("region", { name: "This clean" });
    await openQueueChanges(queue);
    await expect(queue.getByRole("group", { name: "Change Kitchen" }).getByRole("button")).toHaveText(["Clean again"]);
    await expect(queue.getByRole("list", { name: "This clean" })).toContainText("Kitchen");
    await queue.getByRole("button", { name: "Add a room", exact: true }).click();
    const room = queue.getByRole("combobox", { name: "Room or area" });
    await expect(room.locator("option")).toHaveText(["Choose one", "Living room", "Office", "Bedroom"]);
    await expect(queue.getByRole("combobox")).toHaveCount(1);
    await room.selectOption({ label: "Office" });
    // The home's own settings are ready to use.
    await expect(queue.getByRole("combobox", { name: "Coverage" })).toHaveValue("standard");
    await queue.getByRole("combobox", { name: "Coverage" }).selectOption("quick");
    await queue.getByRole("combobox", { name: "Cleaning mode" }).selectOption("vacuum_and_mop");
    await queue.getByRole("button", { name: "Add Office", exact: true }).click();
    expect(await page.evaluate(() => window.__queueActions.map(({ change, name, cleaningMode, coverageSetting }) =>
      ({ change, name, cleaningMode, coverageSetting })))).toEqual([
      { change: "clean_room_again", name: "Office", cleaningMode: "vacuum_and_mop", coverageSetting: "quick" },
    ]);
  });
});
