import { textContrastRatios } from "./text-contrast.mjs";
import {
  GALLERY_TAG,
  loadGallery,
  panelOf,
  patchState,
  selectMapView,
  snapshot,
} from "./map_studio_v4_gallery.mjs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  brushOf,
  canvasOf,
  chipOf,
  drag,
  floorSnapshots,
  formatted,
  fullMapToggle,
  helpDialog,
  hudOf,
  openHelp,
  precisionOf,
  rows,
  viewButton,
} from "./map_studio_v4_map_surface_fixture.mjs";

// The open surfaces and the themed
// Draw and History states carry no serious or critical axe finding.
const axeFindings = (results) => results.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.flat().join(" >> ")).join(" | ")}`);

const expectNoSeriousFinding = async (page, { forced = false } = {}) => {
  // Linux WebKit's emulated forced colours fail axe's contrast rule,
  // so under forced colors that rule is replaced by the style checks.
  const builder = new AxeBuilder({ page });
  const { violations, incomplete } = await (forced ? builder.disableRules(["color-contrast"]) : builder).analyze();
  expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
  expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
};

test.describe("Accessibility", () => {
  test("Draw with help open at 390 has no serious axe finding @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", narrow: true });
    await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    await expectNoSeriousFinding(page);
  });

  test("Draw with precision docked at 1024 has no serious axe finding", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await patchState(gallery, { precisionOpen: true });
    await expect(precisionOf(panelOf(gallery))).toBeVisible();
    await expect(gallery.locator(".action-bar .ms-btn--primary")).toHaveCSS("transition-property", "border-color");
    await expectNoSeriousFinding(page);
  });

  test("Full map with the pill at 390 has no serious axe finding @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "full-map-cleaning", narrow: true });
    await expect(hudOf(gallery).getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expectNoSeriousFinding(page);
  });

  for (const [label, setup] of [
    ["dark", (page) => page.emulateMedia({ colorScheme: "dark" })],
    // The parsed <html> replaces the one an init script would set dir on, so
    // the direction is set once the page is up.
    ["RTL", (page) => page.evaluate(() => { document.documentElement.dir = "rtl"; })],
    ["forced colors", (page) => page.emulateMedia({ forcedColors: "active" })],
  ]) {
    const rtl = label === "RTL";
    const load = async (page, scenario) => {
      if (!rtl) await setup(page);
      const gallery = await loadGallery(page, { scenario, narrow: true });
      if (rtl) await setup(page);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).direction)).toBe(rtl ? "rtl" : "ltr");
      return gallery;
    };

    test(`Draw at 390 in ${label} has no serious axe finding and keeps Undo first in reading order @mobile`, async ({ page }) => {
      const gallery = await load(page, "draw");
      const undo = gallery.getByRole("button", { name: "Undo", exact: true });
      const redo = gallery.getByRole("button", { name: "Redo", exact: true });
      await expect(undo).toBeVisible();
      await expectNoSeriousFinding(page, { forced: label === "forced colors" });
      // Undo precedes Redo along the reading direction and its arrow turns
      // with it (MS-DRAW-06).
      const [undoBox, redoBox] = [await undo.boundingBox(), await redo.boundingBox()];
      if (rtl) expect(undoBox.x).toBeGreaterThan(redoBox.x);
      else expect(undoBox.x).toBeLessThan(redoBox.x);
      expect(await undo.locator(".ms-icon").evaluate((icon) => getComputedStyle(icon).scale)).toBe(rtl ? "-1 1" : "none");
    });

    test(`History at 390 in ${label} has no serious axe finding and keeps the chip${label === "forced colors" ? " bordered" : ""} @mobile`, async ({ page }) => {
      const gallery = await load(page, "history-floors");
      const chip = chipOf(gallery);
      await expect(chip).toBeVisible();
      if (label === "dark") {
        const retry = gallery.getByRole("button", { name: "Retry access", exact: true });
        await expect(retry).toBeVisible();
        expect((await textContrastRatios(retry))[0]).toBeGreaterThanOrEqual(4.5);
      }
      await expectNoSeriousFinding(page, { forced: label === "forced colors" });
      if (label === "forced colors") expect(await chip.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
    });
  }

  test("History archive access action keeps measured contrast at 390 in light @mobile", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    const gallery = await loadGallery(page, { scenario: "history-floors", narrow: true });
    const retry = gallery.getByRole("button", { name: "Retry access", exact: true });
    await expect(retry).toBeVisible();
    expect((await textContrastRatios(retry))[0]).toBeGreaterThanOrEqual(4.5);
    await expectNoSeriousFinding(page);
  });
});

// The sheet detent and the status title are announced once each through
// the shell's polite region, in the host's language; the chip and pill are
// plain content with no live role of their own.
test.describe("Announcements", () => {
  const GERMAN = { v4_workspace_height_half: "Bedienfeld, halbe Höhe", v4_workspace_height_full: "Bedienfeld, volle Höhe", v4_cleaning: "Reinigt" };
  const speakGerman = (gallery) => gallery.evaluate((element, templates) => {
    const prefix = "component.matic_robot.common.";
    window.__announced = [];
    const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
    shell.localize = (key) => templates[key.slice(prefix.length)] ?? key;
    // The shell's polite live region has no role or name, so the class is the only handle.
    const region = shell.shadowRoot.querySelector('.root > .ms-sr-only[aria-live="polite"]');
    new MutationObserver(() => { if (region.textContent.trim()) window.__announced.push(region.textContent.trim()); })
      .observe(region, { childList: true, characterData: true, subtree: true });
  }, GERMAN);
  const announced = (page) => page.evaluate(() => window.__announced);

  test("a detent change and a status change are each announced once, translated @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await expect(gallery.locator(".mobile-sheet")).toHaveAttribute("data-detent", "half");
    await speakGerman(gallery);
    await gallery.getByRole("button", { name: "Expand panel" }).click();
    await expect(gallery.locator(".mobile-sheet")).toHaveAttribute("data-detent", "full");
    await expect.poll(() => announced(page)).toEqual(["Bedienfeld, volle Höhe"]);
    await patchState(gallery, { activity: "cleaning" });
    await expect.poll(() => announced(page)).toEqual(["Bedienfeld, volle Höhe", "Reinigt"]);
    await patchState(gallery, { activity: "cleaning", batteryPercent: 60 });
    await page.waitForTimeout(200);
    expect(await announced(page)).toEqual(["Bedienfeld, volle Höhe", "Reinigt"]);
  });

  test("the chip and the pill carry no live role", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", viewport: { width: 1024, height: 768 } });
    const chip = chipOf(gallery);
    await expect(chip).toBeVisible();
    expect(await chip.evaluate((element) => [element.getAttribute("role"), element.getAttribute("aria-live"), element.closest("[aria-live], [role=status], [role=alert]")])).toEqual([null, null, null]);
    const full = await loadGallery(page, { scenario: "full-map-cleaning", viewport: { width: 1024, height: 768 } });
    const hud = hudOf(full);
    await expect(hud).toBeVisible();
    expect(await hud.evaluate((element) => [element.getAttribute("aria-live"), element.querySelector("[aria-live], [role=status], [role=alert]")])).toEqual([null, null]);
  });
});

const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const dispatchIntent = (page, detail) => page.evaluate(({ tag, detail }) => {
  const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
  shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
}, { tag: GALLERY_TAG, detail });

test.describe("Final review", () => {
  test("entering Full map closes the brush settings, so Brush never says expanded over nothing", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await brushOf(canvasOf(gallery)).click();
    await expect(brushOf(canvasOf(gallery))).toHaveAttribute("aria-expanded", "true");
    await fullMapToggle(gallery).click();
    await expect.poll(async () => (await snapshot(page)).precisionOpen).toBe(false);
    await expect(brushOf(canvasOf(gallery))).toHaveAttribute("aria-expanded", "false");
    // The first Escape now leaves Full map, not an invisible layer.
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).fullMap).toBe(false);
  });

  test("the pill holds the Now bar's actions and Exit, never the screen's primary", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(gallery).click();
    const hud = hudOf(gallery);
    await expect(hud.getByRole("button")).toHaveText(["Exit full map"]);
    await patchState(gallery, { activity: "cleaning" });
    await expect(hud.getByRole("button")).toHaveText(["Pause", /Stop/, "Exit full map"]);
    await patchState(gallery, { activity: "paused" });
    await expect(hud.getByRole("button")).toHaveText([/^Resume/, /Stop/, "Exit full map"]);
  });

  test("the area review hides the 3D/2D and map style switches it cannot honour", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved", viewport: { width: 1024, height: 768 } });
    await expect(gallery.getByRole("button", { name: "View", exact: true })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Layers", exact: true })).toHaveCount(0);
  });

  test("closing map menus for the area review does not reopen them when leaving", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1024, height: 768 } });
    const view = viewButton(gallery);
    await view.click();
    await expect(gallery.getByRole("group", { name: "Map view" })).toBeVisible();
    const before = await snapshot(page);
    await patchState(gallery, { workflow: "areaReview" });
    await expect(view).toHaveCount(0);
    await patchState(gallery, { workflow: before.workflow });
    await expect(view).toBeVisible();
    await expect(view).toHaveAttribute("aria-expanded", "false");
  });

  test("Points keeps one hint, in the panel, and its handles never cover the rail's ? on a phone @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw-points", narrow: true });
    await expect(canvasOf(gallery).locator(".zone-guidance")).toHaveCount(0);
    await expect(canvasOf(gallery).getByText("Place points around the area")).toHaveCount(0);
    await expect(gallery.locator(".mobile-sheet").getByText("Tap to add points · two fingers to move the map")).toBeVisible();
    const help = await openHelp(gallery);
    await expect(helpDialog(gallery)).toBeVisible();
    await page.keyboard.press("Escape");
    // Select a point: its action bar sits above the rail's bottom row.
    const state = await snapshot(page);
    await patchState(gallery, { draw: { ...state.draw, outline: { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] } } });
    await canvasOf(gallery).getByRole("button", { name: "Point 1", exact: true }).tap();
    const actions = canvasOf(gallery).locator(".zone-point-actions");
    await expect(actions).toBeVisible();
    expect(intersects(await actions.boundingBox(), await help.boundingBox())).toBe(false);
  });

  test("area outline points can be repositioned with labeled numeric controls and reject off-map coordinates", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw-points", viewport: { width: 1024, height: 768 } });
    const outline = { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] };
    await patchState(gallery, { draw: { ...(await snapshot(page)).draw, outline } });
    await canvasOf(gallery).getByRole("button", { name: "Point 1", exact: true }).click();
    const x = canvasOf(gallery).getByRole("spinbutton", { name: "X coordinate for point 1 in meters" });
    const y = canvasOf(gallery).getByRole("spinbutton", { name: "Y coordinate for point 1 in meters" });
    await expect(x).toHaveValue("1");
    await expect(y).toHaveValue("1");
    await x.fill("1.25");
    await x.press("Tab");
    await expect.poll(async () => (await snapshot(page)).draw.outline.points[0].x).toBe(1.25);
    await x.fill("999");
    await x.press("Tab");
    await expect.poll(async () => (await snapshot(page)).draw.outline.points[0].x).toBe(1.25);
    await expect(canvasOf(gallery).getByRole("status").filter({ hasText: "Keep the point on the mapped floor." })).toBeVisible();
  });

  test("a draw overlay failure closes active coordinate edits and prevents review", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    const canvas = canvasOf(gallery);
    const state = await snapshot(page);
    const outline = { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] };
    await patchState(gallery, { draw: { ...state.draw, tool: "outline", outline } });
    await canvas.getByRole("button", { name: "Point 1", exact: true }).click();
    const x = canvas.getByRole("spinbutton", { name: "X coordinate for point 1 in meters" });
    await x.evaluate((input) => { window.__staleCoordinateInput = input; });
    const before = await snapshot(page);

    // Simulate the renderer's failed lazy-import status after the editor has
    // rendered, so a retained source-form control is exercised as well.
    await canvas.evaluate((element) => {
      element.drawReady = false;
      element.onDrawOverlayStatus?.("failed");
    });
    await expect(canvas.getByRole("spinbutton", { name: /coordinate for point/u })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Name and save", exact: true })).toHaveAttribute("aria-disabled", "true");
    const map = canvas.locator(".map-root");
    const bounds = await map.boundingBox();
    await page.mouse.move(bounds.x + bounds.width * 0.42, bounds.y + bounds.height * 0.42);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.52, bounds.y + bounds.height * 0.52, { steps: 3 });
    await page.mouse.up();
    await page.evaluate(() => {
      const input = window.__staleCoordinateInput;
      input.value = "2.25";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      delete window.__staleCoordinateInput;
    });
    await expect.poll(async () => (await snapshot(page)).draw).toEqual(before.draw);
  });

  for (const direction of ["ltr", "rtl"]) {
    test(`Help stays above overlapping draft point handles (${direction})`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "draw-points", viewport: { width: 1440, height: 900 } });
      await page.evaluate((dir) => { document.documentElement.dir = dir; }, direction);
      const outline = { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }] };
      await patchState(gallery, { draw: { ...(await snapshot(page)).draw, outline } });
      await openHelp(gallery);
      const dialog = helpDialog(gallery);
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      await expect(close).toBeVisible();
      const point = canvasOf(gallery).getByRole("button", { name: "Point 1", exact: true });
      const box = await close.boundingBox();
      // Stage a camera position where a real draft handle overlaps Help.
      // The click must reach Help without moving or selecting that point.
      await point.evaluate((element, target) => {
        const overlay = element.parentElement.getBoundingClientRect();
        element.style.left = `${target.x + target.width / 2 - overlay.x}px`;
        element.style.top = `${target.y + target.height / 2 - overlay.y}px`;
      }, box);
      expect(intersects(await point.boundingBox(), box)).toBe(true);
      await close.click({ timeout: 2_000 });
      await expect(dialog).toHaveCount(0);
      expect((await snapshot(page)).draw.outline).toEqual(outline);
      await expect(viewButton(gallery)).toBeFocused();
    });
  }

  test("a toast in Full map sits above the Draw dock and the dock stays centred under RTL", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(gallery).click();
    const dock = gallery.getByRole("toolbar", { name: "Draw area tools" });
    await dispatchIntent(page, { type: "set-notice", notice: { key: "v4_notice_area_saved", fallback: "Area saved", tone: "success" } });
    const toast = gallery.getByRole("region", { name: "Notifications" });
    await expect(toast).toBeVisible();
    expect(intersects(await toast.boundingBox(), await dock.boundingBox()), "toast over the dock").toBe(false);
    expect(intersects(await toast.boundingBox(), await hudOf(gallery).boundingBox()), "toast over the pill").toBe(false);
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const canvas = await canvasOf(gallery).boundingBox();
    const box = await dock.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(canvas.x);
    expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    expect(Math.abs(box.x + box.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(2);
  });

  test("the saved-map chip keeps its own row: centred under RTL and clear of View", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", viewport: { width: 1024, height: 768 } });
    await patchState(gallery, { view: "top" });
    const chip = chipOf(gallery);
    const view = gallery.getByRole("button", { name: "View", exact: true });
    await expect(view).toBeVisible();
    expect(intersects(await chip.boundingBox(), await view.boundingBox())).toBe(false);
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const canvas = await canvasOf(gallery).boundingBox();
    const box = await chip.boundingBox();
    expect(Math.abs(box.x + box.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(2);
    const narrow = await loadGallery(page, { scenario: "history", narrow: true, viewport: { width: 320, height: 844 } });
    const floor = narrow.getByRole("combobox").first();
    expect(intersects(await chipOf(narrow).boundingBox(), await floor.boundingBox())).toBe(false);
  });

  test("a saved floor's scrubber ends at Newest and keeps its floor; the live floor's ends at Live and keeps focus", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history-floors", viewport: { width: 1024, height: 768 } });
    const panel = panelOf(gallery);
    const slider = panel.getByRole("slider", { name: "Map timeline" });
    const saved = await floorSnapshots(page, "saved-1");
    await expect(slider).toHaveAttribute("max", "3");
    await expect(panel.locator(".timeline-ends span")).toHaveText(["Oldest", "Newest"]);
    await slider.focus();
    await slider.evaluate((input) => { input.value = "3"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await expect(slider).toHaveAttribute("aria-valuetext", await formatted(page, saved[3].createdAt));
    await slider.evaluate((input) => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await expect.poll(async () => (await snapshot(page)).selection.historyId).toBe(saved[3].id);
    expect((await snapshot(page)).selection.floorId).toBe("saved-1");
    await expect(slider).toBeFocused();
    // The live floor with three saved maps: the end is Live, and Live keeps the scrubber under the thumb.
    const state = await snapshot(page);
    const catalog = state.resources.history.value;
    const current = catalog.floors.find((floor) => floor.id === "current");
    const extra = { ...current.snapshots[0], id: "current-extra", createdAt: "2026-08-20T08:00:00Z" };
    await patchState(gallery, {
      dataMode: "live",
      floor: { ...state.floor, readOnly: false },
      selection: { ...state.selection, floorId: "current", historyId: null },
      resources: { ...state.resources, history: { ...state.resources.history, value: { ...catalog, floors: catalog.floors.map((floor) => floor.id === "current" ? { ...floor, snapshots: [extra, ...floor.snapshots] } : floor) } } },
    });
    await expect(slider).toHaveAttribute("max", "3");
    await expect(panel.locator(".timeline-ends span")).toHaveText(["Oldest", "Live"]);
    await expect(slider).toHaveValue("3");
    await expect(slider).toHaveAttribute("aria-valuetext", "Live");
    await slider.focus();
    await slider.evaluate((input) => { input.value = "0"; input.dispatchEvent(new Event("change", { bubbles: true })); });
    await expect.poll(async () => (await snapshot(page)).selection.historyId).toBe("current-extra");
    await expect(slider).toBeFocused();
    await slider.evaluate((input) => { input.value = "3"; input.dispatchEvent(new Event("change", { bubbles: true })); });
    await expect.poll(async () => (await snapshot(page)).selection.historyId).toBeNull();
    expect((await snapshot(page)).workflow).toBe("history");
    await expect(slider).toBeFocused();
  });

  test("the dock fits its canvas: icon-only with tooltips beside the 1024 inspector, labelled and whole in Full map", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    const toolbar = gallery.getByRole("toolbar", { name: "Draw area tools" });
    const buttons = toolbar.getByRole("button");
    await expect(buttons).toHaveCount(8);
    const inside = async () => {
      const canvas = await canvasOf(gallery).boundingBox();
      const box = await toolbar.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(canvas.x);
      expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    };
    const labelWidth = () => buttons.last().locator(".ms-btn__label").evaluate((label) => label.getBoundingClientRect().width);
    // The 664 px inspector canvas cannot hold eight labelled 44 px tools (≈766 px): labels drop first.
    await inside();
    expect(await labelWidth()).toBeLessThanOrEqual(1);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(await button.getAttribute("title")).toBeTruthy();
    }
    await expect(toolbar.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo");
    await expect(toolbar.getByRole("button", { name: /^Brush width, / })).toHaveAccessibleDescription("");
    await fullMapToggle(gallery).click();
    await expect(hudOf(gallery)).toBeVisible();
    await inside();
    await expect.poll(labelWidth).toBeGreaterThan(40);
    for (const button of await buttons.all()) {
      expect(await button.evaluate((element) => element.scrollWidth <= element.clientWidth), await button.textContent()).toBe(true);
    }
  });

  test("a toast in Full map on a phone stays clear of the rail's ? @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await fullMapToggle(gallery).click();
    await expect(hudOf(gallery)).toBeVisible();
    await dispatchIntent(page, { type: "set-notice", notice: { key: "v4_notice_area_saved", fallback: "Area saved", tone: "success" } });
    const toast = gallery.getByRole("region", { name: "Notifications" });
    await expect(toast).toBeVisible();
    const box = await toast.boundingBox();
    expect(intersects(box, await viewButton(gallery).boundingBox())).toBe(false);
    expect(intersects(box, await hudOf(gallery).boundingBox())).toBe(false);
    expect(box.y + box.height).toBeLessThanOrEqual((await hudOf(gallery).boundingBox()).y);
  });

  test("Clean this area says why it waits and why a redrawn area is needed", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved" });
    const clean = gallery.locator(".action-bar").getByRole("button", { name: "Clean this area", exact: true });
    await expect(clean).toBeEnabled();
    const state = await snapshot(page);
    await patchState(gallery, { command: "pending" });
    await expect(clean).toHaveAttribute("aria-disabled", "true");
    await expect(clean).toHaveAccessibleDescription("Waiting for the current change to finish.");
    await patchState(gallery, { command: "idle", areaDraft: { ...state.areaDraft, status: "stale", canRebind: false } });
    await expect(clean).toHaveAccessibleDescription("Can't clean this area until you redraw it.");
  });
});

test.describe("Codex review", () => {
  test("help rows follow the view the map shows: top-down rows in 2D, Draw and the area review, rotate rows in 3D", async ({ page }) => {
    const top = {
      Trackpad: "Scroll to move the map · pinch to zoom · twist to rotate",
      Mouse: "Drag to move the map · wheel to zoom",
      Keyboard: "WASD or arrows to move · +/− to zoom · 0 to fit",
    };
    const gallery = await loadGallery(page, { scenario: "ready" });
    await patchState(gallery, { view: "top" });
    await openHelp(gallery);
    expect(await rows(helpDialog(gallery)), "2D").toEqual(top);
    await patchState(gallery, { view: "three" });
    await expect(helpDialog(gallery).locator("dd").nth(1)).toHaveText("Drag to move the map · right-drag or Shift-drag to rotate · wheel to zoom");
  });

  test("Alt-wheel tilts only a 3D map; in the forced top view it zooms like a wheel", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved", viewport: { width: 1024, height: 768 } });
    await patchState(gallery, { view: "three" });
    const bounds = await gallery.locator(".map-root").boundingBox();
    await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.4);
    await page.mouse.wheel(0, 1);
    await expect.poll(async () => Boolean((await snapshot(page)).taskCameras.top)).toBe(true);
    const before = (await snapshot(page)).taskCameras.top;
    await page.keyboard.down("Alt");
    await page.mouse.wheel(0, 200);
    await page.keyboard.up("Alt");
    await expect.poll(async () => (await snapshot(page)).taskCameras.top.zoom, "zoomed, not panned").not.toBeCloseTo(before.zoom, 3);
  });

  test("Room colors apply to the top view Draw and the area review show, whatever the saved view", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved", viewport: { width: 1024, height: 768 } });
    const map = canvasOf(gallery);
    const points = () => map.evaluate((element) => element.rendererDiagnostics()?.renderedPoints ?? -1);
    await patchState(gallery, { view: "three", appearance: "photo" });
    await expect.poll(points).toBeGreaterThan(0);
    await patchState(gallery, { appearance: "rooms" });
    await expect.poll(points, "room colours replace the photo").toBe(0);
    const phone = await loadGallery(page, { scenario: "draw", narrow: true });
    await patchState(phone, { view: "three" });
    await selectMapView(phone, "2D rooms");
    await expect.poll(async () => (await snapshot(page)).appearance).toBe("rooms");
  });
  test("in browser full screen the discard dialog and the toast show and take the pointer", async ({ page, browserName }) => {
    const gallery = await loadGallery(page, { scenario: "draw-saved", viewport: { width: 1024, height: 768 } });
    await fullMapToggle(gallery).click();
    const fullscreen = await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 }).then(() => true, () => false);
    test.skip(!fullscreen, `${browserName} headless refused full screen`);
    await expect(hudOf(gallery)).toBeVisible();
    // What a user sees in the browser's full screen: the top layer is the
    // full-screen element, so anything outside it is neither painted nor hit.
    const shown = (selector) => page.evaluate(({ tag, selector }) => {
      const root = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").shadowRoot;
      const element = root.querySelector(selector);
      const owner = root.fullscreenElement;
      if (!element || !owner) return { inside: false, hit: false };
      const box = element.getBoundingClientRect();
      const hit = root.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { inside: owner.contains(element), hit: Boolean(hit) && element.contains(hit) };
    }, { tag: GALLERY_TAG, selector });
    await dispatchIntent(page, { type: "set-notice", notice: { key: "v4_notice_area_saved", fallback: "Area saved", tone: "success" } });
    await expect(gallery.getByRole("region", { name: "Notifications" })).toBeVisible();
    expect(await shown("[data-notice-toast] .ms-notice, [data-notice-toast] > *")).toEqual({ inside: true, hit: true });
    await patchState(gallery, { dialog: "discardDraft" });
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await expect(dialog).toBeVisible();
    expect(await shown("dialog.ms-modal [autofocus]")).toEqual({ inside: true, hit: true });
    await expect(dialog.locator("[autofocus]")).toBeFocused();
    // The browser may take Escape to leave full screen, so close by the button.
    await dialog.locator("[autofocus]").click();
    await expect(dialog).toHaveCount(0);
    expect((await snapshot(page)).fullMap).toBe(true);
  });

  for (const scenario of ["draw", "area-review-saved"]) {
    test(`${scenario} entered from 3D moves the map on a right-, Shift- or arrow-key move, as in 2D`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario, viewport: { width: 1024, height: 768 } });
      await patchState(gallery, { view: "three" });
      expect((await snapshot(page)).view).toBe("three");
      const bounds = await gallery.locator(".map-root").boundingBox();
      const from = { x: bounds.x + bounds.width * 0.45, y: bounds.y + bounds.height * 0.3 };
      const to = { x: from.x + 90, y: from.y + 45 };
      const top = async () => (await snapshot(page)).taskCameras.top;
      const moved = (a, b) => Math.hypot(b.targetX - a.targetX, b.targetZ - a.targetZ);
      await drag(page, from, to, { button: "right" });
      await expect.poll(async () => Boolean(await top())).toBe(true);
      const first = await top();
      await drag(page, from, to, { button: "right" });
      const second = await top();
      expect(moved(first, second), "right-drag moves the map").toBeGreaterThan(0.01);
      expect(second.yaw).toBeCloseTo(first.yaw, 6);
      await page.keyboard.down("Shift");
      await drag(page, from, to);
      await page.keyboard.up("Shift");
      const third = await top();
      expect(moved(second, third), "Shift-drag moves the map").toBeGreaterThan(0.01);
      expect(third.yaw).toBeCloseTo(second.yaw, 6);
      await gallery.locator(".map-root").focus();
      await page.keyboard.press("ArrowLeft");
      await expect.poll(async () => moved(third, await top()), "an arrow key moves the map").toBeGreaterThan(0.01);
      expect((await top()).yaw).toBeCloseTo(third.yaw, 6);
    });
  }
});
