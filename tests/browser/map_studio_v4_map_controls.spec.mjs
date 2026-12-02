import { expect, test } from "@playwright/test";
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
const layerMenu = (panel) => panel.locator(".map-control-panel[aria-label='Layers']");
const setWorkflow = (panel, workflow) => panel.locator("matic-map-shell-v4").evaluate((shell, value) => shell.dispatchEvent(
  new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: value }, bubbles: true, composed: true }),
), workflow);

test("View and Layers bodies load on first opening and leave focus on their summaries", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  const requests = [];
  page.on("request", (request) => {
    if (request.url().includes("/map_studio_v4/chunks/map-control-panels-")) requests.push(request.url());
  });
  const view = map.getByRole("button", { name: "View", exact: true });
  const layers = map.getByRole("button", { name: "Layers", exact: true });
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

test("View offers three presets and remembers the household choice during a forced 2D task", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  await map.getByRole("button", { name: "View", exact: true }).click();
  await map.getByRole("button", { name: "2D rooms", exact: true }).click();
  await expect.poll(async () => (await state(panel)).appearance).toBe("rooms");
  expect((await state(panel)).view).toBe("top");

  await setWorkflow(panel, "rooms");
  await expect.poll(async () => (await state(panel)).workflow).toBe("rooms");
  await map.getByRole("button", { name: "View", exact: true }).click();
  const threeD = map.getByRole("button", { name: "3D view · choose rooms in 2D", exact: true });
  await expect(threeD).toBeVisible();
  await threeD.click();
  await expect.poll(() => map.evaluate((element) => element.state.view)).toBe("three");
  expect(await map.evaluate((element) => element.state.workflow)).toBe("rooms");
  expect((await state(panel)).homePresentation).toMatchObject({ view: "three" });
  expect(await map.evaluate((element) => element.rendererController.camera.orthographic)).toBe(true);

  await setWorkflow(panel, "none");
  await expect.poll(async () => (await state(panel)).workflow).toBe("none");
  await expect.poll(async () => (await state(panel)).view).toBe("three");
  await expect.poll(async () => map.evaluate((element) => element.rendererController.camera.orthographic)).toBe(false);
});

test("Layers lists independent live layers and hides no-go zones when switched off", async ({ page }) => {
  const zone = [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]];
  const areas = { scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null,
    zones: [{ kind: "no_go", outline: zone, holes: [], room_ids: [], area_ids: [] },
      { kind: "unknown", outline: zone, holes: [], room_ids: [], area_ids: [] }] };
  const panel = await mount(page, { initialAreasCatalog: areas });
  await canvas(panel).getByRole("button", { name: "Layers", exact: true }).click();
  await expect(layerMenu(panel).getByRole("button", { name: /No-go zones/ })).toHaveAttribute("aria-pressed", "true");
  await expect(layerMenu(panel).getByRole("button", { name: /Room names/ })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts()).toContain("No-go zone");
  await layerMenu(panel).getByRole("button", { name: /No-go zones/ }).click();
  await expect.poll(async () => (await state(panel)).zonesVisible).toBe(false);
  await expect.poll(() => panel.locator(".map-key li").allInnerTexts()).not.toContain("No-go zone");
});

test("Fit lives under View and double-clicking the map fits the whole scene", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  await map.getByRole("button", { name: "View", exact: true }).click();
  await expect(map.getByRole("button", { name: "Fit map", exact: true })).toBeVisible();
  await map.evaluate((element) => element.rendererController.zoomAt(2));
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics().fitActive)).toBe(false);
  await map.locator(".scene-canvas").dblclick({ position: { x: 5, y: 5 } });
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics().fitActive)).toBe(true);
});

test("Compass appears after a 3D rotation and resets the camera heading", async ({ page }) => {
  const panel = await mount(page);
  const map = canvas(panel);
  await expect(map.locator("[data-compass-reset]")).toHaveCount(0);
  await map.evaluate((element) => element.rendererController.orbitBy(50, 0));
  await expect(map.getByRole("button", { name: "Reset compass to north" })).toBeVisible();
  await map.getByRole("button", { name: "Reset compass to north" }).click();
  await expect.poll(() => map.evaluate((element) => element.rendererController.camera.yaw)).toBeCloseTo(-Math.PI / 4, 3);
});
