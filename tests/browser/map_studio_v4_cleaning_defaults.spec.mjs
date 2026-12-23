// The robot's default cleaning mode and vacuum coverage in Robot settings, set
// through the select entities Home Assistant already has for them.
import { expect, test } from "@playwright/test";
import { loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";

const setting = (gallery, key, changes) => gallery.evaluate((element, [key, changes]) => {
  const state = element.getWorkspaceSnapshot();
  const [id, entity] = state.robotSettings[key];
  element.replaceWorkspaceState({ ...state, robotSettings: { ...state.robotSettings, [key]: [id, { ...entity, ...changes }] } });
}, [key, changes]);
const recordActions = (gallery) => gallery.evaluate((element) => {
  element.__actions = [];
  element.addEventListener("matic-workspace-action", ({ detail }) => element.__actions.push(detail));
});

test("Robot settings shows the cleaning defaults first and saves each through its select", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot" });
  await recordActions(gallery);
  const mode = gallery.getByRole("combobox", { name: "Default cleaning mode", exact: true });
  const coverage = gallery.getByRole("combobox", { name: "Default vacuum coverage", exact: true });
  await expect(mode).toHaveValue("vacuum");
  await expect(coverage).toHaveValue("standard");
  await expect(mode).toHaveAccessibleDescription("New plan rooms and one-time cleans start with these.");
  const [defaults, mopping] = await Promise.all([mode, gallery.getByRole("switch", { name: "Double-pass mopping", exact: true })]
    .map(async (control) => (await control.boundingBox()).y));
  expect(defaults).toBeLessThan(mopping);
  await coverage.selectOption("heavy_duty");
  // The field shows what the robot's select reports, not what was picked.
  await expect(coverage).toHaveValue("standard");
  await setting(gallery, "coverage_setting", { state: "heavy_duty" });
  await expect(coverage).toHaveValue("heavy_duty");
  await mode.selectOption("mop");
  await setting(gallery, "cleaning_mode", { state: "mop" });
  await expect(mode).toHaveValue("mop");
  // A mop has no coverage to choose.
  await expect(coverage).toHaveCount(0);
  expect(await gallery.evaluate((element) => element.__actions.map(({ id, setting, value }) => ({ id, setting, value })))).toEqual([
    { id: "set-robot-setting", setting: "coverage_setting", value: "heavy_duty" },
    { id: "set-robot-setting", setting: "cleaning_mode", value: "mop" },
  ]);
});

test("the cleaning defaults hold while a change saves and say why while they can't change", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot" });
  await recordActions(gallery);
  const mode = gallery.getByRole("combobox", { name: "Default cleaning mode", exact: true });
  const show = (changes) => gallery.evaluate((element, changes) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, ...changes, host: { ...state.host, ...changes.host } });
  }, changes);
  await show({ command: "pending", pendingAction: "setting:cleaning_mode" });
  await expect(mode).toHaveAccessibleDescription("Saving…");
  // The browser still lets someone pick from a select marked aria-disabled.
  await mode.evaluate((select) => { select.value = "mop"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await expect(mode).toHaveValue("vacuum");
  await show({ command: "idle", pendingAction: null, host: { robotConnected: false } });
  await expect(mode).toHaveAccessibleDescription("Can't change this until the robot is online.");
  await show({ host: { robotConnected: true, connected: false } });
  await expect(mode).toHaveAccessibleDescription("Can't change this until Home Assistant reconnects.");
  expect(await gallery.evaluate((element) => element.__actions)).toEqual([]);
  expect((await snapshot(page)).robotSettings.cleaning_mode[1].state).toBe("vacuum");
});

test("the cleaning defaults wait for Home Assistant to report them", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot" });
  await setting(gallery, "cleaning_mode", { state: "unknown" });
  await expect(gallery.getByRole("combobox", { name: "Default cleaning mode", exact: true })).toHaveCount(0);
  await expect(gallery.locator("#defaults-detail")).toHaveText("Waiting for the robot to report this setting.");
});
