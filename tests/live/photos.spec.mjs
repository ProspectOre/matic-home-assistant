// Photos from the robot's camera, through Home Assistant to the Photos space.
import { expect } from "@playwright/test";
import { openPhotos } from "../browser/map_studio_v4_space_nav.mjs";
import { cleaningPanel, entity, openMaticMap, test, workspaceState } from "./live_robot.mjs";

const photos = async (robot) => (await robot.state()).photos;
const space = (page) => cleaningPanel(page).getByRole("region", { name: "Photos", exact: true });
// Browsers can put either punctuation or a word between the date and time.
const taken = (page) => space(page).getByRole("listitem")
  .getByRole("button", { name: /\d{4}\D+\d{1,2}:\d{2}/u });

test("a photo is taken, starred, and deleted from the robot", async ({ page, robot }) => {
  test.setTimeout(120_000);
  await openMaticMap(page);
  await openPhotos(page);
  const before = await photos(robot);
  // An earlier test's photos take a moment to be listed.
  await expect(taken(page)).toHaveCount(before, { timeout: 30_000 });
  await robot.step("queue_photo");
  await space(page).getByRole("button", { name: "Take photo now", exact: true }).click();
  await expect(taken(page)).toHaveCount(before + 1, { timeout: 30_000 });
  expect(await photos(robot)).toBe(before + 1);
  expect((await entity(page, "^image\\.")).state).not.toBe("unknown");

  await taken(page).first().click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("img")).toBeVisible();
  await viewer.getByRole("button", { name: "Star", exact: true }).click();
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  await space(page).getByRole("button", { name: "Starred only" }).click();
  await expect(taken(page)).toHaveCount(1);

  await taken(page).first().click();
  await viewer.getByRole("button", { name: "Delete photo", exact: true }).click();
  await page.getByRole("dialog").last().getByRole("button", { name: /^Delete/u }).last().click();
  await expect.poll(() => photos(robot), { timeout: 30_000 }).toBe(before);
});

test("a photo trip visits two rooms, photographs each and docks", async ({ page, robot }) => {
  test.setTimeout(180_000);
  await openMaticMap(page);
  await openPhotos(page);
  await space(page).getByRole("button", { name: "Photo privacy", exact: true }).click();
  const panel = cleaningPanel(page);
  await panel.getByRole("checkbox", { name: "Allow photo trips" }).check();
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(panel.getByText("Photo settings saved.")).toBeVisible({ timeout: 20_000 });

  const before = await photos(robot);
  await robot.step("queue_photo");
  await robot.step("queue_photo");
  await space(page).getByRole("button", { name: "Choose a spot", exact: true }).click();
  const rooms = space(page).getByLabel("Or choose a room");
  await rooms.selectOption({ index: 1 });
  await space(page).getByRole("button", { name: "Add another spot", exact: true }).click();
  await rooms.selectOption({ index: 2 });
  await space(page).getByRole("button", { name: "Take 2 photos", exact: true }).click();
  await expect.poll(() => photos(robot), { timeout: 90_000 }).toBe(before + 2);
  await expect.poll(async () => (await robot.state()).phase, { timeout: 30_000 }).toBe("returning");
  await robot.step("arrive_at_dock");
  await expect.poll(async () => (await workspaceState(page)).activity, { timeout: 30_000 }).toBe("docked");
  await expect(space(page).getByRole("button", { name: /Kitchen/u }).first()).toBeVisible({ timeout: 30_000 });
});
