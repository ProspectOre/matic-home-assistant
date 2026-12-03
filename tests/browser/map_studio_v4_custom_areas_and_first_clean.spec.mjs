import { openMapView, selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadGallery, snapshot, syntheticScene } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("keeps Stop reachable while paused and strips transition expanded map to safety controls @safety", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "paused" });
    await gallery.getByRole("button", { name: "Full map", exact: true }).click();
    await expect(gallery.locator(".now-pill").getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await expect(gallery.locator(".now-pill").getByRole("button", { name: "Stop cleaning" })).toBeVisible();

    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const galleryElement = document.querySelector(tag);
      galleryElement.replaceWorkspaceState({
        ...module.createGalleryState("transition"),
        fullMap: true,
      });
    }, GALLERY_TAG);
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await expect(gallery.locator(".map-tools button")).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Exit full map", exact: true })).toBeVisible();
    await expect(gallery.locator(".now-pill")).toContainText("Locating");
    // The canvas card stays while Locating.
    await expect(gallery.locator(".map-message")).toContainText("Locating");
  });

  const DRAW_TOOL_NAMES = ["Points", "Paint", "Erase", "Move map", "Undo", "Redo", "Clear", /^Brush width, 60 cm/];

  async function expectDrawTools(gallery, tools) {
    await expect(tools).toHaveCount(8);
    for (let index = 0; index < 8; index += 1) {
      const tool = tools.nth(index);
      await expect(tool).toHaveAccessibleName(DRAW_TOOL_NAMES[index]);
      const bounds = await tool.boundingBox();
      expect(bounds.width, `tool ${index} width`).toBeGreaterThanOrEqual(44);
      expect(bounds.height, `tool ${index} height`).toBeGreaterThanOrEqual(44);
    }
    // Paint, Erase and Move map are toggles (aria-pressed), never radios;
    // exactly one is pressed and Paint is the default.
    await expect(tools.locator('[aria-checked], [role="radio"]')).toHaveCount(0);
    await expect(gallery.locator('.draw-tools button[aria-pressed="true"]')).toHaveCount(1);
    await expect(gallery.locator('.draw-tools button[aria-pressed="true"]')).toHaveAccessibleName("Paint");
    await expect(gallery.getByRole("button", { name: "Done editing" })).toHaveCount(0);
  }

  for (const width of [320, 390]) {
    test(`fits all eight 44px Draw tools inside the sheet without horizontal overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      const gallery = await loadGallery(page, { scenario: "draw", narrow: true });
      const toolbar = gallery.locator(".draw-tools");
      await expect(toolbar).toHaveCount(1);
      await expect(toolbar).toHaveRole("toolbar");
      await expect(toolbar).toHaveAccessibleName("Draw area tools");
      await expect(toolbar).toHaveClass(/draw-tools--grid/);
      await expectDrawTools(gallery, toolbar.locator("button"));
      expect(await page.evaluate((limit) => document.documentElement.scrollWidth <= limit, width)).toBe(true);
      // On a phone the sheet owns the tools: they live inside .mobile-sheet
      // (in .sheet-tools, above the body) rather than floating over the map.
      expect(await toolbar.evaluate((element) => Boolean(element.closest(".sheet-tools")?.closest(".mobile-sheet")))).toBe(true);
      const sheet = await gallery.locator(".mobile-sheet").boundingBox();
      const drawTools = await toolbar.boundingBox();
      expect(drawTools.y).toBeGreaterThanOrEqual(sheet.y - 1);
      expect(drawTools.y + drawTools.height).toBeLessThanOrEqual(sheet.y + sheet.height + 1);
      await expect(gallery.locator("matic-map-canvas-v4 .draw-tools")).toHaveCount(0);
    });
  }

  test("docks the eight Draw tools on the map without overlapping the inspector at desktop width", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 760 });
    const gallery = await loadGallery(page, { scenario: "draw" });
    const dock = gallery.locator("matic-map-canvas-v4 .map-dock");
    await expect(dock).toHaveCount(1);
    const toolbar = dock.locator(".draw-tools");
    await expect(toolbar).toHaveRole("toolbar");
    await expect(toolbar).toHaveClass(/draw-tools--row/);
    await expectDrawTools(gallery, toolbar.locator("button"));
    await expect(gallery.locator(".sheet-tools")).toHaveCount(0);
    const dockBounds = await dock.boundingBox();
    const inspector = await gallery.locator(".inspector").boundingBox();
    const overlaps = dockBounds.x < inspector.x + inspector.width
      && dockBounds.x + dockBounds.width > inspector.x
      && dockBounds.y < inspector.y + inspector.height
      && dockBounds.y + dockBounds.height > inspector.y;
    expect(overlaps, `dock ${JSON.stringify(dockBounds)} vs inspector ${JSON.stringify(inspector)}`).toBe(false);
  });

  test("uses modern map display controls without compromising the map-first shell", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });

    await gallery.getByRole("complementary", { name: "Cleaning panel" })
      .getByRole("button", { name: "Choose rooms", exact: true }).click();
    await selectMapView(gallery, "2D rooms");
    await expect.poll(async () => (await snapshot(page)).appearance).toBe("rooms");
    const view = await openMapView(gallery);
    await expect(view.getByRole("button", { name: "2D rooms", exact: true })).toHaveAttribute("aria-pressed", "true");

    await view.getByRole("button", { name: "2D rooms", exact: true }).press("Escape");

    const options = gallery.getByRole("button", { name: "Map display" });
    await gallery.locator(".robot-name").click();
    await options.click();
    await expect(options).toHaveAttribute("aria-expanded", "true");
    // Map display is a menu: the detail choice is
    // a radio group inside it, and a choice leaves the menu open.
    const menu = gallery.getByRole("menu", { name: "Map display" });
    await expect(menu.getByRole("group", { name: "Map detail" })).toBeVisible();
    await menu.getByRole("menuitemradio", { name: "Maximum" }).click();
    await expect.poll(async () => (await snapshot(page)).quality).toBe("maximum");
    await expect(menu.getByRole("menuitemradio", { name: "Maximum" })).toHaveAttribute("aria-checked", "true");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(options).toBeFocused();

    await expect(gallery.getByRole("button", { name: "View", exact: true })).toBeVisible();
    await gallery.locator("matic-map-shell-v4").evaluate(shell => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: "none" }, bubbles: true, composed: true })));
    await selectMapView(gallery, "3D");
    await gallery.getByRole("button", { name: "Rotate right" }).click();
    await expect.poll(async () => (await snapshot(page)).cameras.three?.yaw ?? null)
      .not.toBeNull();
  });

  test.describe("first clean local time", () => {
    // The repeat-clean fixture is 9:30 UTC, or 2:30 AM in the user's Pacific
    // timezone. Pin the browser zone so this user-facing local time is stable
    // on hosted Linux (whose default timezone is UTC).
    test.use({ timezoneId: "America/Los_Angeles" });

    test("makes the first cleaning decision explicit without a phantom Run plan action", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready" });

      const navigation = gallery.getByRole("button", { name: "Open Home Assistant sidebar" });
      await expect(navigation).toBeVisible();
      await page.evaluate((tag) => {
        window.__navigationToggles = 0;
        document.querySelector(tag).addEventListener("hass-toggle-menu", () => {
          window.__navigationToggles += 1;
        });
      }, GALLERY_TAG);
      await navigation.click();
      expect(await page.evaluate(() => window.__navigationToggles)).toBe(1);

      await expect(gallery.getByRole("heading", { name: "Home", level: 2 })).toBeVisible();
      await expect(gallery.getByRole("combobox", { name: "Robot", exact: true })).toHaveCount(0);
      await expect(gallery.getByLabel("Choose floor", { exact: true })).toBeVisible();
      await expect(gallery.getByLabel("Choose floor", { exact: true })).toHaveAttribute("name", "map-floor");
      await expect(gallery.getByLabel("Choose floor", { exact: true })).toBeEnabled();
      await expect(gallery.getByLabel("Choose floor", { exact: true }).locator("option"))
        .toHaveText(["House", "Shed", "Annex · No saved map for this floor yet"]);
      await expect(gallery.getByLabel("Choose floor", { exact: true }).locator('option[value="saved-2"]'))
        .toBeDisabled();
      // The Clean bar, then the default plan pinned as a one-tap shortcut
      // under Shortcuts. The entry never offers a phantom "Run plan" before a
      // plan has been chosen.
      const quick = gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button");
      await expect(quick).toHaveText([
        "Clean everything", "Choose rooms", /^RepeatBedroom · Oct 27, 2026(?: at|,) 2:30 AM$/,
      ]);
      await expect(gallery.locator('button[aria-label="Repeat"]')).toContainText(/Bedroom · Oct 27, 2026(?: at|,) 2:30 AM/);
      await expect(gallery.getByRole("group", { name: "Shortcuts" }).getByRole("button", { name: "Daily clean", exact: true })).toBeVisible();
      await expect(gallery.getByRole("group", { name: "Shortcuts" }).getByRole("button", { name: "Run Daily clean", exact: true })).toBeEnabled();
      await expect(gallery.getByRole("button", { name: /^Run plan/ })).toHaveCount(0);
      await expect(gallery.getByRole("button", { name: /^Clean rooms/ })).toHaveCount(0);

      // A saved floor opens in History; leaving History returns the live floor.
      await gallery.getByLabel("Choose floor", { exact: true }).selectOption("saved-1");
      await expect.poll(async () => { const state = await snapshot(page); return [state.workflow, state.selection.floorId]; }).toEqual(["history", "saved-1"]);
      await gallery.getByRole("button", { name: "Back to Activity" }).click();
      await expect.poll(async () => { const state = await snapshot(page); return [state.workflow, state.selection.floorId]; }).toEqual(["runs", "current"]);
      await spaceTab(gallery, "Home").click();
      await gallery.getByRole("button", { name: "Choose rooms", exact: true }).click();
      await expect(gallery.getByRole("heading", { name: "Choose rooms" })).toBeVisible();
      // Disabled actions stay focusable and explain themselves: aria-disabled
      // plus an aria-describedby reason, which is stronger than `disabled`.
      const cleanRooms = gallery.getByRole("button", { name: "Clean rooms", exact: true });
      await expect(cleanRooms).toHaveCount(1);
      await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
      await expect(cleanRooms).toHaveAttribute("aria-disabled", "true");
      await expect(cleanRooms).toHaveAccessibleDescription(/room/i);
      await expect(cleanRooms).not.toHaveAttribute("disabled");
    });
  });

  test("keeps the plan action honest while saved plans are loading", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const element = document.querySelector(tag);
      const state = module.createGalleryState("ready");
      const mounted = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        optionalUiReady: mounted.optionalUiReady,
        resources: {
          ...state.resources,
          plans: { status: "loading", value: null, problem: null },
        },
      });
    }, GALLERY_TAG);

    // Shortcuts publish together after their pinned metadata settles; the
    // Clean bar above them doesn't wait.
    await expect(gallery.getByRole("button", { name: /^Run Daily clean/ })).toHaveCount(0);
    await expect(gallery.getByText("Loading your saved home choices…", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: /Create a plan/ })).toHaveCount(0);
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const mounted = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...window.__galleryModule.createGalleryState("ready"), optionalUiReady: mounted.optionalUiReady });
    }, GALLERY_TAG);
    await expect(gallery.getByText("Loading your saved home choices…", { exact: true })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: /^Run Daily clean/ })).toBeVisible();
  });

  test("retries a plan catalog after a transient floor-recheck conflict", async ({ page }) => {
    const scene = syntheticScene("Current room", 18);
    let plansRequests = 0;
    let releaseScene = () => {};
    const sceneReady = new Promise((resolve) => {
      releaseScene = resolve;
    });
    let releasePlanRecovery = () => {};
    const planRecovery = new Promise((resolve) => {
      releasePlanRecovery = resolve;
    });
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
    await page.route("**/api/matic_robot/slam_entries", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ entries: [entry] }),
    }));
    await page.route("**/api/matic_robot/slam_scene/synthetic-entry", async (route) => {
      await sceneReady;
      return route.fulfill({
        status: 200,
        body: scene,
        headers: {
          "Content-Type": "application/vnd.matic.slam-scene",
          "X-Matic-Revision": "1",
          "X-Matic-Floor-Coherent": "1",
        },
      });
    });
    await page.route("**/api/matic_robot/slam_history/synthetic-entry", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entry_id: "synthetic-entry",
        live_available: true,
        floors: [{ id: "current", active: true, read_only: false, live_available: true, snapshots: [] }],
      }),
    }));
    await page.route("**/api/matic_robot/plans/synthetic-entry", async (route) => {
      if (plansRequests === 0) {
        plansRequests = 1;
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          headers: { "X-Matic-Plans-Conflict": "map-rechecking" },
          body: "{}",
        });
      }
      await planRecovery;
      plansRequests = 2;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          rooms: [{ room_id: "room-1", name: "Current room" }],
          plans: [],
          selected_plan: null,
        }),
      });
    });
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async () => {
      await customElements.whenDefined("matic-map-panel-v0-4-0");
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
        fetchWithAuth: (path, init) => fetch(path, init),
      };
      document.body.append(panel);
      window.__transientPlansPanel = panel;
    });
    // Plans are loaded when their workflow is opened. Hold the scene until
    // that demand exists so the first admitted read exposes the conflict.
    await openPlanPicker(page.locator("matic-map-panel-v0-4-0"));
    releaseScene();
    await expect.poll(() => plansRequests).toBe(1);
    await expect.poll(async () => page.evaluate(() =>
      window.__transientPlansPanel.getWorkspaceSnapshot().resources.plans.problem)).toBe("map-rechecking");
    // The catalog poll is the authoritative next coherence check. It should
    // recover the transient 409 without requiring the user to open the plan.
    // Hold the recovery response until the intermediate state is observed so
    // this assertion cannot race the production retry path.
    releasePlanRecovery();
    await expect.poll(() => plansRequests, { timeout: 8_000 }).toBe(2);
    await expect.poll(async () => page.evaluate(() =>
      window.__transientPlansPanel.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
    await page.evaluate(() => window.__transientPlansPanel.remove());
  });
});
