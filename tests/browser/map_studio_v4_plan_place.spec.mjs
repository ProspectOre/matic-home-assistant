// The plan that Plans was left at, while the saved plans are read again behind another space.
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { robotButton, spaceTab } from "./map_studio_v4_space_nav.mjs";

const plan = (id, name) => ({
  id, name, enabled: true, run_behavior: "intelligent",
  rooms: [{ room_id: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }],
  room_order: ["room-a"], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
  next_run_preview: {
    preview_token: "e".repeat(64), blocker: null, mission_boundaries: [],
    entries: [{ kind: "room", room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
  },
});
const DAILY = plan("daily", "Daily clean"), WEEKEND = plan("weekend", "Weekend refresh");
const PLACES = {
  Home: (panel) => spaceTab(panel, "Home"),
  Activity: (panel) => spaceTab(panel, "Activity"),
  "robot settings": robotButton,
};

/** Leaves the second plan's page for `place`, where the panel reads `plans` again. */
const readAgainBehind = async (page, place, plans) => {
  const { panelTag } = await installPanelFixture(page, { initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [DAILY, WEEKEND] } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await spaceTab(panel, "Plans").click();
  await panel.getByRole("button", { name: /^Weekend refresh/ }).first().click();
  await expect(panel.getByRole("heading", { name: "Weekend refresh" })).toBeVisible();
  await PLACES[place](panel).click();
  await expect(panel.getByRole("heading", { name: "Weekend refresh" })).toHaveCount(0);
  await page.evaluate((next) => {
    window.__panelFixture.setPlanCatalog({ plans: next });
    window.__panelFixture.announce("plans");
  }, plans);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.value.plans.map(({ name }) => name)))
    .toEqual(plans.map(({ name }) => name));
  await spaceTab(panel, "Plans").click();
  return panel;
};

for (const place of Object.keys(PLACES)) {
  test(`Plans comes back to the plan it was left at after a read behind ${place}`, async ({ page }) => {
    const panel = await readAgainBehind(page, place, [{ ...DAILY, name: "Every day" }, WEEKEND]);
    await expect(panel.getByRole("heading", { name: "Weekend refresh" })).toBeVisible();
    expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().planDraft.id)).toBe("weekend");
  });

  test(`Plans opens its list once the plan it was left at is deleted behind ${place}`, async ({ page }) => {
    const panel = await readAgainBehind(page, place, [DAILY]);
    await expect(panel.getByRole("button", { name: "Create a plan" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Daily clean" })).toHaveCount(0);
  });
}
