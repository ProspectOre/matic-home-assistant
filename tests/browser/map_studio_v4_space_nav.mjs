import { expect } from "@playwright/test";

// The way between the panel's places (docs/redesign/structure.md): the
// spaces' tabs, a tab list on wide screens and a tab bar of buttons on a
// phone, the rows of the Plans and Activity roots, and the robot's name.

export const spaceTab = (root, name) => root.getByRole("tablist", { name: "Spaces" }).getByRole("tab", { name, exact: true })
  .or(root.getByRole("navigation", { name: "Spaces" }).getByRole("button", { name, exact: true }));

// Your areas: the Plans root's Custom areas row.
export async function openCustomAreas(root) {
  await spaceTab(root, "Plans").click();
  await root.getByRole("button", { name: /^Custom areas/ }).click();
}

// Photos: the Activity root's Photos row.
export async function openPhotos(root) {
  await spaceTab(root, "Activity").click();
  const timeline = root.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("button", { name: "Photos", exact: true }).click();
  const tour = timeline.getByRole("button", { name: /^Photo tour/ }).first();
  const open = timeline.getByRole("button", { name: "Open Photos", exact: true });
  await expect(tour.or(open)).toBeVisible();
  if (await tour.isVisible()) await tour.click();
  else await open.click();
}

// Map history: a saved-map item in the Activity timeline.
export async function openSavedMaps(root) {
  await spaceTab(root, "Activity").click();
  const timeline = root.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("button", { name: "Maps", exact: true }).click();
  const updated = timeline.getByRole("button", { name: /^Map updated/ }).first();
  await expect(updated).toBeVisible();
  await updated.click();
  await expect(root.getByRole("heading", { name: "Map history", exact: true })).toBeVisible();
}

// Robot settings, from the robot's name in the app bar.
export const robotButton = (root) => root.locator(".robot-name");

// The robot switcher, a row of robot settings when there is a robot to
// switch to; opens robot settings unless they show.
export async function robotPicker(root) {
  const picker = root.getByRole("combobox", { name: "Robot", exact: true });
  if (!(await picker.count())) await robotButton(root).click();
  return picker;
}
