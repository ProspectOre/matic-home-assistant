import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { selectMapViewToTap } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A tap on a room can clean one circle there as a dry or wet stain. The robot
// is only ever sent what the card shows, once.

// The fixture's scene: 1.5 cm cells from (0.15 m, 0.15 m).
const ROOMS = [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }];
const PLANS = { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" }, rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [], selected_plan: null };
const robot = (state) => ({ "vacuum.synthetic": { state, attributes: { matic_entry_id: "synthetic-entry" } } });

const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS,
    initialPlanCatalog: PLANS, posePosition: [1.35, 1.1], initialRobotStates: robot("docked"), ...options });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  const mapKey = panel.locator(".map-key");
  const narrow = (page.viewportSize()?.width ?? 0) <= 600;
  if (narrow && await mapKey.evaluate((element) => element.open)) await mapKey.locator("summary").click();
  await selectMapViewToTap(panel, "2D photo");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  await panel.locator("matic-map-canvas-v4").evaluate((element) => element.rendererController.setCamera({
    ...element.rendererController.camera, targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const tap = async (page, panel) => {
  const at = await panel.locator("matic-map-canvas-v4").evaluate((canvas) => {
    const spot = canvas.rendererController.mapToScreen({ x: 0.5, y: 0.9 });
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + spot.x, y: box.top + spot.y };
  });
  await page.mouse.click(at.x, at.y);
};
const card = (panel) => panel.locator(".inspect");
const button = (panel, name) => card(panel).getByRole("button", { name, exact: true });
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls);
const notice = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().notice?.key);
const openForm = async (page, panel) => {
  await tap(page, panel);
  await button(panel, "Clean a stain").click();
  await expect(card(panel).getByRole("heading", { name: "Clean a stain" })).toBeVisible();
};

test("a stain is cleaned where the room was tapped, at the size and kind chosen @safety", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  await expect(card(panel).getByRole("radio", { name: /Dry stain/ })).toBeChecked();
  await expect(card(panel).locator("[data-zone-width]")).toHaveText("0.6 m");
  await card(panel).getByRole("slider", { name: "Width" }).focus();
  await page.keyboard.press("ArrowRight");
  await card(panel).getByRole("radio", { name: /Wet spill/ }).check();
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);
  // Choosing sends nothing.
  expect(await calls(page)).toEqual([]);

  await button(panel, "Clean this spot").click();
  await expect.poll(async () => (await calls(page)).length).toBe(1);
  const key = await panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  const [{ service, data }] = await calls(page);
  expect(service).toBe("clean_stain");
  expect(data).toMatchObject({ room: "room-a", stain: "wet", map_session_key: key });
  expect(data.radius).toBeCloseTo(0.35, 5);
  expect(data.x).toBeCloseTo(0.5, 1);
  expect(data.y).toBeCloseTo(0.9, 1);
  // The card goes back to the room, whose actions wait for the robot's report.
  await expect(button(panel, "Clean this spot")).toHaveCount(0);
  await expect(button(panel, "Clean a stain")).toBeDisabled();
});

test("Cancel sends nothing and gives the room's card back", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  await button(panel, "Cancel").click();
  await expect(button(panel, "Clean a stain")).toBeEnabled();
  expect(await calls(page)).toEqual([]);
});

test("a stain can't be started while the robot is cleaning", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: robot("cleaning") });
  await tap(page, panel);
  await expect(panel.locator(".inspect")).toBeVisible();
  await expect(button(panel, "Clean a stain")).toHaveCount(0);
});

test("a refused stain says why", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  await page.evaluate(() => window.__panelFixture.failNextService("clean_stain",
    { translation_domain: "matic_robot", translation_key: "stain_in_no_go_zone" }));
  await button(panel, "Clean this spot").click();
  await expect.poll(() => notice(panel)).toBe("v4_notice_stain_near_no_go");
});

test("an open form tells a robot that stopped answering from a map that changed", async ({ page }) => {
  const panel = await mount(page);
  await openForm(page, panel);
  const reason = (patch) => panel.locator("matic-map-canvas-v4").evaluate(async (canvas, patch) => {
    const { host, resources } = canvas.state;
    canvas.state = { ...canvas.state, host: { ...host, ...patch.host },
      resources: { ...resources, entry: { ...resources.entry, ...patch.entry } } };
    await canvas.updateComplete;
    const form = canvas.renderRoot.querySelector(".inspect");
    const confirm = [...form.querySelectorAll("button")].find((button) => button.textContent.trim() === "Clean this spot");
    return { text: form.textContent, disabled: confirm.disabled };
  }, patch);
  const offline = await reason({ host: { robotConnected: false } });
  expect(offline.disabled).toBe(true);
  expect(offline.text).not.toContain("The map changed");
  const replaced = await reason({ host: { robotConnected: true }, entry: { mapSessionKey: "c".repeat(64) } });
  expect(replaced.disabled).toBe(true);
  expect(replaced.text).toContain("The map changed");
});
