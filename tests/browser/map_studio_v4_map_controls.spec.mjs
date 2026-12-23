import { expect, test } from "@playwright/test";
import { GALLERY_TAG, loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const mount = async (page, options = {}) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", ...options });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  return panel;
};

const canvas = (panel) => panel.locator("matic-map-canvas-v4");
const state = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot());
const layerMenu = (panel) => panel.locator(".map-control-panel");
const setWorkflow = (panel, workflow) => panel.locator("matic-map-shell-v4").evaluate((shell, value) => shell.dispatchEvent(
  new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: value }, bubbles: true, composed: true }),
), workflow);

test("a read-only current floor hides the live trail", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, floor: { ...state.floor, readOnly: true } });
  });
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(gallery.locator('[data-layer-control="labels"]')).toBeVisible();
  await expect(gallery.locator('[data-layer-control="trail"]')).toHaveCount(0);
});

test("the map title opens the Home Assistant drawer only when the host needs it", async ({ page }) => {
  const panel = await mount(page);
  const title = panel.getByRole("heading", { name: "Matic Map", exact: true });
  const trigger = title.getByRole("button", { name: "Matic Map · Open Home Assistant sidebar", exact: true });
  await expect(title).toBeVisible();
  await expect(trigger).toHaveCount(0);
  await panel.evaluate((element) => {
    window.drawerEvents = 0;
    document.addEventListener("hass-toggle-menu", () => { window.drawerEvents += 1; });
    element.narrow = true;
  });
  await expect(trigger).toHaveAttribute("title", "Open Home Assistant sidebar");
  await trigger.press("Enter");
  await expect.poll(() => page.evaluate(() => window.drawerEvents)).toBe(1);
  await panel.getByRole("button", { name: "Full map", exact: true }).click();
  await expect(trigger).toHaveCount(0);
  await panel.getByRole("button", { name: "Exit full map", exact: true }).click();
  await expect(trigger).toBeVisible();
  await panel.evaluate((element) => { element.narrow = false; });
  await expect(trigger).toHaveCount(0);
  const update = (fields) => panel.evaluate((element, values) => {
    element.hass = { ...element.hass, ...values };
  }, fields);
  await update({ dockedSidebar: "always_hidden" });
  await trigger.click();
  await expect.poll(() => page.evaluate(() => window.drawerEvents)).toBe(2);
  await update({ kioskMode: true });
  await expect(trigger).toHaveCount(0);
  await update({ kioskMode: false, auth: { external: { config: { hasSidebar: true } } } });
  await expect(trigger).toHaveCount(0);
  await update({ auth: {} });
  await expect(trigger).toBeVisible();
  await update({ dockedSidebar: "docked" });
  await expect(trigger).toHaveCount(0);
  await expect(title).toBeVisible();
});

test("the Home Assistant drawer stays reachable beside robot settings at 320px @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const panel = await mount(page);
  await panel.evaluate((element) => {
    element.narrow = true;
    document.addEventListener("hass-toggle-menu", () => { window.drawerOpened = true; }, { once: true });
  });
  const title = panel.getByRole("button", { name: /Matic Map .*Open Home Assistant sidebar/ });
  const settings = panel.getByRole("banner").getByRole("button", { name: /^Settings / });
  // WebKit rounds intersection ratios for fractional text widths. Check
  // the actual target edges and operate both controls before any scrolling.
  for (const button of [title, settings]) {
    await expect(button).toBeInViewport();
    const { x, y, width, height } = await button.boundingBox();
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(320);
    expect(y + height).toBeLessThanOrEqual(568);
  }
  const bounds = await title.boundingBox();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual((await settings.boundingBox()).x);
  await title.tap();
  await expect.poll(() => page.evaluate(() => window.drawerOpened)).toBe(true);
  await settings.tap();
  await expect.poll(async () => (await state(panel)).workflow).toBe("robot");
});

test("View and Layers bodies load on first opening and leave focus on their summaries", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  const requests = [];
  page.on("request", (request) => {
    if (request.url().includes("/map_studio_v4/chunks/map-control-panels-")) requests.push(request.url());
  });
  const view = map.getByRole("button", { name: "Map options", exact: true });
  const layers = map.getByRole("button", { name: "Map options", exact: true });
  await expect(map.locator(".map-control-panel")).toHaveCount(0);

  await view.click();
  await expect(map.getByRole("button", { name: "3D", exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  await expect(view).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(view).toHaveAttribute("aria-expanded", "false");
  await expect(view).toBeFocused();

  await layers.click();
  await expect(map.getByRole("button", { name: /Room names/ })).toBeVisible();
  expect(requests).toHaveLength(1);
  await expect(layers).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(layers).toHaveAttribute("aria-expanded", "false");
  await expect(layers).toBeFocused();
});

test("choosing rooms keeps the household's view and offers all three", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  const orthographic = () => map.evaluate((element) => element.rendererController.camera.orthographic);
  const heading = () => map.evaluate((element) => element.rendererController.camera.yaw);
  expect(await heading()).toBe(0);
  await setWorkflow(panel, "rooms");
  await expect.poll(async () => (await state(panel)).workflow).toBe("rooms");
  expect(await orthographic()).toBe(false);
  expect(await heading()).toBe(0);
  for (const [name, view, appearance] of [["2D rooms", "top", "rooms"], ["2D photo", "top", "photo"], ["3D", "three", "photo"]]) {
    await map.getByRole("button", { name: "Map options", exact: true }).click();
    await map.getByRole("button", { name, exact: true }).click();
    await expect.poll(async () => { const { view: v, appearance: a } = await state(panel); return [v, a]; }).toEqual([view, appearance]);
    await expect.poll(orthographic).toBe(view === "top");
    expect(await heading()).toBe(0);
  }
  await setWorkflow(panel, "none");
  await expect.poll(async () => (await state(panel)).view).toBe("three");
});

test("a view chosen during a forced 2D task returns after it", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  const orthographic = () => map.evaluate((element) => element.rendererController.camera.orthographic);
  await map.getByRole("button", { name: "Map options", exact: true }).click();
  await map.getByRole("button", { name: "2D rooms", exact: true }).click();
  await expect.poll(async () => (await state(panel)).view).toBe("top");
  await setWorkflow(panel, "draw");
  await expect.poll(async () => (await state(panel)).workflow).toBe("draw");
  await map.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(map.getByText("Your view returns when you finish this 2D task.")).toBeVisible();
  await map.getByRole("button", { name: "3D", exact: true }).click();
  await expect.poll(async () => (await state(panel)).homeView).toBe("three");
  expect(await orthographic()).toBe(true);
  await setWorkflow(panel, "none");
  await expect.poll(async () => (await state(panel)).view).toBe("three");
  await expect.poll(orthographic).toBe(false);
});

test("Layers lists independent live layers and hides zones when switched off", async ({ page }) => {
  const zone = [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]];
  const areas = { scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [],
    zones: [{ kind: "no_go", outline: zone, holes: [], room_ids: [], area_ids: [] },
      { kind: "unknown", outline: zone, holes: [], room_ids: [], area_ids: [] }] };
  const panel = await mount(page, { initialAreasCatalog: areas });
  await canvas(panel).getByRole("button", { name: "Map options", exact: true }).click();
  await expect(layerMenu(panel).getByRole("button", { name: /^Zones/ })).toHaveAttribute("aria-pressed", "true");
  await expect(layerMenu(panel).getByRole("button", { name: /Room names/ })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts()).toContain("No-go zone");
  await layerMenu(panel).getByRole("button", { name: /^Zones/ }).click();
  await expect.poll(async () => (await state(panel)).zonesVisible).toBe(false);
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts()).not.toContain("No-go zone");
});

test("Fit lives under View and double-clicking the map fits the whole scene", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  await map.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(map.getByRole("button", { name: "Fit map", exact: true })).toBeVisible();
  await map.evaluate((element) => element.rendererController.zoomAt(2));
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics().fitActive)).toBe(false);
  await map.locator(".scene-canvas").dblclick({ position: { x: 5, y: 5 } });
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics().fitActive)).toBe(true);
});

test("3D rotation keeps the rail stable and Fit map restores the heading", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  await map.evaluate((element) => element.rendererController.orbitBy(50, 0));
  await expect.poll(() => map.evaluate((element) => element.rendererController.camera.yaw)).not.toBeCloseTo(0, 3);
  await map.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(map.getByRole("button", { name: /north/i })).toHaveCount(0);
  await map.getByRole("button", { name: "Fit map", exact: true }).click();
  await expect.poll(() => map.evaluate((element) => element.rendererController.camera.yaw)).toBeCloseTo(0, 3);
});

test("Map controls help returns focus to View after Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const gallery = await loadGallery(page, { scenario: "ready" });
  const view = gallery.getByRole("button", { name: "Map options", exact: true });
  await view.click();
  await gallery.getByRole("group", { name: "View", exact: true }).getByRole("button", { name: "Map controls", exact: true }).click();
  const help = gallery.getByRole("dialog", { name: "How to move the map", exact: true });
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await expect(view).toBeFocused();
});

test("Map controls help returns focus to View after touch dismissal @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
  const view = gallery.getByRole("button", { name: "Map options", exact: true });
  await view.tap();
  await gallery.getByRole("group", { name: "View", exact: true }).getByRole("button", { name: "Map controls", exact: true }).tap();
  const help = gallery.getByRole("dialog", { name: "How to move the map", exact: true });
  await expect(help).toBeVisible();
  await help.getByRole("button", { name: "Close", exact: true }).tap();
  await expect(help).toHaveCount(0);
  await expect(view).toBeFocused();
});

test("native floor keys and gestures do not drive the map", async ({ page }) => {
  // Choosing rooms leaves the camera free, so a key the floor list uses must not also move the map.
  const gallery = await loadGallery(page, { scenario: "rooms" });
  const floor = gallery.getByRole("combobox", { name: "Choose floor", exact: true });
  await floor.focus();
  const before = await snapshot(page);
  const prevented = await floor.evaluate((element) => {
    const events = [
      ...["ArrowDown", "ArrowUp", "w", "a", "s", "d", " ", "Escape"].map((key) => new KeyboardEvent("keydown", { key, code: key === " " ? "Space" : key, bubbles: true, composed: true, cancelable: true })),
      new WheelEvent("wheel", { deltaY: 100, bubbles: true, composed: true, cancelable: true }),
      ...["gesturestart", "gesturechange", "gestureend"].map((name) => new Event(name, { bubbles: true, composed: true, cancelable: true })),
    ];
    return events.map((event) => { element.dispatchEvent(event); return event.defaultPrevented; });
  });
  expect(prevented).toEqual(Array(prevented.length).fill(false));
  expect((await snapshot(page)).workflow).toBe(before.workflow);
  expect((await snapshot(page)).cameras).toEqual(before.cameras);
  // Real browser typeahead changes the selected native option and floor.
  await floor.press("s");
  await floor.press("Enter");
  await expect(floor).toHaveValue("saved-1");
  // A saved floor opens in History, and Home keeps rooms as its place.
  await expect.poll(async () => { const state = await snapshot(page); return [state.workflow, state.selection.floorId, state.places.home]; }).toEqual(["history", "saved-1", "rooms"]);
  await floor.selectOption("current");
  await expect.poll(async () => { const state = await snapshot(page); return [state.workflow, state.selection.floorId, state.dataMode]; }).toEqual(["history", "current", "live"]);
});

test("a saved map keeps the date and the layer controls on screen @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail", narrow: true });
  const map = canvas(gallery);
  const button = map.getByRole("button", { name: "Map options", exact: true });
  await button.tap();
  const options = layerMenu(gallery);
  await expect(options).toBeVisible();
  const date = map.locator(".map-rail > .ms-chip");
  await expect(date).toBeVisible();
  await expect.poll(async () => options.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const date = el.getRootNode().querySelector(".map-rail > .ms-chip").getBoundingClientRect();
    return bounds.top >= date.bottom && bounds.bottom <= innerHeight &&
      bounds.left >= 0 && bounds.right <= innerWidth && bounds.height >= 100;
  })).toBe(true);
  await expect(options.locator("[data-layer-control=zones], [data-layer-control=trail]")).toHaveCount(0);
  const names = options.locator("[data-layer-control=labels]");
  await names.tap();
  await expect(names).toHaveAttribute("aria-pressed", "false");
  await button.tap();
  await expect(options).toHaveCount(0);
});

for (const scenario of ["ready", "history-detail"]) {
  test(`Map options leaves room to scroll at 400% zoom on ${scenario}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await page.goto(`/map-studio-v4-stage-frame#steps=${scenario}&w=320&h=256`);
    await expect(page.locator("html[data-stage-ready]")).toBeAttached();
    const gallery = page.locator(GALLERY_TAG);
    const button = canvas(gallery).getByRole("button", { name: "Map options", exact: true });
    await button.click();
    const panel = layerMenu(gallery);
    await expect(panel).toBeVisible();
    await expect.poll(async () => {
      const [box, close, sheet] = await Promise.all([panel.boundingBox(), button.boundingBox(), gallery.locator(".mobile-sheet").boundingBox()]);
      return box.height >= 88 && box.x + box.width <= close.x && box.y >= 0 && box.y + box.height <= sheet.y + 1;
    }).toBe(true);
    const names = panel.locator("[data-layer-control=labels]");
    await names.click();
    await expect(names).toHaveAttribute("aria-pressed", "false");
    await expect(panel.getByRole("button", { name: "Reset layers" })).toBeEnabled();
    await button.click();
    await expect(panel).toHaveCount(0);
    if (scenario === "history-detail") await expect(canvas(gallery).locator(".map-rail > .ms-chip")).toBeVisible();
  });
}

test("Escape closes Map options before open room settings", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready" });
  const room = gallery.locator('[data-room-disclosure="room-a"]');
  await room.click();
  const heading = gallery.getByRole("heading", { level: 2, name: "Kitchen", exact: true });
  await expect(heading).toBeFocused();
  const options = gallery.getByRole("button", { name: "Map options", exact: true });
  await options.click();
  await gallery.getByRole("button", { name: "Zoom in", exact: true }).press("Escape");
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await expect(heading).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(room).toBeFocused();
});

test("Plans keeps the selected camera and applies every view immediately", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  const choose = async name => {
    await map.getByRole("button", { name: "Map options", exact: true }).click();
    await map.getByRole("button", { name, exact: true }).click();
  };
  const camera = () => map.evaluate(element => element.rendererController.camera.orthographic);
  await setWorkflow(panel, "plans");
  await expect.poll(camera).toBe(false);
  await choose("2D photo");
  await expect.poll(camera).toBe(true);
  expect((await state(panel)).appearance).toBe("photo");
  await choose("2D rooms");
  await expect.poll(async () => (await state(panel)).appearance).toBe("rooms");
  await choose("3D");
  await expect.poll(camera).toBe(false);
  await setWorkflow(panel, "none");
  await setWorkflow(panel, "plans");
  await expect.poll(camera).toBe(false);
  expect((await state(panel)).homeView).toBeNull();
});

test("an open room keeps a failed settings check and its Try again in view", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-failed" });
  await gallery.locator('[data-room-disclosure="room-a"]').click();
  await expect(gallery.getByRole("heading", { level: 2, name: "Kitchen", exact: true })).toBeFocused();
  const line = gallery.locator(".check-lines");
  await expect(line).toContainText("Home Assistant couldn't confirm the cleaning settings for these rooms.");
  const retries = () => gallery.evaluate((element) => element.getWorkspaceSnapshot().manualRoomPreviewRetry);
  const before = await retries();
  await line.getByRole("button", { name: "Try again" }).click();
  await expect.poll(retries).toBe(before + 1);
});

for (const narrow of [false, true]) {
  test(`map loading notes sit below a saved map's date (narrow: ${narrow})`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history-detail", narrow });
    const date = canvas(gallery).locator(".map-rail > .ms-chip");
    await expect(date).toBeVisible();
    // The note shows only while a renderer module loads, so this places one where the canvas does.
    await canvas(gallery).evaluate((element) => {
      const note = document.createElement("div");
      note.className = "renderer-status placed";
      note.innerHTML = '<p class="loading">Loading map details and room names…</p>';
      element.renderRoot.querySelector(".map-root").append(note);
    });
    const [above, below] = [await date.boundingBox(), await canvas(gallery).locator(".renderer-status.placed .loading").boundingBox()];
    expect(below.y).toBeGreaterThanOrEqual(above.y + above.height);
  });
}
