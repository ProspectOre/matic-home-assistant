// Zones and stains placed on the map, through Home Assistant to the robot.
import { expect } from "@playwright/test";
import { fitMap, selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { cleaningPanel, openMaticMap, received, statusBar, tapMap, test, workspaceState } from "./live_robot.mjs";

const SPOT = [3.4, 1.1];
const card = (page, name) => page.getByRole("region", { name, exact: true });
const toast = (page) => page.locator("[data-notice-toast]");

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await openMaticMap(page);
  await selectMapView(page, "2D photo");
  await fitMap(page);
});

async function addZone(page, kind) {
  await tapMap(page, ...SPOT);
  await page.getByRole("button", { name: "Add a zone", exact: true }).click();
  const form = card(page, "Add a zone");
  await form.getByRole("radio", { name: kind }).check();
  await expect(form.getByRole("button", { name: "Add zone", exact: true })).toBeEnabled();
  await form.getByRole("button", { name: "Add zone", exact: true }).click();
}

for (const [kind, added, count] of [
  ["No-go zone", "No-go zone added.", "zones"],
  ["Pass-through zone", "Pass-through zone added.", "zones"],
  ["Carpet zone", "Carpet zone added.", "floor_zones"],
  ["Hard-floor zone", "Hard-floor zone added.", "floor_zones"],
]) {
  test(`a ${kind.toLowerCase()} is added on the robot's map and removed again`, async ({ page, robot }) => {
    await addZone(page, kind);
    await expect(toast(page)).toContainText(added, { timeout: 30_000 });
    expect((await robot.state())[count]).toBe(1);

    await tapMap(page, ...SPOT);
    // A carpet zone keeps the room's card; its button opens the zone.
    if (count === "floor_zones") await page.getByRole("button", { name: kind, exact: true }).click();
    await page.getByRole("button", { name: /^Remove/u }).click();
    await page.getByRole("button", { name: "Remove zone", exact: true }).last().click();
    await expect(toast(page)).toContainText("Zone removed.", { timeout: 30_000 });
    expect((await robot.state())[count]).toBe(0);
  });
}

test("a zone the robot's map never shows is not called added", async ({ page, robot }) => {
  await robot.step("refuse_edits");
  try {
    await addZone(page, "No-go zone");
    await expect(cleaningPanel(page)).toContainText(/hasn.t confirmed this change/u, { timeout: 60_000 });
    expect((await robot.state()).zones).toBe(0);
  } finally {
    await robot.step("take_edits");
  }
});

for (const [kind, end] of [["Dry stain", "finish"], ["Wet spill", "stop"]]) {
  test(`a ${kind.toLowerCase()} is cleaned where the map was tapped, then ${end === "stop" ? "stopped" : "finished"}`, async ({ page, robot }) => {
    const sent = await received(robot);
    await tapMap(page, ...SPOT);
    await page.getByRole("button", { name: "Clean a stain", exact: true }).click();
    const form = card(page, "Clean a stain");
    await form.getByRole("radio", { name: kind }).check();
    await form.getByRole("button", { name: "Clean this spot", exact: true }).click();
    await expect.poll(async () => (await robot.state()).phase, { timeout: 30_000 }).toBe("cleaning");
    expect((await robot.state()).plan).toEqual(["Custom area"]);
    expect(await received(robot)).toBe(sent + 1);
    const stop = statusBar(page).getByRole("button", { name: /^Stop/u });
    await expect(stop).toBeEnabled({ timeout: 20_000 });

    if (end === "stop") {
      await stop.click();
      await expect.poll(async () => (await robot.state()).phase, { timeout: 30_000 }).toBe("returning");
    } else {
      await robot.step("finish_room");
      await robot.step("finish_session");
      expect((await robot.state()).last_finished_session.custom_area_circles[0][0]).toBeCloseTo(SPOT[0], 1);
    }
    await robot.step("arrive_at_dock");
    await expect.poll(async () => (await workspaceState(page)).activity, { timeout: 30_000 }).toBe("docked");
    await expect(cleaningPanel(page).getByRole("button", { name: "Choose rooms", exact: true })).toBeEnabled({ timeout: 30_000 });
  });
}
