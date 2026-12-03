import { fitMap, selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { openCustomAreas } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadGallery, settleSheet, snapshot } from "./map_studio_v4_spec_support.mjs";

for (const narrow of [false, true]) for (const direction of ["ltr", "rtl"]) {
  test(`Draw toolbar uses one tab stop and skips disabled tools in ${direction} ${narrow ? "on a phone @mobile" : "on desktop"}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", narrow });
    await page.evaluate((direction) => { document.documentElement.dir = direction; }, direction);
    const forward = direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const backward = direction === "rtl" ? "ArrowRight" : "ArrowLeft";
    const toolbar = gallery.getByRole("toolbar", { name: "Draw area tools" });
    await expect(toolbar).toBeVisible();
    const zone = toolbar.getByRole("button", { name: "Points", exact: true });
    const paint = toolbar.getByRole("button", { name: "Paint", exact: true });
    const erase = toolbar.getByRole("button", { name: "Erase", exact: true });
    const brush = toolbar.getByRole("button", { name: /^Brush width/ });
    await expect(toolbar.locator('button[tabindex="0"]')).toHaveCount(1);
    await paint.focus();
    const before = await snapshot(page);
    await paint.press(forward);
    await expect(erase).toBeFocused();
    await expect(paint).toHaveAttribute("tabindex", "-1");
    await erase.press("End");
    await expect(brush).toBeFocused();
    await brush.press(forward);
    await expect(zone).toBeFocused();
    await zone.press(backward);
    await expect(brush).toBeFocused();
    await brush.press("Home");
    await expect(zone).toBeFocused();
    // Moving focus never paints or changes the map camera / chosen tool.
    expect((await snapshot(page)).draw).toEqual(before.draw);
    await expect(toolbar.locator('button[tabindex="0"]')).toHaveCount(1);
    const expected = await toolbar.locator('button:not(:disabled)').evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") || button.textContent.trim()));
    const reached = [];
    for (let index = 0; index < expected.length; index++) {
      reached.push(await toolbar.locator('button[tabindex="0"]').evaluate((button) => button.getAttribute("aria-label") || button.textContent.trim()));
      await page.keyboard.press(forward);
    }
    expect(reached).toEqual(expected);
    await expect(zone).toBeFocused();
  });
}

for (const dirty of [false, true]) {
  test(`collapsed Draw sheet keeps an exit for ${dirty ? "unsaved" : "blank"} areas @mobile`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: dirty ? "draw" : "ready", narrow: true });
    if (!dirty) {
      await openCustomAreas(gallery);
      await gallery.getByRole("button", { name: "New area", exact: true }).click();
    }
    const sheet = gallery.locator(".mobile-sheet");
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    // Peek shows the Now bar and Draw's own Cancel, which goes to Your areas.
    const back = sheet.locator(".action-bar").getByRole("button", { name: "Cancel", exact: true });
    await expect(back).toBeVisible();
    await back.click();
    if (dirty) {
      await expect(gallery.getByRole("dialog")).toBeVisible();
      await gallery.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
      await expect(back).toBeFocused();
      await back.click();
      await expect(gallery.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(gallery.getByRole("dialog")).toHaveCount(0);
      await expect(back).toBeFocused();
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
      await back.click();
      await gallery.getByRole("button", { name: "Discard", exact: true }).click();
    }
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areas");
    await expect(gallery.getByRole("button", { name: "New area", exact: true })).toBeVisible();
  });
}

for (const activity of ["docked", "idle"]) {
  for (const lockOnly of [false, true]) {
    test(`an active plan remains in progress while the robot is ${activity}${lockOnly ? " and only the runner lock is held" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page);
      await page.evaluate(({ tag, activity, lockOnly }) => {
        const module = window.__galleryModule;
        const state = module.createGalleryState("ready");
        document.querySelector(tag).replaceWorkspaceState({ ...state, activity,
          managedLock: true, resources: { ...state.resources, entry: { ...state.resources.entry, planRunning: !lockOnly, runnerLocked: lockOnly } } });
      }, { tag: GALLERY_TAG, activity, lockOnly });
      await expect(gallery.locator(".now-title")).toHaveText("Run in progress");
      await expect(gallery.locator(".now-detail")).toHaveText(activity === "docked"
        ? "Robot docked; the clean has not finished." : "Waiting for the clean to continue or finish.");
      await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true }).first()).toBeEnabled();
    });
  }
}

for (const width of [320, 390, 820, 1280]) {
  test(`map corner controls stay separate at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const gallery = await loadGallery(page);
    const floor = gallery.getByRole("combobox", { name: "Choose floor" });
    await expect(floor).toHaveCount(1);
    await floor.locator('option[value="current"]').evaluate((option) => { option.textContent = "An exceptionally long saved floor display name"; });
    const view = gallery.getByRole("button", { name: "View", exact: true });
    const layers = gallery.getByRole("button", { name: "Layers", exact: true });
    const cluster = gallery.locator(".map-tools");
    const camera = gallery.getByRole("toolbar", { name: "Map camera controls" });
    await selectMapView(gallery, "3D");
    const check = async () => expect(async () => {
      const [f, controls, c, map] = await Promise.all([floor.boundingBox(), cluster.boundingBox(), camera.boundingBox(), gallery.locator(".map-root").boundingBox()]);
      for (const box of [f, controls, c]) expect(box).not.toBeNull();
      expect(f.x + f.width).toBeLessThanOrEqual(controls.x);
      expect(controls.x + controls.width).toBeLessThanOrEqual(map.x + map.width);
      expect(c.x + c.width).toBeLessThanOrEqual(map.x + map.width);
      expect(c.y).toBeGreaterThan(controls.y + controls.height);
      const sheet = gallery.locator(".mobile-sheet");
      if (await sheet.count()) {
        const bounds = await sheet.boundingBox();
        expect(c.y + c.height).toBeLessThanOrEqual(bounds.y);
      }
      expect(f.height).toBeGreaterThanOrEqual(44);
      const buttons = await cluster.getByRole("button").all();
      expect(buttons.length).toBeLessThanOrEqual(4);
      for (const button of buttons) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }).toPass({ timeout: 2000 });
    await check();
    const more = gallery.getByRole("button", { name: "Expand panel" });
    if (await more.count()) {
      await more.click();
      await check();
      await gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("button", { name: "Collapse panel", exact: true }).click();
      await check();
    }
    await page.screenshot({ path: testInfo.outputPath(`synthetic-corners-${width}.png`) });
    await gallery.evaluate((element) => element.setScenario("draw"));
    await expect(floor).toBeVisible();
    await expect(view).toBeVisible();
    await expect(layers).toBeVisible();
    await fitMap(gallery);
    await expect(camera).toHaveCount(0);
    await expect(gallery.getByRole("toolbar", { name: "Draw area tools" })).toBeVisible();
    // Locating hides the floor picker and the map controls.
    await gallery.evaluate((element) => element.setScenario("transition"));
    await expect(floor).toHaveCount(0);
    await expect(view).toHaveCount(0);
    await expect(layers).toHaveCount(0);
  });
}

for (const width of [1024, 1100]) {
  for (const height of [500, 900]) {
    for (const three of [false, true]) {
      for (const selected of three ? [false] : [false, true]) {
        test(`navigation help avoids ${three ? "3D" : "2D"} controls at ${width}x${height}${selected ? " with selected rooms" : ""}`, async ({ page }) => {
          await page.setViewportSize({ width, height });
          const gallery = await loadGallery(page, { scenario: three ? "ready" : "rooms" });
          await gallery.locator(".stage").evaluate((stage, height) => { stage.style.minBlockSize = "0"; stage.style.blockSize = `${height}px`; }, height);
          await gallery.evaluate((element, { three, selected }) => {
            const state = element.getWorkspaceSnapshot();
            element.replaceWorkspaceState({ ...state, view: three ? "three" : "top",
              selection: { ...state.selection, roomIds: selected ? ["room-a", "room-b"] : [] } });
          }, { three, selected });
          const view = gallery.getByRole("button", { name: "View", exact: true });
          await view.click();
          const launcher = gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Map controls", exact: true });
          await launcher.click();
          const help = gallery.getByRole("dialog", { name: "How to move the map", exact: true });
          await expect(help).toBeVisible();
          const helpBox = await help.boundingBox();
          for (const selector of [".map-context", ".map-tools", ".camera-steps", ".map-dock"]) {
            const controls = gallery.locator(selector);
            if (!await controls.count()) continue;
            const box = await controls.boundingBox();
            const overlaps = helpBox.x < box.x + box.width && helpBox.x + helpBox.width > box.x
              && helpBox.y < box.y + box.height && helpBox.y + helpBox.height > box.y;
            expect(overlaps, selector).toBe(false);
          }
          expect(helpBox.height).toBeGreaterThan(44);
          if (!three) {
            await selectMapView(gallery, "2D rooms");
            await expect.poll(async () => (await snapshot(page)).appearance).toBe("rooms");
          } else {
            await gallery.getByRole("button", { name: "Rotate right" }).click();
            await expect.poll(async () => (await snapshot(page)).cameras.three?.yaw ?? null).not.toBeNull();
          }
          // Activating another map control dismisses this non-modal help.
          await expect(help).toHaveCount(0);
          await gallery.getByRole("button", { name: "View", exact: true }).click();
          await gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Map controls", exact: true }).click();
          await expect(help).toBeVisible();
          const close = help.getByRole("button", { name: "Close", exact: true });
          await close.scrollIntoViewIfNeeded();
          await close.click();
          await expect(help).toHaveCount(0);
          await expect(view).toBeFocused();
        });
      }
    }
  }
}

for (const width of [320, 390]) {
  test(`sheet scrim leaves corner controls clickable at ${width}px @mobile`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    // Home exposes both camera modes; room-selection tasks deliberately stay 2D.
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    const sheet = gallery.locator(".mobile-sheet");
    const more = gallery.getByRole("button", { name: "Expand panel" });
    const less = gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("button", { name: "Collapse panel", exact: true });
    for (const detent of ["full", "half", "peek"]) {
      if (detent === "full") await more.click();
      else await less.click();
      await expect(sheet).toHaveAttribute("data-detent", detent);
      await settleSheet(gallery);
      const floor = gallery.getByRole("combobox", { name: "Choose floor", exact: true });
      await floor.evaluate((element) => { element.dataset.clicked = "false"; element.addEventListener("click", () => { element.dataset.clicked = "true"; }, { once: true }); });
      await floor.click();
      await page.keyboard.press("Enter");
      await expect(floor).toHaveAttribute("data-clicked", "true");
      await selectMapView(gallery, "2D photo");
      await expect.poll(async () => (await snapshot(page)).view).toBe("top");
      await selectMapView(gallery, "3D");
      await expect.poll(async () => (await snapshot(page)).view).toBe("three");
      await fitMap(gallery);
      const yaw = (await snapshot(page)).cameras.three?.yaw ?? null;
      await gallery.getByRole("button", { name: "Rotate right" }).click();
      await expect.poll(async () => (await snapshot(page)).cameras.three?.yaw ?? null).not.toBe(yaw);
      await expect(sheet).toHaveAttribute("data-detent", detent);
    }
    await more.click();
    await more.click();
    await settleSheet(gallery);
    const selection = (await snapshot(page)).selection.roomIds;
    const scrim = gallery.locator("matic-map-canvas-v4").getByRole("button", { name: "Collapse panel", exact: true });
    // The left middle of the exposed map has no control; it still dismisses.
    await scrim.click({ position: { x: 4, y: 90 } });
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    expect((await snapshot(page)).selection.roomIds).toEqual(selection);
  });
}

test("keyboard drawing paints erases and restores one centered mark", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "draw" });
  await page.evaluate((tag) => {
    const element = document.querySelector(tag);
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, draw: { ...state.draw, circles: [], undo: [], redo: [], strokeCount: 0, dirty: false } });
  }, GALLERY_TAG);
  const map = gallery.locator(".map-root");
  const canvas = gallery.locator("matic-map-canvas-v4");
  // The keyboard edit guard stays closed until the Draw modules are ready.
  await expect.poll(() => canvas.evaluate((element) => element.drawReady), { timeout: 15_000 }).toBe(true);
  await map.focus();
  await expect(gallery.locator(".keyboard-aim")).toBeVisible();
  // The fitted scene center is the unmapped gap between rooms. Aim onto floor.
  await map.press("ArrowDown");
  await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBe(1);
  const painted = (await snapshot(page)).draw.circles;
  expect((await snapshot(page)).draw.undo).toHaveLength(1);
  await map.press("e");
  await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.circles).toEqual([]);
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).draw.circles).toEqual(painted);
  const beforeButton = (await snapshot(page)).draw.circles;
  await gallery.getByRole("button", { name: "Paint", exact: true }).press("Enter");
  expect((await snapshot(page)).draw.circles).toEqual(beforeButton);
  await map.focus();
  await map.press("ArrowRight");
  await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBe(2);
});

for (const blocked of ["read-only", "unverified", "pending", "out-of-bounds", "unfocused", "no-canvas"]) {
  test(`keyboard drawing ignores ${blocked} targets @safety`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    // The room-colour layer intentionally replaces the point cloud. This
    // safety case needs a published point scene so it can verify drawing is
    // rejected after publication; keep the fixture on the photo layer. Auto
    // detail can draw fewer points after slow camera frames and stays there
    // while the map is idle, so it would never count as published.
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, appearance: "photo", quality: "maximum" });
    });
    const map = gallery.locator(".map-root");
    const renderer = gallery.locator("matic-map-canvas-v4");
    const waitForPublication = (hidden = false) => expect.poll(() => renderer.evaluate((element, { tag, hidden }) => {
      const state = document.querySelector(tag).getWorkspaceSnapshot();
      const scene = state.resources.scene.value;
      const diagnostics = element.rendererDiagnostics();
      const canvas = element.renderRoot.querySelector(".scene-canvas");
      return {
        // True, or the values that were off, so that a failure prints them (PRO-186).
        published: Boolean(scene && diagnostics
          && diagnostics.sceneRevision === scene.revision
          && diagnostics.sourcePoints === scene.total
          && diagnostics.renderedPoints === scene.total)
          || { mode: diagnostics?.mode ?? null, sceneRevision: diagnostics?.sceneRevision ?? null,
            sourcePoints: diagnostics?.sourcePoints ?? null, renderedPoints: diagnostics?.renderedPoints ?? null,
            revision: scene?.revision ?? null, total: scene?.total ?? null },
        cameraEcho: hidden || Boolean(diagnostics && state.draw.zoomPercent === Math.max(100, Math.min(1000,
          Math.round(diagnostics.fitDistance / diagnostics.cameraDistance * 100)))),
        sized: !hidden || (canvas.width === 1 && canvas.height === 1),
      };
    }, { tag: GALLERY_TAG, hidden })).toEqual({ published: true, cameraEcho: true, sized: true });
    await waitForPublication();
    await map.focus();
    await map.press("ArrowDown");
    if (blocked === "out-of-bounds") {
      for (let i = 0; i < 60; i++) await map.press("ArrowRight");
    }
    await page.evaluate(({ tag, blocked }) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state,
        ...(blocked === "read-only" ? { floor: { ...state.floor, readOnly: true } } : {}),
        ...(blocked === "unverified" ? { coherence: "verifying" } : {}),
        ...(blocked === "pending" ? { command: "pending" } : {}),
        ...(blocked === "out-of-bounds" ? { cameras: { ...state.cameras, top: { yaw: 0, pitch: 0, zoom: 1, targetX: 1000, targetZ: 1000 } } } : {}),
      });
    }, { tag: GALLERY_TAG, blocked });
    if (blocked === "unfocused") await gallery.getByRole("button", { name: "Paint", exact: true }).focus();
    if (blocked === "no-canvas") await gallery.locator(".scene-canvas").evaluate((canvas) => { canvas.style.display = "none"; });
    // Initial camera publication is settled; hidden resize need not emit a new camera intent.
    await waitForPublication(blocked === "no-canvas");
    if (blocked === "unfocused") await expect(map).not.toBeFocused();
    else await expect(map).toBeFocused();
    const before = (await snapshot(page)).draw;
    await map.dispatchEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, composed: true });
    expect((await snapshot(page)).draw).toEqual(before);
  });
}

test("zone perimeter closes automatically and supports extending dragging inserting deleting and undo", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "draw" });
  await page.evaluate((tag) => {
    const element = document.querySelector(tag), state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, taskCameras: { ...state.taskCameras, top: { ...state.taskCameras.top, yaw: 0, pitch: 0, zoom: 2, targetX: 2.475, targetZ: -1.975 } },
      draw: { ...state.draw, circles: [], outline: null, undo: [], redo: [], strokeCount: 0, dirty: false } });
  }, GALLERY_TAG);
  await gallery.getByRole("button", { name: "Points", exact: true }).click();
  const canvas = gallery.locator(".scene-canvas");
  // The canvas carries no Points guidance; the panel's one hint does.
  await expect(gallery.locator(".zone-guidance")).toHaveCount(0);
  await expect(gallery.locator(".draw-hint")).toHaveText("Click to add points · right-drag to move the map");
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width * .3 - 45, box.y + box.height * .25 - 40);
  const clear = gallery.getByRole("button", { name: "Clear", exact: true });
  await expect(clear).toBeEnabled();
  expect((await snapshot(page)).draw.circles).toHaveLength(0);
  await clear.click();
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(0);
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(1);
  await clear.click();
  for (const [index, [x, y]] of [[-45, -40], [45, -40], [45, 40], [-45, 40]].entries()) {
    await page.mouse.click(box.x + box.width * .3 + x, box.y + box.height * .25 + y);
    const outline = (await snapshot(page)).draw.outline;
    expect(outline.points).toHaveLength(index + 1);
    expect(outline.closed).toBe(index >= 2);
  }
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(4);
  // An image ancestor flattens these controls out of Safari's native AX tree.
  const accessibleScene = await gallery.locator(".scene-window").ariaSnapshot();
  expect(accessibleScene).toMatch(/^- group /);
  expect(accessibleScene).toContain('button "Point 1"');
  expect(accessibleScene).not.toContain('button "Close zone"');
  await expect.poll(async () => (await snapshot(page)).draw.outline.closed).toBe(true);
  expect((await snapshot(page)).draw.circles.length).toBeGreaterThan(0);
  const closed = (await snapshot(page)).draw.outline;
  await gallery.getByRole("button", { name: "Point 1", exact: true }).click();
  expect((await snapshot(page)).draw.outline).toEqual(closed);
  const before = (await snapshot(page)).draw.outline;
  const first = gallery.getByRole("button", { name: "Point 1", exact: true });
  const unrotated = await first.boundingBox();
  await gallery.locator(".map-root").evaluate(element => {
    for (const [name,rotation] of [["gesturestart",0],["gesturechange",90],["gestureend",90]]) {
      const event=new Event(name,{bubbles:true,cancelable:true}); Object.assign(event,{scale:1,rotation}); element.dispatchEvent(event);
    }
  });
  await expect.poll(async () => (await snapshot(page)).taskCameras.top?.yaw).toBeCloseTo(Math.PI/2);
  const handle = await first.boundingBox();
  expect(Math.hypot(handle.x-unrotated.x,handle.y-unrotated.y)).toBeGreaterThan(10);
  await page.mouse.move(handle.x + 22, handle.y + 22); await page.mouse.down();
  await page.mouse.move(handle.x + 12, handle.y + 17, { steps: 4 }); await page.mouse.up();
  await expect.poll(async () => (await snapshot(page)).draw.outline).not.toEqual(before);
  await first.focus();
  await gallery.getByRole("button", { name: "Insert point", exact: true }).click();
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(5);
  await gallery.getByRole("button", { name: "Point 2", exact: true }).press("Delete");
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(4);
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(5);
  await gallery.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(4);
});
