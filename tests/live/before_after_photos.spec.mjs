// A plan that photographs its room before it cleans it, and again from the dock.
import { expect } from "@playwright/test";
import { openPhotos, spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { callWS, cleaningPanel, entity, openMaticMap, robotIs, runEnds, runIsUnderWay, statusBar, test } from "./live_robot.mjs";

const photos = async (robot) => (await robot.state()).photos;

test("a plan's room is photographed before and after its clean", async ({ page, robot }) => {
  test.setTimeout(240_000);
  const panel = cleaningPanel(page);
  await openMaticMap(page);
  await openPhotos(page);
  await panel.getByRole("button", { name: "Photo privacy", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Allow photo trips" }).check();
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(panel.getByText("Photo settings saved.")).toBeVisible({ timeout: 20_000 });

  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  await panel.getByRole("textbox", { name: "Plan name" }).fill("Photographed");
  await panel.getByRole("checkbox", { name: "Include Kitchen" }).check();
  await panel.getByText("Rules", { exact: true }).click();
  await panel.getByRole("switch", { name: "Before and after photos" }).click();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  // Leaving the page sooner could cut the save short.
  await expect.poll(() => entity(page, "^button\\..*photographed")).not.toBeNull();

  await openMaticMap(page);
  await spaceTab(page, "Plans").click();
  const before = await photos(robot);
  for (let photo = 0; photo < 2; photo++) await robot.step("queue_photo");
  await panel.getByRole("button", { name: "Run Photographed", exact: true }).click();
  await expect(statusBar(page).locator(".now-title")).toHaveText("Taking photos", { timeout: 30_000 });
  await expect(statusBar(page).getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
  // A drive, followed by a wait for the robot to stand still and for its photo.
  await expect.poll(async () => (await robot.state()).phase, { timeout: 90_000 }).toBe("cleaning");
  expect(await photos(robot)).toBe(before + 1);

  await runIsUnderWay(page);
  await robot.step("finish_room");
  await robot.step("finish_session");
  await runEnds(page, "completed");
  expect(await photos(robot)).toBe(before + 1);
  await robot.step("arrive_at_dock");
  await expect.poll(() => photos(robot), { timeout: 90_000 }).toBe(before + 2);
  await robotIs(robot, "returning");
  await robot.step("arrive_at_dock");

  await openMaticMap(page);
  await spaceTab(page, "Activity").click();
  await expect(panel.getByRole("button", { name: /^After a clean/u })).toBeVisible({ timeout: 30_000 });
  await panel.locator("[data-run]").first().click();
  const pairs = panel.getByRole("region", { name: "Before and after" });
  await expect(pairs.getByRole("listitem")).toHaveCount(1);
  await expect(pairs.locator("img")).toHaveCount(2);
  await pairs.getByRole("button", { name: /After/u }).first().click();
  const viewer = page.getByRole("dialog");
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figcaption span")).toHaveText(["Before", "After"]);
  await expect(viewer.getByRole("img")).toHaveCount(2);

  // The robot is shared, and later tests list its plans.
  await callWS(page, { type: "call_service", domain: "matic_robot", service: "delete_plan",
    service_data: { plan: "Photographed" }, target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
});
