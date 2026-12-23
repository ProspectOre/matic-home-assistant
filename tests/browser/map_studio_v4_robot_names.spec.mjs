// Robot settings > Names: the robot, its floors and rooms (names_view.py).
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const openNames = async (page, names) => {
  const { panelTag } = await installPanelFixture(page, {});
  await page.evaluate(async ({ tag, names }) => {
    if (names) window.__names = names;
    const panel = window.__panelFixture.createPanel();
    document.body.append(panel);
    await customElements.whenDefined(tag);
  }, { tag: panelTag, names });
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await panel.getByRole("banner").getByRole("button", { name: /^Settings / }).click();
  const row = panel.getByRole("button", { name: /^Names/ });
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  return panel.locator("matic-robot-names-v4");
};
const writes = (page) => page.evaluate(() => window.__nameWrites ?? []);

test("the robot, a floor and a room are renamed on the robot @mobile", async ({ page }) => {
  const names = await openNames(page);
  await expect(names.getByRole("listitem")).toHaveText([/Dusty\s*Robot/, /Ground\s*Floor/, /Kitchen\s*Room/, /Hall\s*Room/]);
  for (const [from, field, to] of [["Dusty", "Robot", "Robbie"], ["Ground", "Floor", "Downstairs"], ["Kitchen", "Room", "Galley"]]) {
    await names.getByRole("button", { name: `Rename ${from}` }).click();
    const input = names.getByRole("textbox", { name: field });
    await expect(input).toBeFocused();
    await input.fill(` ${to} `);
    if (field === "Room") await expect(input).toHaveAccessibleDescription(/Saved plans and cleaning history follow the new name\./);
    await names.getByRole("button", { name: "Save", exact: true }).click();
    await expect(names.getByRole("status")).toHaveText("Name saved");
    await expect(names.getByRole("button", { name: `Rename ${to}` })).toBeFocused();
  }
  expect(await writes(page)).toEqual([{ name: "Robbie" }, { name: "Downstairs", floor: 7 }, { name: "Galley", room: "r1" }]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Cancel, Escape, no change and an empty name send nothing", async ({ page }) => {
  const names = await openNames(page);
  const rename = names.getByRole("button", { name: "Rename Hall" });
  const input = names.getByRole("textbox", { name: "Room" });
  await rename.click();
  await input.fill("Den");
  await names.getByRole("button", { name: "Cancel" }).click();
  await expect(rename).toBeFocused();
  await rename.click();
  await expect(input).toHaveValue("Hall");
  await input.press("Escape");
  await expect(rename).toBeFocused();
  await rename.click();
  await input.press("Enter");
  await expect(rename).toBeFocused();
  await rename.click();
  await input.fill("  ");
  await input.press("Enter");
  await expect(names.getByRole("alert")).toHaveText("Use 1 to 64 letters, numbers or symbols.");
  expect(await writes(page)).toEqual([]);
});

test("a refused name says why and keeps what was typed", async ({ page }) => {
  const names = await openNames(page);
  await names.getByRole("button", { name: "Rename Hall" }).click();
  const input = names.getByRole("textbox", { name: "Room" });
  await input.fill("Den");
  for (const [status, error, text] of [
    [409, "name_taken", "This name is already in use. Choose another."],
    [409, "robot_busy", "Can't rename a room until the robot is done and Home Assistant has recorded its clean."],
    [409, "unknown", "This is no longer on the robot's map. Close Names, then open it again."],
    [409, "unconfirmed", "Home Assistant can't confirm the new name. Check that the robot is online, then try again."],
    [503, "offline", "Home Assistant can't confirm the new name. Check that the robot is online, then try again."],
  ]) {
    await page.evaluate((reply) => { window.__namesReply = reply; }, { status, body: { error } });
    await names.getByRole("button", { name: "Save", exact: true }).click();
    await expect(names.getByRole("alert")).toHaveText(text);
    await expect(input).toHaveValue("Den");
  }
  await page.evaluate(() => { window.__namesReply = null; });
  await names.getByRole("button", { name: "Save", exact: true }).click();
  await expect(names.getByRole("button", { name: "Rename Den" })).toBeVisible();
});

test("names that can't be read offer Try again, and Home Assistant's own name is explained", async ({ page }) => {
  const names = await openNames(page, { robot: "Dusty", home_assistant: "My robot", floors: [], rooms: [] });
  await names.getByRole("button", { name: "Rename Dusty" }).click();
  await expect(names.getByRole("textbox", { name: "Robot" })).toHaveAccessibleDescription("Home Assistant keeps showing the name set there: My robot.");
  const row = names.getByRole("button", { name: /^Names/ });
  await row.click();
  await page.evaluate(() => { window.__namesReply = { status: 200, body: { robot: 1 } }; });
  await row.click();
  await expect(names.getByRole("alert")).toContainText("Couldn't load the names.");
  await page.evaluate(() => { window.__namesReply = null; });
  await names.getByRole("button", { name: "Try again" }).click();
  await expect(names.getByRole("listitem")).toHaveCount(1);
});
