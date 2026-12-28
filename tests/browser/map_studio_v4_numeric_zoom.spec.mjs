import { fitMap, openMapDisplay, selectMapView, settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";

const tag = "matic-map-studio-gallery-v0-4-0";
async function mount(page, scenario, narrow) {
  await page.setViewportSize(narrow ? { width: 390, height: 844 } : { width: 1180, height: 760 });
  await page.goto("/");
  await page.evaluate(async ({ tag, scenario, narrow }) => {
    await import("/map_studio_v4-review/review.js");
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = scenario;
    gallery.narrow = narrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag, scenario, narrow });
  return page.locator(tag);
}
const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), tag);
const percent = (canvas) => canvas.evaluate((element) => {
  const d = element.rendererDiagnostics();
  return d.fitDistance / d.cameraDistance * 100;
});
async function openZoom(gallery) {
  const menu = await openMapDisplay(gallery);
  await menu.getByRole("menuitem", { name: "Map zoom", exact: true }).click();
  return gallery.getByRole("dialog", { name: "Map zoom", exact: true });
}

for (const mode of ["top", "three"]) for (const narrow of [false, true]) {
  test(`numeric zoom shares the ${mode} camera and Fit${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await mount(page, "ready", narrow);
    await selectMapView(gallery, mode === "top" ? "2D photo" : "3D");
    const canvas = gallery.locator(".map-canvas");
    await fitMap(gallery);
    const dialog = await openZoom(gallery);
    const input = dialog.getByLabel("Map zoom percent", { exact: true });
    await expect(input).toBeFocused();
    await expect(gallery.getByRole("button", { name: "Map display", exact: true })).toHaveAttribute("aria-haspopup", "dialog");
    for (const value of [100, 400, 1000]) {
      await dialog.getByRole("button", { name: `${value}%`, exact: true }).click();
      await expect.poll(() => percent(canvas)).toBeCloseTo(value, 5);
      await expect(input).toHaveValue(String(value));
      const state = await snapshot(page);
      expect(state.cameras[mode].zoom).toBe(value / 100);
    }
    await input.fill("375");
    await input.press("Enter");
    await expect.poll(() => percent(canvas)).toBeCloseTo(375, 5);
    await input.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Map display", exact: true })).toBeFocused();
    await expect.poll(() => percent(canvas)).toBeCloseTo(375, 5);
  });
}

test("Draw keeps its draft when Robot settings is declined, and keyboard and touch zoom only change magnification @mobile", async ({ page }) => {
  const gallery = await mount(page, "draw", true);
  await settleWorkspace(gallery);
  const before = await snapshot(page);
  expect(before.draw.dirty).toBe(true);
  const canvas = gallery.locator(".map-canvas");
  const map = canvas.locator(".map-root");
  const initialZoom = before.draw.zoomPercent;
  await map.focus();
  await page.keyboard.press("+");
  await expect.poll(() => snapshot(page).then((state) => state.draw.zoomPercent)).toBeGreaterThan(initialZoom);
  expect((await snapshot(page)).draw.circles).toEqual(before.draw.circles);

  await settleWorkspace(gallery);
  const box = await map.boundingBox();
  await map.evaluate((element, box) => {
    // Synthetic pointer events do not register active browser contacts for capture.
    element.setPointerCapture = () => {};
    element.releasePointerCapture = () => {};
    const send = (type, pointerId, x) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true, pointerId, pointerType: "touch",
      isPrimary: pointerId === 11, button: 0, clientX: x, clientY: box.y + box.height / 2,
    }));
    send("pointerdown", 11, box.x + box.width / 2 - 50);
    send("pointerdown", 12, box.x + box.width / 2 + 50);
    send("pointermove", 11, box.x + box.width / 2 - 70);
    send("pointermove", 12, box.x + box.width / 2 + 70);
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return frame().then(() => {
      send("pointerup", 11, box.x + box.width / 2 - 70);
      send("pointerup", 12, box.x + box.width / 2 + 70);
    });
  }, box);
  await expect.poll(() => snapshot(page).then((state) => state.draw.zoomPercent)).toBeGreaterThan(initialZoom * 1.25);
  const zoomed = await snapshot(page);
  expect(zoomed.draw.dirty).toBe(true);
  expect(zoomed.draw.circles).toEqual(before.draw.circles);

  await gallery.locator(".robot-name").click();
  const discard = gallery.getByRole("dialog", { name: "Unsaved changes" });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "draw", draw: { dirty: true, circles: before.draw.circles } });
});

test("numeric zoom rejects invalid input and closes without losing camera state", async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  const canvas = gallery.locator(".map-canvas");
  const dialog = await openZoom(gallery);
  const input = dialog.getByLabel("Map zoom percent", { exact: true });
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  for (const value of ["", "99", "1001", "375.5"]) {
    await input.fill(value);
    await input.press("Enter");
    await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
    expect(await input.evaluate((element) => element.checkValidity())).toBe(false);
  }
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
});

for (const mode of ["2D", "3D"]) test(`open numeric zoom holds through viewport changes without replacing an edit in ${mode}`, async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  await selectMapView(gallery, mode === "2D" ? "2D photo" : "3D");
  const canvas = gallery.locator(".map-canvas");
  const dialog = await openZoom(gallery);
  // Keep the perspective viewport narrower than its height without crossing a shell breakpoint.
  if (mode === "3D") await gallery.locator(".stage").evaluate(element => { element.style.blockSize = "1400px"; });
  const input = dialog.getByLabel("Map zoom percent", { exact: true });
  const output = dialog.getByLabel("Current zoom", { exact: true });
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  const fitDistance = () => canvas.evaluate(element => element.rendererDiagnostics().fitDistance);
  const resize = async (width) => {
    const before = await fitDistance();
    await page.setViewportSize({ width, height: 760 });
    await expect.poll(fitDistance).not.toBeCloseTo(before, 2);
  };
  await resize(1100);
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  await expect(output).toHaveText("400%");
  await expect(input).toHaveValue("400");

  await input.fill("375");
  await resize(1080);
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  await expect(output).toHaveText("400%");
  await expect(input).toHaveValue("375");
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect.poll(() => percent(canvas)).toBeCloseTo(375, 5);
});

test("Map zoom closes when keyboard or pointer focus leaves its controls", async ({ page, browserName }) => {
  const gallery = await mount(page, "ready", false);
  let dialog = await openZoom(gallery);
  const nextControl = gallery.getByRole("button", { name: /^Regenerate room labels/u });
  const display = gallery.getByRole("button", { name: "Map display", exact: true });

  await dialog.getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(nextControl).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(display).toHaveAttribute("aria-expanded", "false");

  await display.click();
  const menu = gallery.getByRole("menu", { name: "Map display", exact: true });
  await menu.getByRole("menuitem", { name: "Map zoom", exact: true }).click();
  dialog = gallery.getByRole("dialog", { name: "Map zoom", exact: true });
  await gallery.locator(".robot-name").click();
  await expect(dialog).toHaveCount(0);
  await expect(display).toHaveAttribute("aria-expanded", "false");

  dialog = await openZoom(gallery);
  await dialog.getByLabel("Map zoom percent", { exact: true }).evaluate((input) => input.blur());
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("numeric zoom stays accurate through fitted resizing, host reconnect and reopening @safety", async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  await selectMapView(gallery, "2D photo");
  const canvas = gallery.locator(".map-canvas");
  let dialog = await openZoom(gallery);
  const fitBefore = await canvas.evaluate(element => element.rendererDiagnostics().fitDistance);
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect.poll(() => canvas.evaluate(element => element.rendererDiagnostics().fitDistance)).not.toBeCloseTo(fitBefore, 2);
  await expect.poll(() => percent(canvas)).toBeCloseTo(100, 5);
  await expect(dialog.getByLabel("Current zoom", { exact: true })).toHaveText("100%");
  await expect(dialog.getByLabel("Map zoom percent", { exact: true })).toHaveValue("100");

  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  await gallery.evaluate(element => { window.__detachedZoomGallery = element; element.remove(); });
  await page.setViewportSize({ width: 1080, height: 760 });
  await page.evaluate(() => { document.body.append(window.__detachedZoomGallery); delete window.__detachedZoomGallery; });
  await expect(dialog).toBeVisible();
  await expect.poll(() => canvas.evaluate(element => element.rendererDiagnostics()?.sceneRevision)).not.toBeNull();
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  const zoomedWidth = await canvas.evaluate(element => element.clientWidth);
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect.poll(() => canvas.evaluate(element => element.clientWidth)).toBeLessThan(zoomedWidth);
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  await expect(dialog.getByLabel("Current zoom", { exact: true })).toHaveText("400%");

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 1180, height: 760 });
  dialog = await openZoom(gallery);
  await expect(dialog.getByLabel("Current zoom", { exact: true })).toHaveText(`${Math.round(await percent(canvas))}%`);
});

for (const narrow of [false, true]) test(`numeric zoom stays reachable in compact RTL forced colors${narrow ? " @mobile" : ""}`, async ({ page }) => {
  const gallery = await mount(page, "ready", narrow);
  await page.setViewportSize({ width: 320, height: 256 });
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.evaluate(() => { document.documentElement.dir = "rtl"; });
  const menu = await openMapDisplay(gallery);
  await menu.getByRole("menuitem", { name: "Map zoom", exact: true }).click();
  const dialog = gallery.getByRole("dialog", { name: "Map zoom", exact: true });
  const box = await dialog.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.y + box.height).toBeLessThanOrEqual(256);
  for (const button of await dialog.getByRole("button").all()) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await dialog.getByRole("button", { name: "1000%", exact: true }).click();
  await expect.poll(() => percent(gallery.locator(".map-canvas"))).toBeCloseTo(1000, 5);
  await page.screenshot({ path: test.info().outputPath("compact-zoom.png") });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("numeric zoom is absent without an admitted visible map", async ({ page }) => {
  const gallery = await mount(page, "map-unavailable", false);
  await expect(await openMapDisplay(gallery)).toBeVisible();
  await expect(gallery.getByRole("menuitem", { name: "Map zoom", exact: true })).toHaveCount(0);
});

test("out-of-range gesture zoom remains visible without an invalid prefilled entry", async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  const canvas = gallery.locator(".map-canvas");
  await canvas.locator(".map-root").press("-");
  const actual = await percent(canvas);
  expect(actual).toBeLessThan(100);
  const dialog = await openZoom(gallery);
  await expect(dialog.getByLabel("Current zoom", { exact: true })).toHaveText(`${Math.round(actual)}%`);
  await expect(dialog.getByLabel("Map zoom percent", { exact: true })).toHaveValue("");
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
});

test("leaving saved history for Map display preserves saved camera preferences", async ({ page }) => {
  const gallery = await mount(page, "history", false);
  await settleWorkspace(gallery);
  const before = await snapshot(page);
  const savedCamera = { yaw: -Math.PI / 4, pitch: 1.12, zoom: 1.25, targetX: 0.1, targetZ: -0.1 };
  await gallery.evaluate(async (element, camera) => {
    const state = element.getWorkspaceSnapshot();
    const view = state.view;
    element.replaceWorkspaceState({ ...state, historyCameras: { ...state.historyCameras, [view]: camera }, view: view === "three" ? "top" : "three" });
    await element.updateComplete;
    const switched = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...switched, view });
    await element.updateComplete;
  }, savedCamera);
  await expect.poll(() => percent(gallery.locator(".map-canvas"))).toBeCloseTo(125, 5);
  const prepared = await snapshot(page);
  expect(prepared.historyCameras[prepared.view]).toEqual(savedCamera);
  const dialog = await openZoom(gallery);
  const opened = await snapshot(page);
  expect(opened.dataMode).toBe("live");
  expect(opened.historyCameras).toEqual(prepared.historyCameras);
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  const after = await snapshot(page);
  expect(after.cameras[after.view].zoom).toBe(4);
  expect(after.historyCameras).toEqual(prepared.historyCameras);
  expect(before.dataMode).toBe("history");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
});

test("numeric zoom remains available with Room colors and matching popup semantics", async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  await selectMapView(gallery, "2D photo");
  await selectMapView(gallery, "2D rooms");
  const canvas = gallery.locator(".map-canvas");
  await expect.poll(() => canvas.evaluate(element => element.rendererDiagnostics().renderedPoints)).toBe(0);
  const dialog = await openZoom(gallery);
  await expect(gallery.getByRole("button", { name: "Map display", exact: true })).toHaveAttribute("aria-haspopup", "dialog");
  await dialog.getByRole("button", { name: "400%", exact: true }).click();
  await expect.poll(() => percent(canvas)).toBeCloseTo(400, 5);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const menu = await openMapDisplay(gallery);
  await expect(gallery.getByRole("button", { name: "Map display", exact: true })).toHaveAttribute("aria-haspopup", "menu");
  await expect(menu).toBeVisible();
});

for (const [width, depth] of [[1, 1], [10, 1]]) test(`numeric presets persist on a ${width} by ${depth} meter map`, async ({ page }) => {
  const gallery = await mount(page, "ready", false);
  await page.setViewportSize({ width: 1000, height: 300 });
  await page.evaluate(({ tag, width, depth }) => {
    const gallery = document.querySelector(tag);
    const state = gallery.getWorkspaceSnapshot();
    const scene = state.resources.scene.value;
    gallery.replaceWorkspaceState({ ...state, resources: { ...state.resources, scene: { ...state.resources.scene, value: {
      ...scene, revision: scene.revision + 1, metadata: { ...scene.metadata, metersPerCell: 0.05, span: [width * 20, depth * 20] },
    } } } });
  }, { tag, width, depth });
  const canvas = gallery.locator(".map-canvas");
  for (const mode of ["2D", "3D"]) {
    await selectMapView(gallery, mode === "2D" ? "2D photo" : "3D");
    const dialog = await openZoom(gallery);
    for (const value of [100, 400, 1000]) {
      await dialog.getByRole("button", { name: `${value}%`, exact: true }).click();
      await expect.poll(() => percent(canvas)).toBeCloseTo(value, 5);
    }
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await selectMapView(gallery, mode === "2D" ? "3D" : "2D photo");
    await selectMapView(gallery, mode === "2D" ? "2D photo" : "3D");
    await expect.poll(() => percent(canvas)).toBeCloseTo(1000, 5);
  }
});

test("Map display expands inline and the next settings row opens with one tap @mobile", async ({ page }) => {
  const gallery = await mount(page, "ready", true);
  const menu = await openMapDisplay(gallery);
  const storage = gallery.getByRole("button", { name: /^Map history/ });
  const efficient = menu.getByRole("menuitemradio", { name: "Efficient", exact: true });
  await expect(efficient).toHaveAccessibleDescription("Less detail for smoother movement");
  await efficient.tap();
  await expect(efficient).toBeChecked();
  const box = await menu.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual((await storage.boundingBox()).y + 1);
  await storage.tap();
  await expect(storage).toHaveAttribute("aria-expanded", "true");
  await expect(menu).toHaveCount(0);
});

test("docked map keeps layer controls available without an unusable ride button @mobile", async ({ page }) => {
  const gallery = await mount(page, "ready", true);
  await gallery.getByRole("button", { name: "Map options", exact: true }).tap();
  await expect(gallery.getByRole("heading", { name: "Layers" })).toBeVisible();
  await expect(gallery.locator("[data-ride-along]")).toHaveCount(0);
  await expect(gallery.locator("[data-layer-control=trail]")).toBeInViewport();
});
