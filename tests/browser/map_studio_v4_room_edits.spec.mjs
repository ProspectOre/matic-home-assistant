import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { selectMapViewToTap } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// A room's card merges it with the rooms beside it, cuts it in two or deletes
// it. The robot is sent only what the card shows, once.

// The fixture's scene: 1.5 cm cells from (0.15 m, 0.15 m). The study is not
// beside the kitchen, and the shed is beside nothing.
const box = (left, right) => [[left, 0], [right, 0], [right, 80], [left, 80]];
const ROOMS = [
  { id: "room-a", name: "Kitchen", center: [30, 40], boundary: box(0, 60) },
  { id: "room-b", name: "Office", center: [80, 40], boundary: box(60, 100) },
  { id: "room-c", name: "Study", center: [120, 40], boundary: box(100, 140) },
  { id: "room-d", name: "Shed", center: [190, 40], boundary: box(170, 210) },
];
const plan = (name, ids) => ({ id: name.toLowerCase(), name, enabled: true, run_behavior: "ordered", return_to_base: true, room_order: ids,
  rooms: ids.map((id) => ({ room_id: id, cleaning_mode: "vacuum", coverage_setting: "standard" })) });
const PLANS = { cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "quick" }, rooms: ROOMS.map(({ id, name, boundary }) => ({ room_id: id, name, boundary })),
  plans: [plan("Evening", ["room-b"])], selected_plan: null };
const AREAS = { scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null, floor_token: "f".repeat(64), zones: [] };

const robot = (state) => ({ "vacuum.synthetic": { state, attributes: { matic_entry_id: "synthetic-entry" } } });

/** Opens the map with the rooms endpoint answered by `answers`, in order; the last one repeats. */
const mount = async (page, answers = [{ status: 204 }], options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS,
    initialPlanCatalog: PLANS, initialAreasCatalog: AREAS, posePosition: [1.35, 1.1], initialRobotStates: robot("docked"), ...options });
  await page.evaluate((replies) => {
    const panel = window.__panelFixture.createPanel();
    const { fetchWithAuth } = panel.hass;
    window.__roomRequests = [];
    panel.hass.fetchWithAuth = async (path, init = {}) => {
      if (!path.startsWith("/api/matic_robot/rooms/")) return fetchWithAuth(path, init);
      window.__roomRequests.push({ path, method: init.method, body: JSON.parse(init.body) });
      await window.__roomGate;
      const { status, error } = replies.length > 1 ? replies.shift() : replies[0];
      return new Response(status === 204 ? null : JSON.stringify({ error }), { status });
    };
    document.body.append(panel);
  }, answers);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  await selectMapViewToTap(panel, "2D photo");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().view)).toBe("top");
  // The fixture's photo is a few cells wide, so its own fit is far closer than the rooms.
  await panel.locator("matic-map-canvas-v4").evaluate((element) => element.rendererController.setCamera({
    ...element.rendererController.camera, targetX: 0, targetZ: 0, distance: 1.2 }));
  return panel;
};
const tap = async (page, panel, x, y) => {
  const at = await panel.locator("matic-map-canvas-v4").evaluate((canvas, point) => {
    const spot = canvas.rendererController.mapToScreen(point);
    const frame = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: frame.left + spot.x, y: frame.top + spot.y };
  }, { x, y });
  await page.mouse.click(at.x, at.y);
};
const card = (panel) => panel.locator(".inspect");
const button = (panel, name) => card(panel).getByRole("button", { name, exact: true });
const requests = (page) => page.evaluate(() => window.__roomRequests);
const notice = (panel) => panel.evaluate((element) => {
  const { tone, key } = element.getWorkspaceSnapshot().notice ?? {};
  return { tone, key };
});
const mapKeyOf = (panel) => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry.mapSessionKey);
const slide = (panel, name, value) => card(panel).getByRole("slider", { name }).evaluate((input, next) => {
  input.value = String(next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}, value);
const editRoom = async (page, panel, choice) => {
  await tap(page, panel, 0.5, 0.9);
  await button(panel, "Edit room").click();
  await button(panel, choice).click();
};
const expectAccessible = async (page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
};

test("rooms side by side are merged under one name @safety", async ({ page }) => {
  const panel = await mount(page);
  await editRoom(page, panel, "Merge with another room");
  const room = (name) => card(panel).getByRole("checkbox", { name, exact: true });
  const name = card(panel).getByRole("textbox", { name: "Name of the merged room" });
  await expect(room("Office")).toBeVisible();
  await expect(room("Study")).toHaveCount(0);
  await expect(room("Shed")).toHaveCount(0);
  await expect(name).toHaveValue("Kitchen");
  await expect(button(panel, "Merge rooms")).toBeDisabled();
  await room("Office").check();
  await expect(card(panel).getByText("Used in Evening. Check these plans afterwards.")).toBeVisible();
  // The office brings the study within reach, and takes it along when it goes.
  await room("Study").check();
  await room("Office").uncheck();
  await expect(room("Study")).toHaveCount(0);
  await expect(button(panel, "Merge rooms")).toBeDisabled();
  await room("Office").check();
  await expect(room("Study")).not.toBeChecked();
  await name.fill(" ");
  await expect(button(panel, "Merge rooms")).toBeDisabled();
  await name.fill("Kitchen and office ");
  await expectAccessible(page);
  expect(await requests(page)).toEqual([]);

  await page.evaluate(() => { window.__roomGate = new Promise((resolve) => { window.__openRoomGate = resolve; }); });
  await button(panel, "Merge rooms").click();
  await expect(button(panel, "Merge rooms")).toBeDisabled();
  await expect(name).toBeDisabled();
  await page.evaluate(() => window.__openRoomGate());
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_room_merged" });
  await expect(card(panel)).toHaveCount(0);
  expect(await requests(page)).toEqual([{ method: "POST", path: "/api/matic_robot/rooms/synthetic-entry",
    body: { action: "merge", rooms: ["room-a", "room-b"], name: "Kitchen and office", map_session_key: await mapKeyOf(panel) } }]);
});

test("a room with nothing beside it has nothing to merge with", async ({ page }) => {
  const panel = await mount(page, undefined, { sceneRooms: [ROOMS[0], ROOMS[3]] });
  await editRoom(page, panel, "Merge with another room");
  await expect(card(panel).getByRole("alert")).toContainText("No other room touches this one");
  await button(panel, "Cancel").click();
  await expect(button(panel, "Edit room")).toBeVisible();
});

test("a room is cut along the line the map shows @safety", async ({ page }) => {
  const panel = await mount(page);
  await editRoom(page, panel, "Split room");
  // It starts where the room is narrowest at the tapped spot: straight across.
  await expect(card(panel).getByRole("slider", { name: "Turn the line" })).toHaveValue("0");
  const drawn = (x, y) => panel.locator("matic-map-canvas-v4").evaluate((element, point) => {
    const overlay = element.renderRoot.querySelector(".overlay-canvas"), at = element.rendererController.mapToScreen(point);
    return [...overlay.getContext("2d").getImageData(Math.round(at.x * overlay.width / overlay.clientWidth), Math.round(at.y * overlay.height / overlay.clientHeight), 1, 1).data].join();
  }, { x, y });
  const before = await drawn(0.6, 0.6);
  await slide(panel, "Move the line", -0.3);
  await expect.poll(() => drawn(0.6, 0.6)).not.toBe(before);
  await expectAccessible(page);
  expect(await requests(page)).toEqual([]);
  await button(panel, "Split room").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_room_split_done" });
  const [{ body }, ...more] = await requests(page);
  expect(more).toEqual([]);
  expect(body).toMatchObject({ action: "split", room: "room-a", map_session_key: await mapKeyOf(panel) });
  // From just past one wall to just past the other.
  expect(body.start.x).toBeCloseTo(0.1, 5);
  expect(body.end.x).toBeCloseTo(1.1, 5);
  expect(body.start.y).toBeCloseTo(0.6, 1);
  expect(body.end.y).toBeCloseTo(body.start.y, 5);
});

test("a cut turns about where it was moved to, and stays in the room it is in", async ({ page }) => {
  const panel = await mount(page);
  await editRoom(page, panel, "Split room");
  await slide(panel, "Move the line", -0.3);
  await slide(panel, "Turn the line", 90);
  await expect(card(panel).getByRole("slider", { name: "Move the line" })).toHaveValue("0");
  await button(panel, "Split room").click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  const [{ body: { start, end } }] = await requests(page);
  expect(start.x).toBeCloseTo(0.5, 1);
  expect(end.x).toBeCloseTo(start.x, 5);
  expect(start.y).toBeCloseTo(0.1, 5);
  expect(end.y).toBeCloseTo(1.4, 5);
});

test("a room is deleted only after a question @safety", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "robot_busy" }, { status: 204 }]);
  await editRoom(page, panel, "Delete room");
  await expect(card(panel).getByText("Home Assistant can't undo it", { exact: false })).toBeVisible();
  await button(panel, "Cancel").click();
  expect(await requests(page)).toEqual([]);
  await button(panel, "Edit room").click();
  await button(panel, "Delete room").click();
  await button(panel, "Delete room").click();
  await expect(card(panel).getByRole("alert")).toContainText("Home Assistant has recorded its clean");
  await button(panel, "Delete room").click();
  await expect.poll(() => notice(panel)).toEqual({ tone: "success", key: "v4_room_deleted" });
  expect(await requests(page)).toEqual(Array(2).fill({ method: "POST", path: "/api/matic_robot/rooms/synthetic-entry",
    body: { action: "delete", room: "room-a", map_session_key: await mapKeyOf(panel) } }));
});

for (const [name, answer] of [["not confirmed", { status: 409, error: "room_unconfirmed" }], ["answered by a broken gateway", { status: 502 }]]) {
  test(`an edit ${name} asks for a look at the map and is sent once @safety`, async ({ page }) => {
    const panel = await mount(page, [answer]);
    await editRoom(page, panel, "Delete room");
    await button(panel, "Delete room").click();
    await expect.poll(() => notice(panel)).toEqual({ tone: "warning", key: "v4_room_edit_unconfirmed" });
    await expect(card(panel)).toHaveCount(0);
    expect(await requests(page)).toHaveLength(1);
  });
}

test("a refusal after the card was closed is a notice", async ({ page }) => {
  const panel = await mount(page, [{ status: 409, error: "only_room" }]);
  await editRoom(page, panel, "Delete room");
  await page.evaluate(() => { window.__roomGate = new Promise((resolve) => { window.__openRoomGate = resolve; }); });
  await button(panel, "Delete room").click();
  await expect.poll(() => requests(page)).toHaveLength(1);
  await button(panel, "Close details").click();
  await page.evaluate(() => window.__openRoomGate());
  await expect.poll(() => notice(panel)).toEqual({ tone: "error", key: "v4_room_edit_refused" });
});

for (const state of ["cleaning", "error"]) test(`a robot that turns to ${state} stops the edit`, async ({ page }) => {
  const panel = await mount(page);
  await editRoom(page, panel, "Delete room");
  await panel.evaluate((element, states) => { element.hass = { ...element.hass, states: { ...element.hass.states, ...states } }; }, robot(state));
  await expect(button(panel, "Delete room")).toBeDisabled();
  await expect(card(panel).getByRole("alert")).toContainText("until the robot is connected and ready");
  // The map is still the one that was tapped, so nothing says it changed.
  await expect(card(panel).getByText("The map changed")).toHaveCount(0);
  expect(await requests(page)).toEqual([]);
});

test("a robot that can't be found was sent nothing", async ({ page }) => {
  const panel = await mount(page, [{ status: 404, error: "robot_unavailable" }]);
  await editRoom(page, panel, "Delete room");
  await button(panel, "Delete room").click();
  await expect(card(panel).getByRole("alert")).toContainText("so nothing was sent");
});

for (const [name, width, height] of [["a small phone", 320, 568], ["a phone", 390, 844]]) {
  test(`each edit fits ${name} @mobile`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const panel = await mount(page);
    for (const [choice, confirm] of [["Merge with another room", "Merge rooms"], ["Split room", "Split room"], ["Delete room", "Delete room"]]) {
      if (await card(panel).count()) await button(panel, "Edit room").click();
      else {
        await tap(page, panel, 0.5, 0.9);
        await button(panel, "Edit room").click();
      }
      await button(panel, choice).click();
      for (const target of [button(panel, confirm), button(panel, "Cancel")]) {
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeInViewport({ ratio: 1 });
        expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
      expect(await card(panel).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}-${confirm}.png` });
      await button(panel, "Cancel").click();
    }
  });
}
