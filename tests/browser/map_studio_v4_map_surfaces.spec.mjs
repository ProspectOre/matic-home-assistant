import {
  fitMap,
  GALLERY_TAG,
  loadGallery,
  openMapDisplay,
  panelOf,
  patchState,
  selectMapView,
  snapshot,
} from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import {
  canvasOf,
  drag,
  fullMapToggle,
  helpDialog,
  hudOf,
  mapControlsButton,
  openHelp,
  rows,
  viewButton,
} from "./map_studio_v4_map_surface_fixture.mjs";

const optionsMenu = (gallery) => gallery.getByRole("menu", { name: "Map display" });

test("screen-reader-only map text stays clipped and skip links reveal on focus", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  // The shell's polite live region has no role or name, so the class is the only handle.
  const liveRegion = gallery.locator('.root > .ms-sr-only[aria-live="polite"]');
  await expect(liveRegion).toHaveAttribute("aria-atomic", "true");
  const clipped = await liveRegion.evaluate((element) => {
    const style = getComputedStyle(element);
    return { position: style.position, width: style.inlineSize, height: style.blockSize,
      clipPath: style.clipPath, whiteSpace: style.whiteSpace };
  });
  expect(clipped).toEqual({ position: "absolute", width: "1px", height: "1px",
    clipPath: "inset(50%)", whiteSpace: "nowrap" });
  const shellClipped = await gallery.evaluate((element) => {
    const region = element.shadowRoot?.querySelector("matic-map-shell-v4")?.shadowRoot
      // The shell's polite live region has no role or name, so the class is the only handle.
      ?.querySelector('.root > .ms-sr-only[aria-live="polite"]');
    if (!region) return null;
    const style = getComputedStyle(region);
    return { position: style.position, width: style.inlineSize, height: style.blockSize,
      clipPath: style.clipPath, whiteSpace: style.whiteSpace };
  });
  expect(shellClipped).toEqual({ position: "absolute", width: "1px", height: "1px",
    clipPath: "inset(50%)", whiteSpace: "nowrap" });

  const skipLink = gallery.getByRole("button", { name: "Skip to the map", exact: true });
  await skipLink.focus();
  await expect(skipLink).toBeFocused();
  const revealed = await skipLink.evaluate((element) => {
    const style = getComputedStyle(element);
    return { position: style.position, insetBlockStart: style.insetBlockStart,
      insetInlineStart: style.insetInlineStart, clipPath: style.clipPath,
      width: element.getBoundingClientRect().width };
  });
  expect(revealed.position).toBe("absolute");
  expect(revealed.insetBlockStart).not.toBe("auto");
  expect(revealed.insetInlineStart).not.toBe("auto");
  expect(revealed.clipPath).toBe("none");
  expect(revealed.width).toBeGreaterThan(1);
});

test.describe("help", () => {
  test("Help dismissal detaches with its host and works after reconnect", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    await gallery.evaluate((element) => {
      window.__detachedHelpGallery = element;
      element.remove();
    });
    await page.mouse.click(5, 5);
    await page.evaluate(() => {
      document.body.append(window.__detachedHelpGallery);
      delete window.__detachedHelpGallery;
    });
    await expect(helpDialog(gallery)).toBeVisible();
    await fitMap(gallery);
    await expect(helpDialog(gallery)).toHaveCount(0);
  });

  test("an outside touch dismisses Help and still selects the map view @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await viewButton(gallery).tap();
    await mapControlsButton(gallery).tap();
    await expect(helpDialog(gallery)).toBeVisible();
    await selectMapView(gallery, "2D photo");
    await expect(helpDialog(gallery)).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).view).toBe("top");
  });

  test("Help dismisses outside without stealing focus or toggling back open", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    const launcher = await openHelp(gallery);
    const dialog = helpDialog(gallery);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("heading").click();
    await expect(dialog).toBeVisible();
    await canvasOf(gallery).getByRole("button", { name: "View", exact: true }).click();
    const fit = canvasOf(gallery).getByRole("group", { name: "Map view" }).getByRole("button", { name: "Fit map", exact: true });
    await fit.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).view).toBe("three");
  });

  test("empty Home Layers stays styled when workflow downloads are blocked", async ({ page }) => {
    const workflowRequests = [];
    await page.route(/\/chunks\/(?:(?:home|plans|activity)-space|robot-settings)-[^/]+\.js$/u, (route) => {
      workflowRequests.push(route.request().url());
      return route.abort();
    });
    const gallery = await loadGallery(page, { scenario: "home-unpinned", narrow: true });
    await gallery.evaluate((element) => { element.ownerDocument.documentElement.dir = "rtl"; });
    const launcher = gallery.getByRole("button", { name: "Layers", exact: true });
    await launcher.click();
    const menu = gallery.getByRole("group", { name: "Layers" });
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS("position", "absolute");
    await expect(menu).toHaveCSS("display", "grid");
    const names = menu.getByRole("button", { name: /Room names/ });
    await expect(names).toBeVisible();
    expect(await names.locator(".ms-switch").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { width: bounds.width, height: bounds.height };
    })).toEqual({ width: 52, height: 44 });
    const checked = await names.getAttribute("aria-pressed");
    const thumb = names.locator(".ms-switch");
    const inlineStart = () => thumb.evaluate((element) => Number.parseFloat(getComputedStyle(element, "::after").insetInlineStart));
    const before = await inlineStart();
    await names.click();
    await expect(names).toHaveAttribute("aria-pressed", String(checked !== "true"));
    if (checked === "true") await expect.poll(inlineStart).toBeLessThan(before);
    else await expect.poll(inlineStart).toBeGreaterThan(before);
    await names.click();
    await expect(names).toHaveAttribute("aria-pressed", checked);
    await expect.poll(inlineStart).toBe(before);
    await names.focus();
    await expect(names).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(launcher).toBeFocused();
    expect(workflowRequests).toHaveLength(0);
  });

  test("empty Home Help loads its own styled chunk and returns focus without workflow views", async ({ page }) => {
    const workflowRequests = [];
    const helpRequests = [];
    page.on("request", (request) => {
      if (/\/chunks\/(?:(?:home|plans|activity)-space|robot-settings)-/u.test(request.url())) workflowRequests.push(request.url());
      if (request.url().includes("/chunks/map-help-")) helpRequests.push(request.url());
    });
    const gallery = await loadGallery(page, { scenario: "home-unpinned" });
    const help = await openHelp(gallery);
    const dialog = helpDialog(gallery);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("dt")).toHaveCount(3);
    const bounds = await dialog.boundingBox();
    expect(bounds?.width).toBeGreaterThan(0);
    expect(bounds?.height).toBeGreaterThan(0);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(help).toBeFocused();
    expect(helpRequests).toHaveLength(1);
    expect(workflowRequests).toHaveLength(0);
  });

  test("the rail shows ? whenever a map shows and nothing is locating", async ({ page }) => {
    for (const scenario of ["ready", "rooms", "draw", "history"]) {
      const gallery = await loadGallery(page, { scenario });
      await expect(viewButton(gallery), scenario).toBeVisible();
    }
    for (const scenario of ["transition", "empty", "access"]) {
      const gallery = await loadGallery(page, { scenario });
      await expect(viewButton(gallery), scenario).toHaveCount(0);
    }
    const review = await loadGallery(page, { scenario: "area-review-new" });
    await expect(viewButton(review), "area review").toHaveCount(0);
    await expect(canvasOf(review).getByRole("button", { name: "Layers", exact: true })).toHaveCount(0);
    await expect(canvasOf(review).getByRole("button", { name: "Map controls", exact: true })).toBeVisible();

    const retained = await loadGallery(page, { scenario: "ready" });
    const state = await snapshot(page);
    await patchState(retained, {
      coherence: "verifying",
      map: { ...state.map, exactPose: false },
    });
    const canvas = canvasOf(retained);
    await expect(canvas.locator(".scene-window")).toBeVisible();
    await expect(canvas.locator(".map-message")).toHaveCount(0);
    await expect(retained.locator(".now-title")).toHaveText("Locating");
    await canvas.getByRole("button", { name: "View", exact: true }).click();
    await expect(canvas.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Fit map", exact: true })).toBeVisible();
    await canvas.getByRole("button", { name: "Layers", exact: true }).click();
    await expect(canvas.getByRole("group", { name: "Layers" }).getByRole("button", { name: /Room names/ })).toBeVisible();
    await expect(viewButton(retained)).toBeVisible();
  });

  test("short landscape keeps map help visible and in the viewport", async ({ page }) => {
    const gallery = await loadGallery(page, {
      scenario: "ready",
      narrow: true,
      viewport: { width: 844, height: 390 },
    });
    await patchState(gallery, { view: "top" });
    await gallery.locator(".stage").evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    const canvas = canvasOf(gallery);
    await expect(canvas).toHaveAttribute("narrow", "");
    await expect(canvas).toHaveAttribute("data-short", "");
    const panel = panelOf(gallery);
    await expect(panel).toHaveAttribute("data-detent", "full");

    await panel.getByRole("button", { name: "Collapse panel", exact: true }).click();
    await expect(panel).toHaveAttribute("data-detent", "peek");
    const help = await openHelp(gallery);
    const dialog = helpDialog(gallery);
    await expect(dialog).toBeVisible();
    await expect(panel).toHaveAttribute("data-detent", "peek");
    const handleBounds = await panel.locator(".sheet-handle").boundingBox();
    expect(handleBounds).not.toBeNull();
    await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y - 80);
    await page.mouse.up();
    await expect(panel).toHaveAttribute("data-detent", "full");
    await gallery.locator("button.skip-link").nth(1).evaluate((button) => button.click());
    await expect(panel).toHaveAttribute("data-detent", "full");
    expect(await rows(dialog)).toEqual({
      Trackpad: "Scroll to move the map · pinch to zoom · twist to rotate",
      Mouse: "Drag to move the map · wheel to zoom",
      Keyboard: "WASD or arrows to move · +/− to zoom · 0 to fit",
    });
    const bounds = await canvasOf(gallery).locator(".navigation-help").boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds.height).toBeGreaterThan(80);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(844);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(390);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel).toHaveAttribute("data-detent", "full");
    await expect(help).toBeFocused();
  });

  test("short narrow Help stays between the floor/view controls and Fit", async ({ page }) => {
    const gallery = await loadGallery(page, {
      scenario: "ready",
      narrow: true,
      viewport: { width: 390, height: 390 },
    });
    await gallery.locator(".stage").evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    const canvas = canvasOf(gallery);
    await expect(canvas).toHaveAttribute("data-short", "");
    const view = viewButton(gallery);
    const viewBounds = await view.boundingBox();
    const contextBounds = await canvas.locator(".map-context").boundingBox();
    await view.click();
    const panel = canvas.getByRole("group", { name: "Map view" });
    const fit = panel.getByRole("button", { name: "Fit map", exact: true });
    await expect(fit).toBeVisible();
    const panelBounds = await panel.boundingBox();
    const mapBounds = await canvas.locator(".map-root").boundingBox();
    expect(viewBounds).not.toBeNull();
    expect(contextBounds).not.toBeNull();
    expect(panelBounds).not.toBeNull();
    expect(mapBounds).not.toBeNull();
    expect(viewBounds.x).toBeGreaterThanOrEqual(contextBounds.x + contextBounds.width);
    expect(panelBounds.x + panelBounds.width).toBeLessThanOrEqual(mapBounds.x + mapBounds.width);
  });

  test("a fine pointer reads Trackpad, Mouse and Keyboard rows for the one gesture model", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await patchState(gallery, { view: "three" });
    const help = await openHelp(gallery);
    const dialog = helpDialog(gallery);
    await expect(dialog).toHaveAttribute("aria-modal", "false");
    expect(await canvasOf(gallery).evaluate((canvas) => Boolean(canvas.shadowRoot.getElementById("navigation-help")))).toBe(true);
    expect(await rows(dialog)).toEqual({
      Trackpad: "Scroll to move the map · pinch to zoom · twist to rotate",
      Mouse: "Drag to move the map · right-drag or Shift-drag to rotate · wheel to zoom",
      Keyboard: "WASD or arrows to move · Shift+arrows to orbit · +/− to zoom · 0 to fit",
    });
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(help).toBeFocused();
  });

  test("a coarse pointer reads one Touch row and a 44 px Close @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await openHelp(gallery);
    const dialog = helpDialog(gallery);
    expect(await rows(dialog)).toEqual({ Touch: "Drag to move the map · pinch to zoom · twist two fingers to rotate · drag two fingers up or down to tilt" });
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    const box = await close.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(viewButton(gallery)).toBeFocused();
  });

  test("Draw swaps in the drawing rows and the keyboard recipe leaves the panel", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    await expect(panelOf(gallery).getByText(/arrow keys to aim/)).toHaveCount(0);
    await openHelp(gallery);
    const dialog = helpDialog(gallery);
    const paint = await rows(dialog);
    expect(Object.keys(paint)).toEqual(["Trackpad", "Mouse", "Keyboard"]);
    expect(paint.Mouse).toBe("Drag to paint · right-drag or Space-drag to move · wheel to zoom");
    expect(paint.Keyboard).toBe("Focus the map, use arrow keys to aim, then Enter to paint or erase at the crosshair. D selects Paint; E selects Erase.");
    await patchState(gallery, { draw: { ...(await snapshot(page)).draw, tool: "outline" } });
    await expect(dialog.locator("dd").last()).toContainText("press Enter to place points");
    expect((await rows(dialog)).Mouse).toBe("Click to add points · right-drag or Space-drag to move · wheel to zoom");
    await patchState(gallery, { draw: { ...(await snapshot(page)).draw, tool: "erase" } });
    expect((await rows(dialog)).Mouse).toBe("Drag to erase · right-drag or Space-drag to move · wheel to zoom");
    await expect(panelOf(gallery).getByText("Drag to erase · right-drag or Space-drag to move the map", { exact: true })).toBeVisible();
    await patchState(gallery, { draw: { ...(await snapshot(page)).draw, tool: "pan" } });
    const pan = await rows(dialog);
    expect(pan.Mouse).toBe("Drag to move the map · wheel to zoom");
    expect(pan.Keyboard).toBe("Arrow keys to move · +/− to zoom · 0 to fit. D selects Paint; E selects Erase.");
    const canvas = canvasOf(gallery);
    await expect(canvas.locator(".map-root")).toHaveAttribute("aria-describedby", "keyboard-draw-pan-help");
    await expect(canvas.locator("#keyboard-draw-pan-help")).toHaveText(pan.Keyboard);
  });

  test("Draw on a phone reads the touch drawing row @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", narrow: true });
    await openHelp(gallery);
    expect(await rows(helpDialog(gallery))).toEqual({ Touch: "Drag to paint · two fingers to move or zoom" });
    for (const [tool, expected] of [
      ["outline", "Tap to add points · two fingers to move or zoom"],
      ["erase", "Drag to erase · two fingers to move or zoom"],
      ["pan", "Drag to move the map · two fingers to move or zoom"],
    ]) {
      await patchState(gallery, { draw: { ...(await snapshot(page)).draw, tool } });
      expect(await rows(helpDialog(gallery))).toEqual({ Touch: expected });
    }
  });

  test("Escape closes View, then help, then the workflow", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms" });
    await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    const view = gallery.getByRole("button", { name: "View", exact: true });
    await view.focus();
    await page.keyboard.press("Enter");
    await expect(gallery.getByRole("group", { name: "Map view" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(gallery.getByRole("group", { name: "Map view" })).toHaveCount(0);
    await expect(helpDialog(gallery)).toBeVisible();
    await expect(view).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(helpDialog(gallery)).toHaveCount(0);
    await expect(view).toBeFocused();
    expect((await snapshot(page)).workflow).toBe("rooms");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
  });

  test("a plain drag moves the map and Shift-, right- or middle-drag rotates in 3D (D1)", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "ready" });
    await selectMapView(gallery, "3D");
    const bounds = await gallery.locator(".map-root").boundingBox();
    const from = { x: bounds.x + bounds.width * 0.45, y: bounds.y + bounds.height * 0.48 };
    const to = { x: from.x + 90, y: from.y + 45 };
    const three = async () => (await snapshot(page)).cameras.three;
    const moved = (a, b) => Math.hypot(b.targetX - a.targetX, b.targetZ - a.targetZ);

    await drag(page, from, to);
    await expect.poll(async () => Boolean(await three())).toBe(true);
    const afterPan = await three();
    expect(afterPan.yaw).toBeCloseTo(-Math.PI / 4, 3);
    expect(afterPan.pitch).toBeCloseTo(1.12, 3);

    await page.keyboard.down("Shift");
    await drag(page, from, to);
    await page.keyboard.up("Shift");
    const afterShift = await three();
    expect(afterShift.yaw).not.toBeCloseTo(afterPan.yaw, 3);
    expect(moved(afterPan, afterShift)).toBeLessThan(0.001);

    await drag(page, from, to, { button: "right" });
    const afterRight = await three();
    expect(afterRight.yaw).not.toBeCloseTo(afterShift.yaw, 3);

    await drag(page, from, to, { button: "middle" });
    const afterMiddle = await three();
    expect(afterMiddle.yaw).not.toBeCloseTo(afterRight.yaw, 3);

    await drag(page, from, to);
    expect(moved(afterMiddle, await three())).toBeGreaterThan(0.01);

    await selectMapView(gallery, "2D photo");
    await drag(page, from, to, { button: "right" });
    await expect.poll(async () => Boolean((await snapshot(page)).cameras.top)).toBe(true);
    const top = (await snapshot(page)).cameras.top;
    await drag(page, from, to, { button: "right" });
    expect(moved(top, (await snapshot(page)).cameras.top)).toBeGreaterThan(0.01);
  });
});

const exitButton = (gallery) => hudOf(gallery).getByRole("button", { name: "Exit full map", exact: true });

// A browser full screen double: records requests on the shell's root (which
// owns the app, its dialogs and toasts), answers fullscreenchange, and lets a
// test leave full screen from outside.
const installFullscreen = (page) => page.evaluate((tag) => {
  const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
  const app = shell.shadowRoot.querySelector(".root");
  let current = null;
  window.__fs = { requests: 0, exits: 0 };
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => current });
  Element.prototype.requestFullscreen = async function requestFullscreen() {
    window.__fs.requests += this === app ? 1 : 0;
    current = this;
    document.dispatchEvent(new Event("fullscreenchange"));
  };
  document.exitFullscreen = async () => {
    window.__fs.exits += 1;
    current = null;
    document.dispatchEvent(new Event("fullscreenchange"));
  };
  window.__fs.leave = () => { current = null; document.dispatchEvent(new Event("fullscreenchange")); };
}, GALLERY_TAG);

test.describe("Full map", () => {
  for (const narrow of [false, true]) {
    test(`the toggle is pressed in Full map and the pill holds the status and Exit${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow, viewport: narrow ? null : { width: 1024, height: 768 } });
      const toggle = fullMapToggle(gallery);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(toggle).not.toHaveAttribute("aria-expanded", /.*/);
      await expect(gallery.getByRole("button", { name: /cleaning panel/ })).toHaveCount(0);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(panelOf(gallery)).toBeHidden();
      const hud = hudOf(gallery);
      await expect(hud).toContainText("Docked");
      await expect(exitButton(gallery)).toBeVisible();
      await expect(toggle).toBeFocused();
      await exitButton(gallery).click();
      await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(toggle).toBeFocused();
      await expect(panelOf(gallery)).toBeVisible();
    });
  }

  test("every exit lands on the toggle and closes precision and help", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    // Browser full screen is stubbed: a real one would turn Escape into
    // its own exit, which the @safety test covers.
    await installFullscreen(page);
    const toggle = fullMapToggle(gallery);
    await toggle.click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(helpDialog(gallery)).toHaveCount(0);
    expect((await snapshot(page)).fullMap).toBe(true);
    await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    await patchState(gallery, { precisionOpen: true });
    await exitButton(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
    expect((await snapshot(page)).precisionOpen).toBe(false);
    await expect(helpDialog(gallery)).toHaveCount(0);
    await expect(toggle).toBeFocused();
    expect((await snapshot(page)).workflow).toBe("draw");

    await toggle.click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await toggle.press("Escape");
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
    await expect(toggle).toBeFocused();
  });

  test("a working robot keeps Stop in the pill and cold-start Locating keeps Stop and Exit with its canvas explanation", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(gallery).click();
    const hud = hudOf(gallery);
    await expect(hud.getByRole("button")).toHaveText(["Pause", /Stop/, "Exit full map"]);
    await expect(hud.getByRole("button", { name: "Stop cleaning" })).toHaveClass(/ms-btn--danger/);

    const locating = await loadGallery(page, { scenario: "full-map-locating", viewport: { width: 1024, height: 768 } });
    await expect(hudOf(locating).getByRole("button")).toHaveText(["Exit full map"]);
    await expect(locating.locator(".map-message")).toContainText("Locating");
  });

  test("entering asks the browser for full screen, leaving releases it, and an outside exit leaves Full map @safety", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    await installFullscreen(page);
    const toggle = fullMapToggle(gallery);
    await toggle.click();
    await expect.poll(() => page.evaluate(() => window.__fs.requests)).toBe(1);
    expect((await snapshot(page)).fullMap).toBe(true);
    await exitButton(gallery).click();
    await expect.poll(() => page.evaluate(() => window.__fs.exits)).toBe(1);
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);

    await toggle.click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await page.evaluate(() => window.__fs.leave());
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
    await expect(toggle).toBeFocused();
    expect(await page.evaluate(() => window.__fs.exits)).toBe(1);

    await openMapDisplay(gallery);
    await expect(optionsMenu(gallery).getByRole("menuitem")).toHaveText(["Map zoom"]);
  });

  // Map details is a row of robot settings, so Full map reaches it by the robot's name too.
  test("the robot's name leaves Full map for robot settings and Map details", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    await installFullscreen(page);
    await fullMapToggle(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await gallery.locator(".robot-name").click();
    await expect.poll(async () => {
      const state = await snapshot(page);
      return [state.fullMap, state.workflow];
    }).toEqual([false, "robot"]);
    expect(await page.evaluate(() => window.__fs.exits)).toBe(1);
    await expect(gallery.getByRole("heading", { level: 2, name: "Robot", exact: true })).toBeFocused();
    await expect(gallery.getByRole("button", { name: /^Map details/ })).toBeVisible();

    // From robot settings in Full map, the robot's name still leaves Full map.
    await fullMapToggle(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await gallery.locator(".robot-name").click();
    await expect.poll(async () => {
      const state = await snapshot(page);
      return [state.fullMap, state.workflow];
    }).toEqual([false, "robot"]);
    await expect(fullMapToggle(gallery)).toBeFocused();
  });

  test("the pill is content-sized at the bottom inline-end on wide and the Draw dock sits above it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(gallery).click();
    const hud = hudOf(gallery);
    const canvas = await canvasOf(gallery).boundingBox();
    let box = await hud.boundingBox();
    expect(canvas.x + canvas.width - (box.x + box.width)).toBeLessThanOrEqual(12.5);
    expect(canvas.y + canvas.height - (box.y + box.height)).toBeLessThanOrEqual(12.5);
    expect(box.width).toBeLessThan(24 * 16);

    const draw = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(draw).click();
    await expect(hudOf(draw)).toBeVisible();
    const dock = await draw.getByRole("toolbar", { name: "Draw area tools" }).boundingBox();
    box = await hudOf(draw).boundingBox();
    expect(dock.y + dock.height).toBeLessThanOrEqual(box.y);
    const help = await viewButton(draw).boundingBox();
    expect(help.y + help.height).toBeLessThanOrEqual(box.y);
  });

  test("the pill spans the phone's width minus the gutters and its Exit is 44 px @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "full-map", narrow: true });
    const hud = hudOf(gallery);
    const box = await hud.boundingBox();
    expect(box.width).toBeCloseTo(390 - 24, 0);
    const exit = await exitButton(gallery).boundingBox();
    expect(exit.height).toBeGreaterThanOrEqual(44);
    expect(exit.width).toBeGreaterThanOrEqual(44);
  });

  test("a fitted map stays fitted across the toggle and a moved one keeps its target (framed bounds)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    await selectMapView(gallery, "3D");
    await fitMap(gallery);
    const three = async () => (await snapshot(page)).cameras.three;
    const renderer = () => canvasOf(gallery).evaluate((canvas) => canvas.rendererDiagnostics());
    await expect.poll(async () => (await renderer()).fitActive).toBe(true);
    const fitted = await renderer();
    expect(fitted.cameraDistance).toBeCloseTo(fitted.fitDistance, 6);
    const width = (await canvasOf(gallery).boundingBox()).width;
    await fullMapToggle(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    // The wider canvas keeps the framed map: the camera sits at its fit distance.
    await expect.poll(async () => (await canvasOf(gallery).boundingBox()).width).toBeGreaterThan(width);
    await page.waitForTimeout(100);
    const refitted = await renderer();
    expect(refitted.fitActive).toBe(true);
    expect(refitted.cameraDistance).toBeCloseTo(refitted.fitDistance, 6);
    await exitButton(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);

    const bounds = await gallery.locator(".map-root").boundingBox();
    const from = { x: bounds.x + bounds.width * 0.45, y: bounds.y + bounds.height * 0.48 };
    await drag(page, from, { x: from.x + 80, y: from.y + 30 });
    await expect.poll(async () => (await renderer()).fitActive).toBe(false);
    const moved = await three();
    const movedDistance = (await renderer()).cameraDistance;
    await fullMapToggle(gallery).click();
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(true);
    await page.waitForTimeout(100);
    const after = await three();
    expect(after.targetX).toBeCloseTo(moved.targetX, 4);
    expect(after.targetZ).toBeCloseTo(moved.targetZ, 4);
    expect(after.yaw).toBeCloseTo(moved.yaw, 4);
    expect((await renderer()).cameraDistance).toBeCloseTo(movedDistance, 6);
  });
});
