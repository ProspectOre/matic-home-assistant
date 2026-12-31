// What Home offers when this page can't show a current map, and when the robot
// needs help: cleaning everything needs no map here, and a hold keeps its place.
import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_notice_gallery.mjs";
import { catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const WIRE = JSON.parse(readFileSync(new URL("./fixtures/backend_wire.json", import.meta.url), "utf8"));
const bar = (root) => root.getByRole("group", { name: "Ways to clean" });

test("@safety a docked robot waiting for a clean result explains the hold on Home and Plans", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialPlanCatalog: WIRE.plans,
    initialCatalogEntries: [{ ...catalogEntry(), native_reconciliation_pending: true }],
    initialRobotStates: {
      "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } },
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const hold = panel.getByText("Checking the last clean with the robot. New cleans are on hold.", { exact: true });
  await expect(hold.first()).toBeVisible();
  await expect(bar(panel).getByRole("button", { name: "Clean everything" })).toBeDisabled();
  await spaceTab(page, "Plans").click();
  await expect(panel.getByRole("button", { name: /^Run /u }).first()).toBeDisabled();
  await expect(hold.first()).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const narrow of [true, false]) {
  test(`a map this page can't confirm still offers Clean everything (${narrow ? "phone" : "wide"})${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "map-limited", narrow });
    await expect(gallery.locator(".now-detail")).toHaveText("You can still clean everything. Choosing rooms needs the map.");
    await expect(bar(gallery).getByRole("button")).toHaveText(["Clean everything"]);
    await gallery.evaluate((element) => {
      window.__actions = [];
      element.addEventListener("matic-workspace-action", (event) => window.__actions.push(event.detail.id));
    });
    await bar(gallery).getByRole("button", { name: "Clean everything" }).click();
    expect(await page.evaluate(() => window.__actions)).toEqual(["clean-everything"]);
  });

  test(`a full bag holds every way to clean in place and says why once (${narrow ? "phone" : "wide"})${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "problem", narrow });
    const ways = bar(gallery).getByRole("button");
    await expect(ways).toHaveText([/Clean everything/, /Choose rooms/, /Clean an area/, /Repeat last clean/]);
    for (const way of await ways.all()) {
      await expect(way).toHaveAttribute("aria-disabled", "true");
      await expect(way).toHaveAccessibleDescription(/Replace the bag and close the lid\./);
    }
    await expect(gallery.getByRole("button", { name: "Run Daily clean" })).toHaveAccessibleDescription("Replace the bag and close the lid.");
    // On screen the reason is the status bar's alone.
    await expect(gallery.getByText("Replace the bag and close the lid.").and(gallery.locator(":not(.ms-sr-only)"))).toHaveCount(1);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  });
}

test("an unconfirmed plan change holds Clean everything, with or without the map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "map-limited" });
  await expect(bar(gallery)).toHaveCount(1);
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), planWriteBlock: "refresh" });
  });
  await expect(bar(gallery)).toHaveCount(0);
});

test("a floor the robot hasn't confirmed offers no clean, as Home Assistant would refuse it", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "map-limited" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry: { ...state.resources.entry, mapFloorCoherent: false } } });
  });
  await expect(gallery.locator(".now-detail")).toHaveText("Wait for the robot to confirm the map before cleaning.");
  await expect(bar(gallery)).toHaveCount(0);
});

const truncatedPanel = async (page) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialPlanCatalog: WIRE.plans,
    initialCatalogEntries: [{ ...catalogEntry(), map_truncated: true, map_complete: false }],
    initialRobotStates: {
      "vacuum.synthetic": { state: "docked", last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect(panel.locator(".now-title")).toHaveText("Map is read-only");
  return panel;
};

// A direct whole-floor start is refused once any room has a daily limit, and skips due routines.
test("Clean everything without a complete map previews and runs the managed clean, once", async ({ page }) => {
  const panel = await truncatedPanel(page);
  await bar(panel).getByRole("button", { name: "Clean everything" }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service }) => `${domain}.${service}`)))
    .toEqual(["matic_robot.clean_room_sequence"]);
  const { data, previews } = await page.evaluate(() => ({
    data: window.__panelFixture.serviceCalls[0].data, previews: window.__panelFixture.roomPreviews,
  }));
  const rooms = WIRE.plans.rooms.map(({ room_id }) => ({ room: room_id, ...WIRE.plans.cleaning_defaults }));
  expect(previews).toHaveLength(1);
  expect(previews[0]).toMatchObject({ entries: rooms, use_room_schedule: true, override_room_schedule: false });
  expect(data).toMatchObject({ rooms, use_room_schedule: true, return_to_base: true, preview_token: "b".repeat(64) });
  await expect(panel.locator(".now-title")).toHaveText("Starting");
  await expect(bar(panel)).toHaveCount(0);
});

for (const [blocker, reason] of [
  ["daily_limit_reached", "Daily limit reached · Resets at midnight"],
  ["plan_rooms_held", "A room can't be cleaned right now. When the map is back, open Choose rooms to see why."],
]) {
  test(`Clean everything without a complete map starts nothing and says why when ${blocker}`, async ({ page }) => {
    const panel = await truncatedPanel(page);
    await page.evaluate((value) => { window.__roomPreview = { rooms: [], entries: [], blocker: value }; }, blocker);
    await bar(panel).getByRole("button", { name: "Clean everything" }).click();
    await expect(panel.locator(".notice").filter({ hasText: reason })).toBeVisible();
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}
