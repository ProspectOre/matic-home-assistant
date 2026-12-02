import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("explains pending stop recovery in room and plan actions without mislabeling the map", async ({ page }) => {
    const sourceBundle = await build({
      entryPoints: ["frontend/map-studio-v4-review/review.ts"],
      bundle: true,
      format: "esm",
      target: "es2022",
      write: false,
    });
    await page.route("**/map_studio_v4-review/review.js", (route) => route.fulfill({
      contentType: "text/javascript",
      body: sourceBundle.outputFiles[0].text,
    }));
    const gallery = await loadGallery(page, { scenario: "ready" });
    const result = await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const buildState = (workflow, { stopPending = true, mapVerified = true, otherLock = false } = {}) => {
        const base = module.createGalleryState(workflow === "rooms" ? "rooms" : "ready");
        const roomId = base.resources.plans.value.rooms[0].roomId;
        const state = {
          ...base,
          workflow,
          managedLock: stopPending || otherLock,
          resources: {
            ...base.resources,
            entry: { ...base.resources.entry, stopSettlePending: stopPending },
          },
          map: mapVerified ? base.map : { ...base.map, complete: false },
          selection: {
            ...base.selection,
            roomIds: workflow === "rooms" ? [roomId] : base.selection.roomIds,
            roomSettings: workflow === "rooms"
              ? [{ roomId, cleaningMode: "vacuum", coverageSetting: "standard" }]
              : base.selection.roomSettings,
          },
        };
        return workflow === "rooms" ? module.withGalleryRoomPreview(state) : state;
      };
      const inspect = (state) => {
        const action = module.selectPrimaryAction(state);
        return {
          action: action.id,
          enabled: action.enabled,
          reason: action.reason,
          reasonKey: action.reasonKey,
          stopOffered: module.selectNowActions(state).some(({ id }) => id === "stop" || id === "stop-now"),
        };
      };
      const roomState = buildState("rooms");
      const planState = buildState("plan");
      const lockedState = buildState("rooms", { stopPending: false, otherLock: true });
      const mapBlockedState = buildState("rooms", { mapVerified: false });
      document.querySelector(tag).replaceWorkspaceState(roomState);
      return {
        rooms: inspect(roomState),
        plan: inspect(planState),
        otherManagedLock: inspect(lockedState),
        mapBlocked: inspect(mapBlockedState),
      };
    }, GALLERY_TAG);

    const stopReason = "Waiting for the robot to finish stopping.";
    expect(result.rooms).toEqual({
      action: "clean-rooms", enabled: false, reason: stopReason,
      reasonKey: "v4_reason_stop_settle_pending", stopOffered: false,
    });
    expect(result.plan).toEqual({
      action: "run-plan", enabled: false, reason: stopReason,
      reasonKey: "v4_reason_stop_settle_pending", stopOffered: false,
    });
    expect(result.otherManagedLock).toMatchObject({
      action: "clean-rooms", enabled: false,
      reason: "Waiting for the robot to finish what it's doing.",
      reasonKey: "v4_reason_robot_operation_waiting", stopOffered: false,
    });
    expect(result.mapBlocked).toMatchObject({
      action: "clean-rooms", enabled: false,
      reason: "Waiting for the map to be ready.",
      reasonKey: "v4_reason_clean_rooms_verification", stopOffered: false,
    });

    const cleanButton = gallery.getByRole("button", { name: "Clean 1 room" });
    await expect(cleanButton).toHaveAttribute("aria-disabled", "true");
    await expect(gallery.locator(".map-message")).toHaveCount(0);
    const reasonId = await cleanButton.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    await expect(gallery.locator("#" + reasonId)).toHaveText(stopReason);

    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const base = module.createGalleryState("ready");
      document.querySelector(tag).replaceWorkspaceState({
        ...base,
        workflow: "plan",
        managedLock: true,
        resources: {
          ...base.resources,
          entry: { ...base.resources.entry, stopSettlePending: true },
        },
      });
    }, GALLERY_TAG);
    const runButton = gallery.getByRole("button", { name: "Run plan" });
    await expect(runButton).toHaveAttribute("aria-disabled", "true");
    const runReasonId = await runButton.getAttribute("aria-describedby");
    expect(runReasonId).toBeTruthy();
    await expect(gallery.locator("#" + runReasonId)).toHaveText(stopReason);
  });

  test("describes saved maps as saved and gives history-specific recovery copy", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history" });
    const scene = gallery.locator("matic-map-canvas-v4 .scene-window");
    await expect(scene).toHaveAttribute(
      "aria-label",
      "Saved read-only map for Shed. Live robot position is hidden.",
    );
    await expect(gallery.getByRole("combobox", { name: "Choose floor" })).toHaveValue("saved-1");
    await expect(gallery.getByRole("combobox", { name: "Choose floor" }).locator("option:checked")).toContainText("Shed");
    await expect(gallery.getByText("The current private map is not available.", { exact: true })).toHaveCount(0);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        map: { ...state.map, available: false },
        resources: {
          ...state.resources,
          scene: { ...state.resources.scene, status: "loading", value: null, problem: null },
        },
      });
    }, GALLERY_TAG);
    await expect(gallery.locator(".map-message")).toContainText("Loading saved map");
    await expect(scene).toHaveAttribute("aria-label", "The saved map is loading.");

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        resources: {
          ...state.resources,
          scene: { ...state.resources.scene, status: "error", value: null, problem: "request-failed" },
        },
      });
    }, GALLERY_TAG);
    await expect(gallery.locator(".map-message")).toContainText("Saved map unavailable");
    await expect(scene).toHaveAttribute("aria-label", "This saved map is unavailable.");
  });

  test("keeps saved floors in History and returns the map live when a cleaning workflow opens", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history" });
    await expect(gallery.getByRole("heading", { name: "Map history", level: 2 })).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "Saved map is read only" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Choose rooms" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Run a plan" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Clean custom area" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Show live map" })).toHaveCount(0);

    const workflows = await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      return ["rooms", "plan", "draw", "areaReview"].map((workflow) => {
        const next = module.reduceWorkspace(state, { type: "open-workflow", workflow });
        return [next.workflow, next.dataMode, next.selection.historyId];
      });
    }, GALLERY_TAG);
    expect(workflows).toEqual([["rooms", "live", null], ["plan", "live", null], ["draw", "live", null], ["areaReview", "live", null]]);
  });

  test("uses accessible peek, half, and full mobile sheet detents", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    const sheet = gallery.locator(".mobile-sheet");
    // The cycle toggle is gone: two explicit step buttons that disable at the
    // ends, plus a live region that announces the detent that was reached.
    const showMore = gallery.getByRole("button", { name: "Expand panel" });
    const showLess = gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("button", { name: "Collapse panel", exact: true });
    // The shell's polite live region has no role or name, so the class is the only handle.
    const live = gallery.locator(".root > .ms-sr-only[aria-live=polite]");

    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect(gallery.getByRole("banner").getByText("Docked", { exact: true })).toHaveCount(0);
    await expect.poll(async () => gallery.locator(".scene-window").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const sheetBounds = element.getRootNode().host.getRootNode().querySelector(".mobile-sheet")?.getBoundingClientRect();
      return sheetBounds ? Math.abs(bounds.bottom - sheetBounds.top) : Number.POSITIVE_INFINITY;
    })).toBeLessThanOrEqual(1);
    await expect(showMore).toHaveAttribute("aria-controls", "sheet-panel");
    await expect(showMore).toBeEnabled();
    await expect(showLess).toBeEnabled();
    await showMore.click();
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await expect(showMore).toBeDisabled();
    await expect(showLess).toBeEnabled();
    await expect(live).toContainText("Cleaning panel, full height");
    await showLess.click();
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await showLess.click();
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    await expect(showLess).toBeDisabled();
    await expect(live).toContainText("Cleaning panel, collapsed");
    await expect(gallery.locator("#sheet-panel")).toBeHidden();
    await showMore.click();
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect(live).toContainText("Cleaning panel, half height");
    await expect(gallery.locator("#sheet-panel")).toBeVisible();

    // Room choices are immediately visible; long forms start at full height.
    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      document.querySelector(tag).replaceWorkspaceState(module.createGalleryState("rooms"));
    }, GALLERY_TAG);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect(gallery.locator("#sheet-panel")).toBeVisible();
    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      document.querySelector(tag).replaceWorkspaceState({ ...module.createGalleryState("ready"), workflow: "plan" });
    }, GALLERY_TAG);
    // Plan Run rests at half, Edit's long form at full.
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      document.querySelector(tag).replaceWorkspaceState({ ...module.createGalleryState("ready"), workflow: "plan", planView: "edit" });
    }, GALLERY_TAG);
    await expect(sheet).toHaveAttribute("data-detent", "full");
  });

  test("confirms destructive plan deletion and restores focus when cancelled", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      window.__mapStudioActions = [];
      element.addEventListener("matic-workspace-action", (event) => {
        window.__mapStudioActions.push(event.detail?.id);
      });
    }, GALLERY_TAG);
    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    // Delete is in the heading's More actions, which takes focus back.
    const more = gallery.getByRole("button", { name: "More actions" });
    await expect(more).toBeVisible();
    await more.click();
    await gallery.getByRole("menuitem", { name: "Delete" }).click();
    await expect(gallery.getByRole("dialog", { name: "Delete plan?" })).toBeVisible();
    expect(await page.evaluate(() => window.__mapStudioActions)).toEqual([]);
    await gallery.getByRole("dialog", { name: "Delete plan?" }).getByRole("button", { name: "Cancel" }).click();
    await expect(more).toBeFocused();

    await more.click();
    await gallery.getByRole("menuitem", { name: "Delete" }).click();
    await gallery.getByRole("dialog", { name: "Delete plan?" })
      .getByRole("button", { name: "Delete", exact: true }).click();
    await expect(gallery.getByRole("dialog", { name: "Delete plan?" })).toHaveCount(0);
    expect(await page.evaluate(() => window.__mapStudioActions)).toEqual(["delete-plan"]);

    await page.evaluate((tag) => {
      const module = window.__galleryModule;
      const galleryElement = document.querySelector(tag);
      galleryElement.replaceWorkspaceState({
        ...module.createGalleryState("draw-saved"),
        workflow: "areaReview",
      });
    }, GALLERY_TAG);
    const deleteArea = gallery.getByRole("button", { name: "Delete", exact: true });
    await deleteArea.click();
    await gallery.getByRole("button", { name: "Cancel" }).click();
    await expect(deleteArea).toBeFocused();
  });

  test("restores focus after a cancelled dialog on a phone", async ({ page }) => {
    // The desktop inspector and the mobile sheet were both rendered, one hidden
    // with display:none, so #dialogLauncherFor's querySelector picked the hidden
    // copy on narrow and focus() silently did nothing. The wide equivalent of
    // this test passed throughout, because it never ran at this size.
    await page.setViewportSize({ width: 390, height: 844 });
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await expect(gallery.locator(".mobile-sheet")).toBeVisible();

    await openPlanPicker(gallery);
    await gallery.getByRole("button", { name: /^Daily clean/ }).click();
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    // Exactly one panel: two meant the launcher lookup could pick the hidden one.
    await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveCount(1);
    const more = gallery.getByRole("button", { name: "More actions" });
    await expect(more).toBeVisible();
    await more.click();
    await gallery.getByRole("menuitem", { name: "Delete" }).click();
    await expect(gallery.getByRole("dialog", { name: "Delete plan?" })).toBeVisible();
    await gallery.getByRole("dialog", { name: "Delete plan?" }).getByRole("button", { name: "Cancel" }).click();
    await expect(more).toBeFocused();
  });

  test("preserves Draw state through the workspace toggle and restores focus in Escape order", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 760 });
    const gallery = await loadGallery(page, { scenario: "draw" });
    // Precision is a brush popover opened from the dock's Brush button; the
    // zoom stepper and the "400% · 0.20 m" chip no longer exist. Zoom is a
    // view concern handled by the map itself.
    const brushButton = gallery.getByRole("button", { name: /^Brush width, 60 cm/ });
    await expect(brushButton).toHaveAttribute("aria-haspopup", "dialog");
    await expect(brushButton).toHaveAttribute("aria-expanded", "false");
    await expect(gallery.getByLabel("Map zoom percent")).toHaveCount(0);
    await brushButton.click();
    await expect(brushButton).toHaveAttribute("aria-expanded", "true");
    const brush = gallery.getByLabel("Brush width in centimeters");
    await expect(brush).toBeVisible();
    await expect(gallery.getByRole("slider", { name: "Brush width slider" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: /Zoom in|Zoom out/ })).toHaveCount(0);
    await brush.fill("20");
    await brush.press("Tab");
    await expect.poll(async () => (await snapshot(page)).draw.brushMeters).toBe(0.2);
    await brush.press("Escape");
    await expect.poll(async () => (await snapshot(page)).precisionOpen).toBe(false);
    await expect(gallery.getByRole("button", { name: /^Brush width, 20 cm/ })).toBeFocused();

    const workspaceToggle = gallery.locator(".workspace-toggle");
    await expect(workspaceToggle).toHaveAccessibleName("Full map");
    await expect(workspaceToggle).toHaveAttribute("aria-pressed", "false");
    // Full map asks for browser full screen, where the browser's own
    // Escape would leave both at once; the panel-only order is tested here.
    await page.evaluate(() => { Element.prototype.requestFullscreen = async () => undefined; });
    await workspaceToggle.click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await expect(gallery.locator(".inspector")).toBeHidden();
    await expect(workspaceToggle).toHaveAttribute("aria-pressed", "true");
    const precision = gallery.getByRole("button", { name: /^Brush width, 20 cm/ });
    await expect(precision).toBeVisible();
    await precision.click();
    await expect.poll(async () => (await snapshot(page)).precisionOpen).toBe(true);

    // Escape order: brush field -> Brush button -> expanded map.
    await gallery.getByLabel("Brush width in centimeters").press("Escape");
    await expect.poll(async () => (await snapshot(page)).precisionOpen).toBe(false);
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await expect(precision).toBeFocused();

    await precision.press("Escape");
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
    await expect.poll(async () => (await snapshot(page)).draw).toMatchObject({
      brushMeters: 0.2,
      dirty: true,
      strokeCount: 3,
    });
    await expect(workspaceToggle).toBeFocused();
  });

  test("owns trackpad pinch over the map and keeps focal zoom bounded", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const map = gallery.locator(".map-root");
    const before = (await snapshot(page)).draw.zoomPercent;
    const modifierPrevented = await map.evaluate((element) => {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -120,
        clientX: 200,
        clientY: 200,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(modifierPrevented).toBe(true);
    await expect.poll(async () => (await snapshot(page)).draw.zoomPercent).toBeGreaterThan(before);
    const afterPinch = (await snapshot(page)).draw.zoomPercent;

    const wheelPrevented = await map.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -280,
        clientX: bounds.left + bounds.width * 0.3,
        clientY: bounds.top + bounds.height * 0.7,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(wheelPrevented).toBe(true);
    await expect.poll(async () => (await snapshot(page)).draw.zoomPercent).toBeGreaterThan(afterPinch);
    const origin = (await snapshot(page)).draw;
    expect(Math.abs(origin.zoomOriginX - 30)).toBeLessThan(0.2);
    expect(Math.abs(origin.zoomOriginY - 70)).toBeLessThan(0.2);
  });

  test("restores native trackpad pinch and twist", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const map = gallery.locator(".map-root");
    const before = await snapshot(page);

    const prevented = await map.evaluate((element) => {
      const start = new Event("gesturestart", { bubbles: true, cancelable: true });
      Object.assign(start, { scale: 1, rotation: 0, clientX: 260, clientY: 220 });
      element.dispatchEvent(start);
      const change = new Event("gesturechange", { bubbles: true, cancelable: true });
      Object.assign(change, { scale: 1.35, rotation: 28, clientX: 260, clientY: 220 });
      element.dispatchEvent(change);
      const end = new Event("gestureend", { bubbles: true, cancelable: true });
      Object.assign(end, { scale: 1.35, rotation: 28 });
      element.dispatchEvent(end);
      return start.defaultPrevented && change.defaultPrevented && end.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect.poll(async () => (await snapshot(page)).draw.zoomPercent)
      .toBeGreaterThan(before.draw.zoomPercent);
    await expect.poll(async () => (await snapshot(page)).taskCameras.top?.yaw ?? 0)
      .not.toBeCloseTo(before.taskCameras.top?.yaw ?? 0, 4);

  });

  test("separates trackpad pan, mouse-wheel zoom, pinch zoom, and pitch", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await selectMapView(gallery, "3D");
    const map = gallery.locator(".map-root");
    await map.focus();

    await map.dispatchEvent("wheel", { deltaX: 32, deltaY: 18, deltaMode: 0 });
    await expect.poll(async () => Boolean((await snapshot(page)).cameras.three)).toBe(true);
    const afterTrackpad = (await snapshot(page)).cameras.three;
    expect(Math.hypot(afterTrackpad.targetX, afterTrackpad.targetZ)).toBeGreaterThan(0.01);
    expect(afterTrackpad.zoom).toBeCloseTo(1, 2);

    await map.dispatchEvent("wheel", { deltaX: 0, deltaY: -120, deltaMode: 0 });
    const afterWheel = (await snapshot(page)).cameras.three;
    expect(afterWheel.zoom).toBeGreaterThan(afterTrackpad.zoom);

    await map.dispatchEvent("wheel", {
      deltaX: 0,
      deltaY: -20,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 240,
      clientY: 210,
    });
    const afterPinch = (await snapshot(page)).cameras.three;
    expect(afterPinch.zoom).toBeGreaterThan(afterWheel.zoom);

    await map.dispatchEvent("wheel", { deltaX: 0, deltaY: 24, deltaMode: 0, altKey: true });
    const afterPitch = (await snapshot(page)).cameras.three;
    expect(afterPitch.pitch).not.toBeCloseTo(afterPinch.pitch, 4);
  });

  // A plain drag moves the map; Shift-drag rotates.
  test("supports a plain-drag move, a Shift-drag orbit, double-click zoom, and keyboard flight", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await selectMapView(gallery, "3D");
    const beforeGesture = (await snapshot(page)).cameras.three;
    const map = gallery.locator(".map-root");
    const bounds = await map.boundingBox();
    expect(bounds).not.toBeNull();
    const centerX = bounds.x + bounds.width * 0.45;
    const centerY = bounds.y + bounds.height * 0.48;

    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 90, centerY + 45, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Boolean((await snapshot(page)).cameras.three)).toBe(true);
    const afterPan = (await snapshot(page)).cameras.three;
    expect(afterPan.yaw).toBeCloseTo(beforeGesture.yaw, 3);
    expect(afterPan.pitch).toBeCloseTo(beforeGesture.pitch, 3);

    await page.keyboard.down("Shift");
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 70, centerY - 35, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    const afterOrbit = (await snapshot(page)).cameras.three;
    expect(afterOrbit.yaw).not.toBeCloseTo(afterPan.yaw, 3);
    expect(afterOrbit.pitch).not.toBeCloseTo(afterPan.pitch, 3);
    expect(Math.hypot(
      afterOrbit.targetX - afterPan.targetX,
      afterOrbit.targetZ - afterPan.targetZ,
    )).toBeLessThan(0.001);

    const zoomBeforeDoubleClick = afterOrbit.zoom;
    await page.mouse.dblclick(centerX, centerY);
    await expect.poll(async () => (await snapshot(page)).cameras.three.zoom)
      .toBeGreaterThan(zoomBeforeDoubleClick);

    await map.focus();
    const beforeKeys = (await snapshot(page)).cameras.three;
    await page.keyboard.press("w");
    await page.keyboard.press("q");
    const afterKeys = (await snapshot(page)).cameras.three;
    expect(Math.hypot(
      afterKeys.targetX - beforeKeys.targetX,
      afterKeys.targetZ - beforeKeys.targetZ,
    )).toBeGreaterThan(0.01);
    expect(afterKeys.yaw).not.toBeCloseTo(beforeKeys.yaw, 4);
  });

  test("makes every navigation model discoverable without covering the map permanently", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await selectMapView(gallery, "3D");
    // Help is a non-modal dialog anchored to the rail, not a second
    // complementary landmark: the workspace aside is the only one.
    await expect(gallery.getByRole("complementary")).toHaveCount(1);
    await expect(gallery.getByRole("complementary", { name: "Cleaning panel" })).toBeVisible();
    await gallery.getByRole("button", { name: "View", exact: true }).click();
    const help = gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Map controls", exact: true });
    await expect(help).toHaveAttribute("aria-controls", "navigation-help");
    await help.click();
    const panel = gallery.getByRole("dialog", { name: "How to move the map" });
    await expect(panel).toHaveAttribute("aria-modal", "false");
    await expect(panel).toContainText("Scroll to move the map · pinch to zoom · twist to rotate");
    await expect(panel).toContainText("right-drag or Shift-drag to rotate");
    await expect(panel).toContainText("WASD or arrows to move · Shift+arrows to orbit");
    await expect(gallery.getByRole("complementary")).toHaveCount(1);
    const close = panel.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    await close.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "View", exact: true })).toBeFocused();
  });
});
