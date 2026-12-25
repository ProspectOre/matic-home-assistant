// What a map card is about stays in view: the map gives way to the card and
// comes back when the card closes.
import { expect, test } from "@playwright/test";
import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { id: "room-b", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];

const mount = async (page, size) => {
  await page.setViewportSize(size);
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: ROOMS,
    posePosition: [1.35, 1.1],
    initialAreasCatalog: { scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null, zones: [] },
    initialPlanCatalog: { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" },
      rooms: ROOMS.map(({ id, name }) => ({ room_id: id, name })), plans: [], selected_plan: null },
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => {
    document.body.style.margin = "0";
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  const canvas = panel.locator("matic-map-canvas-v4");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  await selectMapView(panel, "2D photo");
  await page.keyboard.press("Escape");
  // The sheet takes its height once Home's content is in, and the map gives up that room.
  await canvas.evaluate(async (element) => {
    const map = element.renderRoot.querySelector(".scene-canvas");
    for (let height = 0, still = 0; still < 15; still += 1) {
      await new Promise(requestAnimationFrame);
      if (map.getBoundingClientRect().height !== height) [height, still] = [map.getBoundingClientRect().height, 0];
    }
  });
  // Close enough that a card at the bottom of the map lies over the spot.
  await canvas.evaluate((element) => {
    const { rendererController: renderer } = element;
    renderer.setCamera({ ...renderer.camera, targetX: 0, targetZ: 0, distance: 1.6 });
  });
  return { canvas, card: panel.locator(".inspect") };
};

const place = (canvas, [x, y]) => canvas.evaluate((element, at) => {
  const map = element.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
  const point = element.rendererController.mapToScreen(at);
  return { x: map.left + point.x, y: map.top + point.y };
}, { x, y });

/** Where the map is centered and its zoom against the fit, which stays the same while the panel settles and the map changes size. */
const camera = (canvas) => canvas.evaluate((element) => {
  const { rendererController: renderer } = element;
  const { targetX, targetZ, distance } = renderer.camera;
  return [targetX, targetZ, distance / renderer.diagnostics().fitDistance].map((value) => Number(value.toFixed(3)));
});

/** Whether the card covers a point of the map. */
const covered = async (canvas, card, at) => {
  const [{ x, y }, box] = [await place(canvas, at), await card.boundingBox()];
  return x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
};

const SPOT = [0.5, 0.9];

// On the phone, a spot low enough that the card would cover it if the map stayed.
for (const [device, size, spot] of [["phone", { width: 390, height: 844 }, [0.5, 1.25]], ["desktop", { width: 1366, height: 768 }, SPOT]]) {
  test(`a card on a ${device} never covers its spot, and gives the map back`, async ({ page }) => {
    const { canvas, card } = await mount(page, size);
    const sheet = () => canvas.evaluate((element) => element.optionsSheet?.detent ?? null);
    const [before, open] = [await camera(canvas), await sheet()];
    const button = (name) => card.getByRole("button", { name, exact: true });
    const { x, y } = await place(canvas, spot);
    await page.mouse.click(x, y);
    await expect(card).toBeVisible();
    await expect.poll(() => covered(canvas, card, spot)).toBe(false);

    await button("Clean a stain").click();
    await expect(button("Clean this spot")).toBeVisible();
    await expect.poll(() => covered(canvas, card, spot)).toBe(false);
    if (device === "phone") {
      await expect.poll(sheet).toBe("peek");
      await expect.poll(() => camera(canvas)).not.toEqual(before);
    }
    await button("Cancel").click();
    await button("Close details").click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => camera(canvas)).toEqual(before);
    await expect.poll(sheet).toBe(open);
  });
}

test("a map moved by hand while a card shows stays where it was put", async ({ page }) => {
  const { canvas, card } = await mount(page, { width: 390, height: 844 });
  const { x, y } = await place(canvas, SPOT);
  await page.mouse.click(x, y);
  await expect.poll(() => covered(canvas, card, SPOT)).toBe(false);
  await canvas.evaluate((element) => {
    const { rendererController: renderer } = element;
    renderer.setCamera({ ...renderer.camera, targetX: renderer.camera.targetX + 0.2 });
  });
  const put = await camera(canvas);
  await card.getByRole("button", { name: "Close details", exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await camera(canvas)).toEqual(put);
});
