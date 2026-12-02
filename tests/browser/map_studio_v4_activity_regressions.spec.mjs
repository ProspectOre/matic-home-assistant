import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";

test("a run detail scrubs its stored trail on the map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const robot = timeline.locator('[data-run="robot-1"]');
  const detail = robot.locator("xpath=ancestor::article");
  await robot.click();
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const entry = state.resources.entry;
    const mapSessionKey = entry?.mapSessionKey || "synthetic-session";
    const runs = state.resources.runs.value;
    element.replaceWorkspaceState({ ...state,
      trail: { id: "robot-trail", mapSessionKey, segments: [[[1, 2], [2, 3], [3, 4]]] },
      resources: { ...state.resources,
        entry: entry ? { ...entry, mapSessionKey } : entry,
        runs: { ...state.resources.runs, value: { ...runs, runs: runs.runs.map((run) => run.id === "robot-1" ? { ...run, trail: "robot-trail" } : run) } },
      },
    });
  });
  const scrubber = detail.getByRole("slider", { name: "Clean trail" });
  await expect(scrubber).toHaveAttribute("max", "2");
  await scrubber.fill("0");
  await expect(scrubber).toHaveAttribute("aria-valuetext", "1 of 3");
  const map = gallery.locator("matic-map-canvas-v4");
  await expect(map.getByRole("heading", { name: "Trail point", exact: true })).toBeVisible();
  await expect(map.locator(".inspect")).toContainText("1 of 3");
});

test("Activity groups days with Arabic digits and a non-Gregorian calendar", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("button", { name: "Cleans", exact: true }).click();
  for (const language of ["ar-EG", "th-TH"]) {
    await gallery.evaluate((element, selectedLanguage) => {
      element.dates = { language: selectedLanguage, timeZone: "UTC" };
    }, language);
    await expect(timeline.locator(".entry")).toHaveCount(3);
    await expect(timeline.locator(".day")).toHaveCount(3);
  }
  const expectedDay = await page.evaluate(() => new Intl.DateTimeFormat("th-TH", {
    timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric",
  }).format(Date.parse("2026-10-29T16:05:00Z")));
  await expect(timeline.locator(".day").filter({ hasText: expectedDay })).toHaveCount(1);
});
