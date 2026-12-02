import { expect, test } from "@playwright/test";
import { openCustomAreas, spaceTab } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadGallery, panelOf, patchState, snapshot } from "./map_studio_v4_gallery.mjs";
import { brushOf, canvasOf, precisionOf } from "./map_studio_v4_map_surface_fixture.mjs";

const DRAW_TOOLS = ["Points", "Paint", "Erase", "Move map", "Undo", "Redo", "Clear", "Brush width, 60 cm. Opens brush settings."];

const toolbarOf = (scope) => scope.getByRole("toolbar", { name: "Draw area tools" });

const labelWidth = (button) => button.locator(".ms-btn__label").evaluate((label) => label.getBoundingClientRect().width);

const describedBy = (control) => control.evaluate((element) => {
  const id = element.getAttribute("aria-describedby");
  return id ? element.getRootNode().getElementById(id)?.textContent.trim() ?? null : null;
});

test.describe("Draw tools", () => {
  for (const width of [390, 360, 320]) {
    test(`the sheet holds the eight tools in two rows at ${width}px, labelled from 360 @mobile`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "draw", viewport: { width, height: 844 } });
      const toolbar = toolbarOf(gallery.locator(".sheet-tools"));
      const tools = toolbar.locator("button");
      await expect(tools).toHaveCount(8);
      for (const [index, name] of DRAW_TOOLS.entries()) {
        const tool = tools.nth(index);
        await expect(tool).toHaveAccessibleName(name);
        const box = await tool.boundingBox();
        expect(box.width, `${name} width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${name} height`).toBeGreaterThanOrEqual(44);
        if (width >= 360) expect(await labelWidth(tool), `${name} label shows`).toBeGreaterThan(8);
        else expect(await labelWidth(tool), `${name} label is assistive`).toBeLessThanOrEqual(1);
      }
      const rowsY = new Set((await Promise.all((await tools.all()).map(async (tool) => Math.round((await tool.boundingBox()).y)))));
      expect(rowsY.size, "two rows").toBe(2);
      await expect(tools.nth(7)).toHaveText("Brush · 60 cm");
      const brush = await tools.nth(7).boundingBox();
      expect(brush.height, "Brush never wraps").toBeLessThan(60);
      expect(await page.evaluate((limit) => document.documentElement.scrollWidth <= limit, width)).toBe(true);
      const sheet = await gallery.locator(".mobile-sheet").boundingBox();
      const bar = await toolbar.boundingBox();
      expect(bar.x + bar.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5);
      await tools.nth(0).click();
      await expect(tools).toHaveCount(7);
    });
  }

  test("a landscape phone gets one icon-only row that scrolls sideways when the sheet is narrower @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 844, height: 390 } });
    // Fill the viewport, as the HA panel does: the stage's 36rem floor would
    // make the host taller than the phone, and so a wide layout.
    await gallery.locator(".stage").evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    const toolbar = toolbarOf(gallery.locator(".sheet-tools"));
    const tools = toolbar.locator("button");
    await expect(tools).toHaveCount(8);
    const boxes = await Promise.all((await tools.all()).map((tool) => tool.boundingBox()));
    expect(new Set(boxes.map((box) => Math.round(box.y))).size, "one row").toBe(1);
    for (const [index, box] of boxes.entries()) {
      expect(box.width, `${DRAW_TOOLS[index]} width`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${DRAW_TOOLS[index]} icon-only`).toBeLessThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(await labelWidth(tools.nth(index))).toBeLessThanOrEqual(1);
    }
    expect(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 320, height: 256 });
    await expect.poll(() => toolbar.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await toolbar.evaluate((element) => getComputedStyle(element).overflowX)).toMatch(/auto|scroll/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
    await expect(tools.nth(7)).toHaveAccessibleName(DRAW_TOOLS[7]);
  });

  test("the desktop dock holds the eight labelled tools and Clear leaves the action bar", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    const toolbar = toolbarOf(canvasOf(gallery));
    const tools = toolbar.locator("button");
    await expect(tools).toHaveCount(8);
    for (const [index, name] of DRAW_TOOLS.entries()) await expect(tools.nth(index)).toHaveAccessibleName(name);
    await expect(gallery.locator(".action-bar").getByRole("button", { name: "Clear" })).toHaveCount(0);
    const clear = toolbar.getByRole("button", { name: "Clear", exact: true });
    const before = (await snapshot(page)).draw.circles.length;
    expect(before).toBeGreaterThan(0);
    await expect(clear).toBeEnabled();
    await clear.click();
    await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBe(0);
    await expect(clear).toBeDisabled();
    await toolbar.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBe(before);
    await expect(clear).toBeEnabled();
  });

  test("the brush reads in centimetres through Intl in the host locale", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const brush = toolbarOf(canvasOf(gallery)).locator(".draw-brush");
    await expect(brush).toHaveText("Brush · 60 cm");
    await expect(brush).toHaveAccessibleName("Brush width, 60 cm. Opens brush settings.");
    const state = await snapshot(page);
    await patchState(gallery, { draw: { ...state.draw, brushMeters: 1.5 }, locale: "de" });
    const expected = await page.evaluate(() => new Intl.NumberFormat("de", { style: "unit", unit: "centimeter", unitDisplay: "short" }).format(150));
    await expect(brush).toHaveText(`Brush · ${expected}`);
    await expect(brush).toHaveAccessibleName(`Brush width, ${expected}. Opens brush settings.`);
  });

  test("Undo and Redo mirror under RTL; Points does not", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const toolbar = toolbarOf(canvasOf(gallery));
    const scaleOf = (name) => toolbar.getByRole("button", { name, exact: true }).locator(".ms-icon").evaluate((icon) => getComputedStyle(icon).scale);
    expect(await scaleOf("Undo")).toBe("-1 1");
    expect(await scaleOf("Redo")).toBe("-1 1");
    expect(await scaleOf("Points")).toBe("none");
    await page.evaluate(() => { document.documentElement.dir = "ltr"; });
    expect(await scaleOf("Undo")).toBe("none");
  });

  test("the panel shows one pointer hint per tool and no keyboard paragraph", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const panel = panelOf(gallery);
    const hint = panel.locator(".draw-hint");
    await expect(hint).toHaveText("Drag to paint · right-drag or Space-drag to move the map");
    await gallery.getByRole("button", { name: "Erase", exact: true }).click();
    await expect(hint).toHaveText("Drag to erase · right-drag or Space-drag to move the map");
    await gallery.getByRole("button", { name: "Points", exact: true }).click();
    await expect(hint).toHaveText("Click to add points · right-drag to move the map");
    await gallery.getByRole("button", { name: "Move map", exact: true }).click();
    await expect(hint).toHaveCount(0);
    await expect(panel.getByText(/Keyboard/)).toHaveCount(0);
    await expect(panel.getByText(/mapped floor|narrow edges/)).toHaveCount(0);
  });

  test("a touch screen reads the touch hints above the tool rows, at peek @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", narrow: true });
    await expect(panelOf(gallery)).toHaveAttribute("data-detent", "peek");
    const hint = gallery.locator(".mobile-sheet .draw-hint");
    await expect(hint).toHaveCount(1);
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText("Drag to paint · two fingers to move the map");
    await gallery.getByRole("button", { name: "Points", exact: true }).click();
    await expect(hint).toHaveText("Tap to add points · two fingers to move the map");
    await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
    await expect(hint).toHaveCount(1);
    await gallery.getByRole("button", { name: "Move map", exact: true }).click();
    await expect(hint).toHaveCount(0);
  });
});

test.describe("Draw bar and Custom areas", () => {
  test("Draw pairs Cancel with Name and save; a redraw reads Done and returns to Redraw", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const bar = gallery.locator(".action-bar");
    await expect(bar).toHaveClass(/paired/);
    await expect(bar.getByRole("button")).toHaveText(["Cancel", "Name and save"]);
    await gallery.evaluate((element) => element.setScenario("area-review-rebind"));
    const redraw = gallery.getByRole("button", { name: "Redraw", exact: true });
    await redraw.click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    await expect(bar.getByRole("button")).toHaveText(["Cancel", "Done"]);
    const done = bar.getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeEnabled();
    await done.click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
    await expect(redraw).toBeFocused();
  });

  // A new area starts from Your areas' New area, and Cancel returns there.
  test("Cancel from a dirty fresh Draw asks, then lands on the New area that opened it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openCustomAreas(gallery);
    const card = gallery.getByRole("button", { name: "New area", exact: true });
    await card.click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    const state = await snapshot(page);
    await patchState(gallery, { draw: { ...state.draw, dirty: true, strokeCount: 1, circles: [{ x: 1, z: 1, radius: 0.3 }] } });
    const cancel = gallery.locator(".action-bar").getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await expect(dialog).toHaveAccessibleDescription("This new area hasn't been saved, and discarding it can't be undone.");
    await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(cancel).toBeFocused();
    expect((await snapshot(page)).workflow).toBe("draw");
    await cancel.click();
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areas");
    await expect(card).toBeFocused();
  });

  test("Cancel from a redraw asks, then restores the saved outline in the review", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const saved = (await snapshot(page)).resources.areas.value.areas[0].circles;
    await gallery.getByRole("button", { name: "Redraw", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    const state = await snapshot(page);
    await patchState(gallery, { draw: { ...state.draw, circles: [], dirty: true, strokeCount: 1 } });
    await gallery.locator(".action-bar").getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await expect(dialog).toHaveAccessibleDescription("Your changes to \"Entryway\" haven't been saved, and discarding them can't be undone.");
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
    const after = await snapshot(page);
    expect(after.draw.circles).toEqual(saved);
    expect(after.areaDraft).toMatchObject({ id: "entryway", name: "Entryway", dirty: false });
    // The heading's Back takes the same road.
    await gallery.getByRole("button", { name: "Redraw", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    const back = gallery.getByRole("button", { name: "Back to Entryway", exact: true });
    await expect(back).toHaveText("Entryway");
    await back.click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
  });

  for (const narrow of [false, true]) {
    test(`held Draw controls say why while a command runs${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "draw", narrow });
      if (narrow) await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
      const toolbar = toolbarOf(narrow ? gallery.locator(".sheet-tools") : canvasOf(gallery));
      const panel = narrow ? gallery.locator(".mobile-sheet") : panelOf(gallery);
      const before = (await snapshot(page)).draw;
      await patchState(gallery, { command: "pending" });
      for (const name of ["Undo", "Redo", "Clear"]) {
        const tool = toolbar.getByRole("button", { name, exact: true });
        await expect(tool).toHaveAttribute("aria-disabled", "true");
        expect(await describedBy(tool), name).toBe("Waiting for the current change to finish.");
      }
      await toolbar.getByRole("button", { name: "Clear", exact: true }).click({ force: true });
      expect((await snapshot(page)).draw).toEqual(before);
      for (const name of ["Points", "Paint", "Erase", "Move map"]) {
        const tool = toolbar.getByRole("button", { name, exact: true });
        await expect(tool).toBeEnabled();
        await expect(tool).not.toHaveAttribute("aria-disabled", "true");
      }
      // Draw no longer lists saved areas or New area (Your areas does).
      await expect(panel.getByRole("button", { name: "New area", exact: true })).toHaveCount(0);
      await patchState(gallery, { command: "starting" });
      expect(await describedBy(toolbar.getByRole("button", { name: "Undo", exact: true }))).toBe("Waiting for the robot to begin.");
      await patchState(gallery, { command: "settling" });
      expect(await describedBy(toolbar.getByRole("button", { name: "Undo", exact: true }))).toBe("Waiting for the robot to stop.");
      await patchState(gallery, { command: "idle" });
      await expect(toolbar.getByRole("button", { name: "Undo", exact: true })).not.toHaveAttribute("aria-disabled", "true");
      await expect(panel.locator("fieldset")).toHaveCount(0);
    });
  }

  // Saved areas live in Your areas; Draw only draws.
  test("Draw lists no saved areas: no Custom areas section and no area rows", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const panel = panelOf(gallery);
    await expect(panel.getByRole("heading", { level: 3, name: "Custom areas" })).toHaveCount(0);
    await expect(panel.getByRole("group", { name: "Custom areas" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /^Entryway/ })).toHaveCount(0);
    await expect(panel.locator(".draw-hint")).toBeVisible();
  });
});

const brushField = (scope) => scope.getByRole("spinbutton", { name: "Brush width in centimeters" });

test.describe("Precision", () => {
  test("the Brush button docks the settings in the Draw body below the hint, and Escape returns to it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    const brush = brushOf(canvasOf(gallery));
    await expect(brush).toHaveAttribute("aria-expanded", "false");
    await expect(precisionOf(gallery)).toHaveCount(0);
    await brush.click();
    await expect(brush).toHaveAttribute("aria-expanded", "true");
    const panel = panelOf(gallery);
    const group = precisionOf(panel);
    await expect(group).toBeVisible();
    await expect(precisionOf(canvasOf(gallery))).toHaveCount(0);
    const groupBox = await group.boundingBox();
    const hint = panel.locator(".draw-hint");
    expect((await hint.boundingBox()).y).toBeLessThan(groupBox.y);
    await expect(group).toContainText("Strokes follow the map's resolution. Zooming changes the view, not the area.");
    // Docked settings are a section, not a layer: the app bar keeps its menu.
    await expect(gallery.getByRole("button", { name: "Open Home Assistant sidebar", exact: true })).toBeVisible();
    await brushField(group).press("Escape");
    await expect.poll(async () => (await snapshot(page)).precisionOpen).toBe(false);
    await expect(group).toHaveCount(0);
    await expect(brush).toBeFocused();
    await expect(brush).toHaveAttribute("aria-expanded", "false");
  });

  test("on a phone the settings sit above the tool row while the sheet stays at peek @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", narrow: true });
    const sheet = gallery.locator(".mobile-sheet");
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    const toolbar = toolbarOf(gallery.locator(".sheet-tools"));
    const brush = brushOf(toolbar);
    await brush.click();
    const group = precisionOf(gallery.locator(".sheet-tools"));
    await expect(group).toBeVisible();
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    const groupBox = await group.boundingBox();
    const toolbarBox = await toolbar.boundingBox();
    expect(groupBox.y + groupBox.height).toBeLessThanOrEqual(toolbarBox.y + 1);
    const slider = group.getByRole("slider");
    const sliderBox = await slider.boundingBox();
    expect(sliderBox.x + sliderBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= 390)).toBe(true);
    await brush.click();
    await expect(group).toHaveCount(0);
    await expect(brush).toBeFocused();
  });

  test("the stepper works in centimetres: 5 cm steps, snapped ends with reasons, a 44 px range", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await brushOf(canvasOf(gallery)).click();
    const group = precisionOf(panelOf(gallery));
    const field = brushField(group);
    const minus = group.getByRole("button", { name: "Decrease Brush width", exact: true });
    const plus = group.getByRole("button", { name: "Increase Brush width", exact: true });
    await expect(field).toHaveValue("60");
    await expect(field).toHaveAttribute("inputmode", "numeric");
    await expect(field).toHaveAttribute("min", "20");
    await expect(field).toHaveAttribute("max", "250");
    await expect(plus).toHaveAttribute("aria-controls", await field.getAttribute("id"));
    await plus.click();
    await expect(field).toHaveValue("65");
    await expect.poll(async () => (await snapshot(page)).draw.brushMeters).toBeCloseTo(0.65, 6);
    await expect(brushOf(canvasOf(gallery))).toHaveText("Brush · 65 cm");
    await minus.click();
    await expect(field).toHaveValue("60");
    // A brush off the 5 cm grid steps to the next multiple.
    const state = await snapshot(page);
    await patchState(gallery, { draw: { ...state.draw, brushMeters: 0.63 } });
    await expect(field).toHaveValue("63");
    await plus.click();
    await expect(field).toHaveValue("65");
    await patchState(gallery, { draw: { ...state.draw, brushMeters: 0.63 } });
    await minus.click();
    await expect(field).toHaveValue("60");
    await patchState(gallery, { draw: { ...state.draw, brushMeters: 2.5 } });
    await expect(plus).toHaveAttribute("aria-disabled", "true");
    expect(await describedBy(plus)).toBe("Can't make the brush wider than 250 cm.");
    await expect(minus).not.toHaveAttribute("aria-disabled", "true");
    await plus.click({ force: true });
    expect((await snapshot(page)).draw.brushMeters).toBe(2.5);
    await patchState(gallery, { draw: { ...state.draw, brushMeters: 0.2 } });
    await expect(minus).toHaveAttribute("aria-disabled", "true");
    expect(await describedBy(minus)).toBe("Can't make the brush narrower than 20 cm.");
    await expect(plus).not.toHaveAttribute("aria-disabled", "true");
    await field.fill("7");
    await field.press("Tab");
    await expect(field).toHaveValue("20");
    await field.fill("300");
    await field.press("Enter");
    await expect(field).toHaveValue("250");
    await expect.poll(async () => (await snapshot(page)).draw.brushMeters).toBe(2.5);
    await field.fill("42");
    await field.press("Tab");
    await expect(field).toHaveValue("42");
    await expect.poll(async () => (await snapshot(page)).draw.brushMeters).toBeCloseTo(0.42, 6);
    const slider = group.getByRole("slider", { name: "Brush width slider" });
    await expect(slider).toHaveAttribute("aria-valuetext", "42 cm");
    await expect(slider).toHaveClass(/ms-range/);
    const sliderBox = await slider.boundingBox();
    expect(sliderBox.height).toBeGreaterThanOrEqual(44);
    expect(await slider.evaluate((element) => getComputedStyle(element).marginInline)).toBe("0px");
    const groupBox = await group.boundingBox();
    expect(sliderBox.x + sliderBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width + 0.5);
    expect(await slider.evaluate((element) => [element.min, element.max, element.step])).toEqual(["20", "250", "1"]);
  });
});

const overlayAlpha = (gallery, x, y) => canvasOf(gallery).locator(".overlay-canvas").evaluate((canvas, point) => {
  const ratio = canvas.width / canvas.getBoundingClientRect().width;
  return canvas.getContext("2d").getImageData(Math.round(point.x * ratio), Math.round(point.y * ratio), 1, 1).data[3];
}, { x, y });

test.describe("Area review", () => {
  test("a new area can be cleaned without naming it and saved after naming", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-new" });
    const panel = panelOf(gallery);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Review area");
    await expect(panel).toContainText("Name it only if you want to save it.");
    await expect(panel.getByRole("textbox", { name: "Area name" })).toBeVisible();
    await expect(panel.getByRole("combobox", { name: "Cleaning mode" })).toBeVisible();
    await expect(panel.getByRole("combobox", { name: "Vacuum coverage" })).toBeVisible();
    const bar = gallery.locator(".action-bar");
    await expect(bar).toHaveClass(/paired/);
    await expect(bar.getByRole("button")).toHaveText(["Redraw", "Save area", "Clean once"]);
    const save = bar.getByRole("button", { name: "Save area", exact: true });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toHaveAccessibleDescription("Can't save until you name the area.");
    await expect(bar.getByRole("button", { name: "Clean once", exact: true })).toBeEnabled();
    await expect(panel.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
    // Redraw lives in the bar, not the body, while the bar is Stop-free.
    await expect(panel.locator(".workflow-body").getByRole("button", { name: "Redraw", exact: true })).toHaveCount(0);
  });

  test("a saved area is titled by its name, cleans from the bar and deletes from the last body row", async ({ page }) => {
    // A saved area opens from its row in Your areas.
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    const panel = panelOf(gallery);
    await panel.getByRole("button", { name: /^Entryway/ }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
    const heading = panel.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText("Entryway");
    await expect(heading.locator("bdi")).toHaveText("Entryway");
    await expect(panel.getByText("Name the area and choose cleaning settings.")).toHaveCount(0);
    const bar = gallery.locator(".action-bar");
    await expect(bar.getByRole("button")).toHaveText(["Redraw", "Clean this area"]);
    const remove = panel.getByRole("button", { name: "Delete", exact: true });
    await expect(remove).toHaveClass(/ms-row--danger/);
    expect(await remove.evaluate((button) => button.parentElement?.lastElementChild === button)).toBe(true);
    await remove.click();
    const dialog = gallery.getByRole("dialog", { name: "Delete area?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Delete"]);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
  });

  test("a changed map asks for explicit current-map confirmation before rebinding", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const panel = panelOf(gallery);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Check Entryway");
    const review = panel.getByRole("region", { name: "Check Entryway", exact: true });
    const warning = review.getByRole("status");
    await expect(warning).toHaveText("The map changed since this area was saved. Inspect its saved circle coverage on the current map, then confirm to update the saved map binding. Redraw it if the coverage is uncertain.");
    await expect(warning).toHaveAttribute("data-tone", "warning");
    const confirm = gallery.locator(".action-bar").getByRole("button", { name: "Confirm area on current map", exact: true });
    await expect(confirm).toBeEnabled();
    const state = await snapshot(page);
    await patchState(gallery, { areaDraft: { ...state.areaDraft, status: "stale", canRebind: false } });
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Entryway");
    const staleReview = panel.getByRole("region", { name: "Entryway", exact: true });
    const redrawNotice = staleReview.getByRole("alert");
    await expect(redrawNotice).toHaveText("Home Assistant can't use this area as it was saved, so redraw it.");
    await expect(gallery.locator(".action-bar").getByRole("button", { name: "Clean this area", exact: true })).toHaveAccessibleDescription("Can't clean this area until you redraw it.");
  });

  test("the current-map confirmation label wraps without clipping at responsive widths and in RTL", async ({ page }) => {
    for (const viewport of [
      { width: 320, height: 640 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      const gallery = await loadGallery(page, { scenario: "area-review-rebind", viewport });
      const confirm = gallery.locator(".action-bar").getByRole("button", { name: "Confirm area on current map", exact: true });
      await expect(confirm).toBeVisible();
      const checkTextBounds = async () => confirm.evaluate((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const textRects = [...range.getClientRects()];
        const bounds = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        const insetInlineStart = Number.parseFloat(style.paddingInlineStart);
        const insetInlineEnd = Number.parseFloat(style.paddingInlineEnd);
        const insetBlockStart = Number.parseFloat(style.paddingBlockStart);
        const insetBlockEnd = Number.parseFloat(style.paddingBlockEnd);
        return {
          label: button.textContent.trim(),
          textRects: textRects.map(({ left, right, top, bottom, width, height }) => ({ left, right, top, bottom, width, height })),
          contentLeft: bounds.left + insetInlineStart,
          contentRight: bounds.right - insetInlineEnd,
          contentTop: bounds.top + insetBlockStart,
          contentBottom: bounds.bottom - insetBlockEnd,
          scrollWidth: button.scrollWidth,
          clientWidth: button.clientWidth,
        };
      });
      const assertFits = (measure) => {
        expect(measure.label).toBe("Confirm area on current map");
        expect(measure.textRects.length, "label has rendered text bounds").toBeGreaterThan(0);
        expect(measure.scrollWidth, "button has no horizontal overflow").toBeLessThanOrEqual(measure.clientWidth);
        for (const rect of measure.textRects) {
          expect(rect.width, "label text has visible width").toBeGreaterThan(0);
          expect(rect.height, "label text has visible height").toBeGreaterThan(0);
          expect(rect.left, "label begins inside button content").toBeGreaterThanOrEqual(measure.contentLeft - 1);
          expect(rect.right, "label ends inside button content").toBeLessThanOrEqual(measure.contentRight + 1);
          expect(rect.top, "label begins inside button content vertically").toBeGreaterThanOrEqual(measure.contentTop - 1);
          expect(rect.bottom, "label ends inside button content vertically").toBeLessThanOrEqual(measure.contentBottom + 1);
        }
      };
      assertFits(await checkTextBounds());
      if (viewport.width === 390 || viewport.width === 320) {
        await page.evaluate(() => { document.documentElement.dir = "rtl"; });
        assertFits(await checkTextBounds());
      }
      await gallery.evaluate((element) => element.remove());
    }
  });

  test("entering the review frames the area in the top view and dims the rest; leaving restores the camera", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await page.waitForTimeout(150);
    const bounds = await gallery.locator(".map-root").boundingBox();
    const corner = { x: 4, y: 4 };
    expect(await overlayAlpha(gallery, corner.x, corner.y), "no scrim in Draw").toBe(0);
    const top = async () => (await snapshot(page)).taskCameras.top ?? { targetX: 0, targetZ: 0, zoom: 1 };
    const before = await top();
    // Use the drawn circles' centre in map metres and the scene's origin.
    const expected = await page.evaluate((tag) => {
      const state = document.querySelector(tag).getWorkspaceSnapshot();
      const { span, metersPerCell: m, origin } = state.resources.scene.value.metadata;
      const circles = state.draw.circles;
      const xs = circles.flatMap((c) => [c.x - c.radius, c.x + c.radius]);
      const ys = circles.flatMap((c) => [c.y - c.radius, c.y + c.radius]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      return { targetX: -cx + m * (origin[0] + (span[0] - 1) / 2), targetZ: cy - m * (origin[1] + (span[1] - 1) / 2) };
    }, GALLERY_TAG);
    await gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
    await page.waitForTimeout(150);
    const framed = await top();
    expect(framed.targetX).toBeCloseTo(expected.targetX, 1);
    expect(framed.targetZ).toBeCloseTo(expected.targetZ, 1);
    expect(framed.zoom).toBeGreaterThan(before.zoom + 0.5);
    expect(await overlayAlpha(gallery, corner.x, corner.y), "scrim outside the area").toBeGreaterThan(60);
    // The area itself is cut out of the scrim: its centre pixel is not dimmed
    // beyond the area fill the Draw view already paints.
    const centre = await overlayAlpha(gallery, bounds.width / 2, bounds.height / 2);
    expect(centre).toBeLessThan(await overlayAlpha(gallery, corner.x, corner.y) + 1);
    await gallery.locator(".action-bar").getByRole("button", { name: "Redraw", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    await page.waitForTimeout(150);
    const restored = await top();
    expect(restored.targetX).toBeCloseTo(before.targetX, 4);
    expect(restored.targetZ).toBeCloseTo(before.targetZ, 4);
    expect(restored.zoom).toBeCloseTo(before.zoom, 4);
    expect(await overlayAlpha(gallery, corner.x, corner.y), "scrim gone").toBe(0);
    expect((await snapshot(page)).areaDraft.id).toBeNull();
    expect((await snapshot(page)).draw.circles.length).toBeGreaterThan(0);
  });

  for (const narrow of [false, true]) {
    test(`discarding a new area review restores the rendered 2D camera through Home${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "draw", narrow, viewport: narrow ? null : { width: 1024, height: 768 } });
      await patchState(gallery, { view: "top" });
      const cameraZoom = () => canvasOf(gallery).evaluate(element => {
        const diagnostics = element.rendererDiagnostics();
        return diagnostics.fitDistance / diagnostics.cameraDistance;
      });
      await expect.poll(cameraZoom).toBeGreaterThan(0);
      const before = await cameraZoom();
      await gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
      await expect.poll(cameraZoom).toBeGreaterThan(before + 0.5);
      await gallery.getByRole("button", { name: "Back to Your areas", exact: true }).click();
      await gallery.getByRole("dialog", { name: "Discard changes?" })
        .getByRole("button", { name: "Discard", exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("areas");
      await expect.poll(async () => canvasOf(gallery).evaluate(element => element.rendererDiagnostics().fitActive)).toBe(true);
      await expect.poll(cameraZoom).toBeCloseTo(before, 4);
      await spaceTab(gallery, "Home").click();
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
      await expect.poll(cameraZoom).toBeCloseTo(before, 4);
    });
  }

  test("reduced motion lands on the same framed camera", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const gallery = await loadGallery(page, { scenario: "draw", viewport: { width: 1024, height: 768 } });
    await page.waitForTimeout(150);
    await gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).taskCameras.top?.zoom ?? 1).toBeGreaterThan(1.5);
    await expect.poll(() => overlayAlpha(gallery, 4, 4)).toBeGreaterThan(60);
  });

  test("Redraw from a saved review keeps the outline and Done comes back to Redraw", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind" });
    const circles = (await snapshot(page)).draw.circles;
    const redraw = gallery.locator(".action-bar").getByRole("button", { name: "Redraw", exact: true });
    await redraw.click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("draw");
    expect((await snapshot(page)).draw.circles).toEqual(circles);
    expect((await snapshot(page)).areaDraft.id).toBe("entryway");
    await gallery.locator(".action-bar").getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
    await expect(redraw).toBeFocused();
  });

  for (const narrow of [false, true]) {
    test(`held review controls say why while a command runs${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "area-review-rebind", narrow });
      const panel = narrow ? gallery.locator(".mobile-sheet") : panelOf(gallery);
      const name = panel.getByRole("textbox", { name: "Area name" });
      const mode = panel.getByRole("combobox", { name: "Cleaning mode" });
      const remove = panel.getByRole("button", { name: "Delete", exact: true });
      const redraw = gallery.locator(".action-bar").getByRole("button", { name: "Redraw", exact: true });
      await expect(name).toBeEditable();
      await patchState(gallery, { command: "pending" });
      for (const [control, label] of [[name, "name"], [mode, "mode"], [remove, "Delete"], [redraw, "Redraw"]]) {
        await expect(control, label).toHaveAttribute("aria-disabled", "true");
        await expect(control, label).toHaveAccessibleDescription("Waiting for the current change to finish.");
      }
      await expect(name).toHaveAttribute("readonly", "");
      await remove.click({ force: true });
      await expect(gallery.getByRole("dialog")).toHaveCount(0);
      expect((await snapshot(page)).dialog).toBeNull();
      await redraw.click({ force: true });
      expect((await snapshot(page)).workflow).toBe("areaReview");
      await expect(panel.locator("fieldset")).toHaveCount(0);
      await patchState(gallery, { command: "starting" });
      await expect(remove).toHaveAccessibleDescription("Waiting for the robot to begin.");
      await patchState(gallery, { command: "idle" });
      await expect(remove).not.toHaveAttribute("aria-disabled", "true");
      await expect(name).not.toHaveAttribute("readonly", "");
    });
  }

  test("while the robot cleans, Stop is in the Now bar and Redraw keeps its place in the action bar", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-rebind", narrow: true });
    await patchState(gallery, { activity: "cleaning" });
    const bar = gallery.locator(".action-bar");
    await expect(gallery.locator(".now-bar").getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    await expect(bar.getByRole("button", { name: /Stop/ })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "Redraw", exact: true })).toBeVisible();
    await expect(gallery.locator(".mobile-sheet .sheet-body").getByRole("button", { name: "Redraw", exact: true })).toHaveCount(0);
  });
});
