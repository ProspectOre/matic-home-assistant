// Mapping a floor, finding the robot's place on one, and dividing it into rooms again.
import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const VACUUM = "vacuum.synthetic";

async function mount(page, { mapping = null, administrator = true } = {}) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      [VACUUM]: { state: "idle", last_reported: new Date(Date.now() - 1_000).toISOString(),
        attributes: { matic_entry_id: "synthetic-entry", battery_level: 92, mapping } },
    },
  });
  await page.evaluate((administrator) => {
    const panel = window.__panelFixture.createPanel(), hass = panel.hass;
    panel.hass = { ...hass, user: { ...hass.user, is_admin: administrator } };
    document.body.append(panel);
  }, administrator);
  return page.locator(panelTag);
}

const nowBar = (panel) => panel.getByRole("region", { name: "Robot status and action" });
const actions = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service, data }) => ({ service, data })));
const report = (panel, activity, mapping) => panel.evaluate((element, { activity, vacuum, mapping }) => {
  const states = structuredClone(element.hass.states);
  states[vacuum].attributes.mapping = mapping;
  Object.assign(states[vacuum], { state: activity, last_reported: new Date().toISOString() });
  element.hass = { ...element.hass, states };
}, { activity, vacuum: VACUUM, mapping });
const settings = async (panel) => {
  await panel.getByRole("button", { name: /^Settings / }).click();
  await expect(panel.getByText("Map history", { exact: true })).toBeVisible();
};

for (const [name, service] of [["Map this floor", "start_mapping"], ["Find its place", "find_on_map"]]) {
  test(`on a floor the robot doesn't know, ${name} sends one command`, async ({ page }) => {
    const panel = await mount(page, { mapping: "new_area" });
    await expect(panel.getByText("The robot doesn't recognize this floor.")).toBeVisible();
    await panel.getByRole("button", { name, exact: true }).click();
    await expect.poll(() => actions(page)).toEqual([{ service, data: {} }]);

    await report(panel, "returning", "mapping");
    await expect(nowBar(panel).locator(".now-title")).toHaveText("Exploring the floor");
    await expect(nowBar(panel).getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
    await expect(panel.getByRole("button", { name, exact: true })).toHaveCount(0);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("idle");
  });
}

test("an unfinished map offers to go on, and a finished one offers nothing", async ({ page }) => {
  const panel = await mount(page, { mapping: "unmapped" });
  await expect(panel.getByRole("button", { name: "Start mapping", exact: true })).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Find its place", exact: true })).toHaveCount(0);
  await report(panel, "idle", null);
  await expect(panel.getByRole("button", { name: "Start mapping", exact: true })).toHaveCount(0);
});

test("only an administrator is offered the map work", async ({ page }) => {
  const panel = await mount(page, { mapping: "new_area", administrator: false });
  await expect(panel.getByRole("button", { name: "Map this floor", exact: true })).toHaveCount(0);
});

test("Robot settings say how to map another floor, and offer it there", async ({ page }) => {
  const panel = await mount(page);
  await settings(panel);
  await expect(panel.getByText("Carry the robot to the new floor.")).toBeVisible();
  await report(panel, "idle", "new_area");
  await panel.getByRole("button", { name: "Map this floor", exact: true }).click();
  await expect.poll(() => actions(page)).toEqual([{ service: "start_mapping", data: {} }]);
});

test("room labels are regenerated only after the warning", async ({ page }) => {
  const panel = await mount(page);
  await settings(panel);
  const row = panel.getByRole("button", { name: /^Regenerate room labels/ });
  await row.click();
  await expect(panel.getByText("It can't be undone.")).toBeVisible();
  expect(await actions(page)).toEqual([]);
  await expect(row.nth(1)).toHaveAccessibleDescription(/resets the edges and names/);
  await row.nth(1).click();
  await expect.poll(() => actions(page)).toEqual([{ service: "regenerate_room_labels", data: {} }]);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("idle");

  await report(panel, "docked", "labeling_rooms");
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Labeling rooms");
});

test("a refused request says why and leaves the controls free", async ({ page }) => {
  const panel = await mount(page);
  await settings(panel);
  await panel.evaluate((element) => {
    element.hass = { ...element.hass, callService: () => Promise.reject(Object.assign(new Error("busy"),
      { translation_domain: "matic_robot", translation_key: "robot_busy" })) };
  });
  const row = panel.getByRole("button", { name: /^Regenerate room labels/ });
  await row.click();
  await row.nth(1).click();
  await expect(panel.locator("[data-notice-toast]")).toContainText("The robot is busy, so nothing was sent.");
  await expect(row.nth(1)).not.toHaveAttribute("aria-disabled", "true");
});
