// What Home offers when this page can't show a current map, and when the robot
// needs help: cleaning everything needs no map here, and a hold keeps its place.
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_notice_gallery.mjs";
import { catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const bar = (root) => root.getByRole("group", { name: "Ways to clean" });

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

test("a floor the robot hasn't confirmed offers no clean, as Home Assistant would refuse it", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "map-limited" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry: { ...state.resources.entry, mapFloorCoherent: false } } });
  });
  await expect(gallery.locator(".now-detail")).toHaveText("Wait for the robot to confirm the map before cleaning.");
  await expect(bar(gallery)).toHaveCount(0);
});

test("Clean everything without a complete map sends the robot's own whole-floor start, once", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialCatalogEntries: [{ ...catalogEntry(), map_truncated: true, map_complete: false }],
    initialRobotStates: {
      "vacuum.synthetic": { state: "docked", last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect(panel.locator(".now-title")).toHaveText("Map is read-only");
  await bar(panel).getByRole("button", { name: "Clean everything" }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service }) => `${domain}.${service}`)))
    .toEqual(["vacuum.start"]);
  await expect(panel.locator(".now-title")).toHaveText("Starting");
  await expect(bar(panel)).toHaveCount(0);
});
