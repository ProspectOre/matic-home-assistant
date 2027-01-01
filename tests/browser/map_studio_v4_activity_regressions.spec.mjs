import { expect, test } from "@playwright/test";

import { spaceTab } from "./map_studio_v4_space_nav.mjs";
import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";

test("an Activity link opens the page of a filtered run beyond the first fifty", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const room = timeline.getByRole("combobox", { name: "Room", exact: true });
  await room.selectOption({ index: 1 });

  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const resource = state.resources.runs;
    const history = resource.value;
    const base = history.runs[0];
    const recent = Array.from({ length: 70 }, (_, index) => ({
      ...base,
      id: `linked-recent-${index}`,
      startedAt: new Date(Date.UTC(2026, 10, 30, 0, index)).toISOString(),
      endedAt: new Date(Date.UTC(2026, 10, 30, 0, index + 5)).toISOString(),
    }));
    const older = {
      ...base,
      id: "linked-old-run",
      // The gallery displays the browser's local calendar date.
      startedAt: new Date(2025, 0, 1, 12).toISOString(),
      endedAt: new Date(2025, 0, 1, 12, 5).toISOString(),
    };
    element.replaceWorkspaceState({
      ...state,
      selection: { ...state.selection, runId: older.id },
      resources: {
        ...state.resources,
        runs: { ...resource, value: { ...history, runs: [...recent, older] } },
      },
    });
  });

  const clean = gallery.locator("matic-run-page-v4");
  await expect(clean.locator("header")).toContainText("Jan 1");
  await expect(clean.getByRole("heading").first()).toBeFocused();
  await clean.getByRole("button", { name: "Back to Activity" }).click();
  // Its row is below the first fifty, so the list's first control takes focus.
  await expect(timeline.getByRole("combobox", { name: "Room" })).toBeFocused();
});

for (const leave of ["arrow", "Escape", "Escape with nothing focused", "browser Back", "Activity tab"]) {
  test(`a clean's page goes back to its row in the list: ${leave}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const row = gallery.locator('[data-run="run-3"]');
    const clean = gallery.locator("matic-run-page-v4");
    await row.click();
    await expect(clean.getByRole("heading").first()).toBeFocused();
    await expect(gallery.getByRole("region", { name: "Activity timeline" })).toHaveCount(0);
    if (leave === "arrow") await clean.getByRole("button", { name: "Back to Activity" }).click();
    else if (leave === "Activity tab") await spaceTab(gallery, "Activity").click();
    else if (leave === "browser Back") await page.goBack();
    else {
      if (leave !== "Escape") await page.evaluate(() => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        active?.blur();
      });
      await page.keyboard.press("Escape");
    }
    await expect(clean).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(spaceTab(gallery, "Activity")).toHaveAttribute("aria-selected", "true");
    if (leave !== "Activity tab") await expect(row).toBeFocused();
  });
}

test("the week's cleans and time head the list, and one room's cleans without a time", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-30T12:00:00Z"));
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  await expect(timeline.locator(".week")).toHaveText(/^3 cleans in the last 7 days · .*\d+ min$/u);
  await timeline.getByRole("combobox", { name: "Room", exact: true }).selectOption("Kitchen");
  await expect(timeline.locator(".week")).toHaveText("2 cleans in the last 7 days");
});

test("Activity groups days with Arabic digits and a non-Gregorian calendar", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  for (const language of ["ar-EG", "th-TH"]) {
    await gallery.evaluate((element, selectedLanguage) => {
      element.dates = { language: selectedLanguage, timeZone: "UTC" };
    }, language);
    await expect(timeline.locator("[data-run]")).toHaveCount(3);
    await expect(timeline.locator(".day:has([data-run])")).toHaveCount(3);
  }
  const expectedDay = await page.evaluate(() => new Intl.DateTimeFormat("th-TH", {
    timeZone: "UTC", weekday: "long", month: "long", day: "numeric",
  }).format(Date.parse("2026-10-29T16:05:00Z")));
  await expect(timeline.locator(".day").filter({ hasText: expectedDay })).toHaveCount(1);
});

test("Activity keeps its controls within thumb reach and previews inside their row @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const tools = timeline.locator(".tools > *");
  await expect(tools).toHaveCount(2);
  for (const fontSize of [14, 16, 20]) {
    await page.evaluate((size) => { document.documentElement.style.fontSize = size + "px"; }, fontSize);
    const [room, history] = await tools.evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().toJSON()));
    const minimum = Math.max(44, fontSize * 2.75);
    expect(room.height).toBeGreaterThanOrEqual(minimum);
    expect(history.height).toBeGreaterThanOrEqual(minimum);
    expect(room.y).toBe(history.y);
    expect(room.x + room.width).toBeLessThanOrEqual(history.x);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  const tour = timeline.getByRole("button", { name: /^Photo trip/ }).first();
  // The check's row says what its number counts.
  await expect(tour.locator("small")).toHaveText(/^\d+ photos? · /);
  const row = tour.locator("xpath=ancestor::article");
  await row.getByRole("button", { name: /^Office · / }).click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
});

test("Activity keeps the selected room in sync while history refreshes @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const room = timeline.getByRole("combobox", { name: "Room", exact: true });
  const refresh = (name) => gallery.evaluate((element, roomName) => {
    const state = element.getWorkspaceSnapshot();
    const resource = state.resources.runs;
    const history = element.originalHistory ??= resource.value;
    const run = {
      ...history.runs[0], id: "filtered-clean", startedAt: "2026-03-12T12:00:00Z",
      rooms: [{ ...history.runs[0].rooms[0], name: roomName }],
    };
    const runs = roomName ? [run, ...history.runs] : history.runs;
    const next = roomName === null ? { ...resource, status: "loading", value: null }
      : { ...resource, status: "ready", value: { ...history, runs } };
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: next } });
  }, name);

  await refresh("Library");
  await room.selectOption("Library");
  await expect(timeline.locator("[data-run]")).toHaveCount(1);
  await refresh(null);
  await expect(timeline.locator("[data-run]")).toHaveCount(0);
  await refresh("LIBRARY");
  await expect(timeline.locator('[data-run="filtered-clean"]')).toBeVisible();
  await expect(room).toHaveValue("LIBRARY");
  await refresh("");
  await expect(timeline.getByText("No activity in this room.")).toBeVisible();
  await expect(room.locator("option:checked")).toHaveText(/^library$/i);
  await room.selectOption("");
  await expect(timeline.locator("[data-run]")).toHaveCount(3);
});

for (const change of ["switching robots", "losing administrator access"]) {
  test(`Activity shows every room again when ${change}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const chosen = gallery.getByRole("region", { name: "Activity timeline" }).locator("option:checked:not([value=''])");
    await gallery.getByRole("combobox", { name: "Room", exact: true }).selectOption({ index: 1 });
    await expect(chosen).toHaveCount(1);
    await gallery.evaluate((element, switchRobot) => {
      const state = element.getWorkspaceSnapshot();
      const entry = { ...state.resources.entry, entryId: "another-robot" };
      element.replaceWorkspaceState(switchRobot
        ? { ...state, resources: { ...state.resources, entry } }
        : { ...state, host: { ...state.host, administrator: false } });
    }, change === "switching robots");
    await expect(chosen).toHaveCount(0);
  });
}

test("Activity separates manual photos across local dates and opens the filtered room", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  await expect(timeline.locator(".photo-entry")).toHaveCount(2);
  await gallery.evaluate(el => { el.dates = {language:"en-US", timeZone:"Asia/Tokyo"}; });
  await expect(timeline.locator(".photo-entry")).toHaveCount(3);
  const singles = timeline.locator(".photo-entry").filter({ has: page.getByText("Photo", { exact: true }) });
  await expect(singles).toHaveCount(2);
  await expect(singles.first().locator("small")).not.toContainText("1 photo");
  await timeline.getByRole("combobox", {name:"Room", exact:true}).selectOption("Office");
  const tour = timeline.getByRole("button", {name:/^Photo trip/});
  await expect(tour.locator("small")).toHaveText(/^1 photo · /);
  await tour.click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
});

test("only timestamp matches appear in clean details @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs", narrow:true});
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    const run = {...runs.value.runs[0], startedAt:"2026-12-01T09:05:00Z", endedAt:"2026-12-01T09:25:00Z"};
    el.replaceWorkspaceState({...state, trail:null, resources:{...state.resources, runs:{...runs, value:{...runs.value, runs:[run]}}}});
  });
  const row = gallery.locator('[data-run="run-3"]');
  await row.click();
  const detail = gallery.locator("matic-run-page-v4");
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  const photos = detail.getByRole("region", {name:"Photos from the same time"});
  await expect(photos.locator("img")).toHaveCount(2);
  const kitchen = photos.getByRole("button", {name:/^Kitchen/});
  await kitchen.tap();
  const dialog = gallery.getByRole("dialog");
  await expect(dialog.getByText("1 of 2")).toBeVisible();
  await dialog.getByRole("button", {name:"Older"}).tap();
  await expect(dialog).toHaveAccessibleName(/^Office/);
  await dialog.getByRole("button", {name:"Close",exact:true}).tap();
  await expect(kitchen).toBeFocused();
  await expect(detail).toBeVisible();
  const changeEnd = endedAt => gallery.evaluate((el, end) => {
    const s = el.getWorkspaceSnapshot();
    const runs = s.resources.runs;
    const run = {...runs.value.runs[0], endedAt:end};
    el.replaceWorkspaceState({...s, resources:{...s.resources, runs:{...runs,value:{...runs.value,runs:[run]}}}});
  }, endedAt);
  await changeEnd("2026-12-01T09:12:00Z");
  await expect(photos.locator("img")).toHaveCount(1);
  await expect(kitchen).toHaveCount(0);
  await changeEnd("2026-12-01T09:08:00Z");
  await expect(photos).toHaveCount(0);
  await changeEnd(null);
  await expect(photos).toHaveCount(0);
  await detail.getByRole("button", {name:"Back to Activity"}).tap();
  const tour = timeline.getByRole("button", {name:/^Photo trip/});
  await expect(tour).toBeVisible();
  await expect(timeline.locator(".photo-entry img")).toHaveCount(4);
  await timeline.getByRole("button",{name:/^Office · /}).tap();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
});

test("Map history opens from the list and hands focus back to its button @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  const history = gallery.getByRole("button", { name: "Map history", exact: true });
  await gallery.getByRole("combobox", { name: "Room", exact: true }).selectOption("Kitchen");
  await history.tap();
  await expect(gallery.getByRole("region", { name: "Activity timeline" })).toHaveCount(0);
  await gallery.getByRole("button", { name: "Back to Activity" }).tap();
  await expect(history).toBeFocused();
  await expect(gallery.getByRole("combobox", { name: "Room", exact: true })).toHaveValue("Kitchen");
});

for (const narrow of [false, true]) {
  test(`Office photo return preserves the room filter and focus${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs", narrow });
    await gallery.evaluate(el => {
      el.replaceWorkspaceState({ ...el.getWorkspaceSnapshot(), trail: null });
    });
    const feed = gallery.getByRole("region", { name: "Activity timeline" });
    const room = feed.getByRole("combobox", { name: "Room", exact: true });
    await room.selectOption("Office");
    const latest = feed.locator(".photo-entry .ms-row").first();
    const title = await latest.innerText();
    await latest.click();
    await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
    await page.keyboard.press("Escape");
    await expect(gallery.getByRole("dialog")).toHaveCount(0);
    await gallery.getByRole("button", { name: "Back to Activity" }).click();
    await expect(room).toHaveValue("Office");
    await expect(latest).toHaveText(title, { useInnerText: true });
    await expect(latest).toBeFocused();
    await spaceTab(gallery, "Plans").click();
    await spaceTab(gallery, "Activity").click();
    await expect(room).toHaveValue("Office");
  });
}
