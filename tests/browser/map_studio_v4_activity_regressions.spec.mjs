import { expect, test } from "@playwright/test";

import { spaceTab } from "./map_studio_v4_space_nav.mjs";
import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";

test("an Activity link reveals and focuses a filtered run beyond the first page", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("photos");
  await expect(timeline.locator("[data-run]")).toHaveCount(0);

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
      startedAt: "2025-01-01T00:00:00Z",
      endedAt: "2025-01-01T00:05:00Z",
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

  const row = timeline.locator('[data-run="linked-old-run"]');
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(row).toBeFocused();
  await expect(timeline.getByRole("combobox", { name: "Filter by type" })).toHaveValue("all");
});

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
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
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

test("Activity keeps both filters within thumb reach and previews inside their row @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const room = timeline.getByRole("combobox", { name: "Room", exact: true });
  const day = timeline.getByRole("combobox", { name: "Day", exact: true });
  await expect(room).toBeVisible();
  await expect(day).toBeVisible();
  for (const fontSize of [14, 16, 20]) {
    await page.evaluate((size) => { document.documentElement.style.fontSize = size + "px"; }, fontSize);
    const [roomBox, dayBox] = await timeline.getByRole("combobox").evaluateAll(
      (controls) => controls.map((control) => control.getBoundingClientRect().toJSON()),
    );
    const minimum = Math.max(44, fontSize * 2.75);
    expect(roomBox.height).toBeGreaterThanOrEqual(minimum);
    expect(dayBox.height).toBeGreaterThanOrEqual(minimum);
    expect(roomBox.y).toBe(dayBox.y);
    expect(roomBox.x + roomBox.width).toBeLessThanOrEqual(dayBox.x);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  const tour = timeline.getByRole("button", { name: /^Photo check/ }).first();
  // The check's row says what its number counts.
  await expect(tour.locator("small")).toHaveText(/^\d+ photos? · /);
  const row = tour.locator("xpath=ancestor::article");
  await row.getByRole("button", { name: /^Office · / }).click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
});

test("Clear filters restores every activity type, room and day and returns keyboard focus", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const room = timeline.getByRole("combobox", { name: "Room", exact: true });
  const day = timeline.getByRole("combobox", { name: "Day", exact: true });
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  await room.selectOption("Kitchen");
  await day.selectOption("2026-10-27");
  await expect(timeline.getByText("No activity matches these filters.")).toBeVisible();
  const clear = timeline.getByRole("button", { name: "Clear filters" });
  await clear.press("Enter");
  await expect(clear).toHaveCount(0);
  const all = timeline.getByRole("combobox", { name: "Filter by type" });
  await expect(all).toBeFocused();
  await expect(all).toHaveValue("all");
  await expect(room).toHaveValue("");
  await expect(day).toHaveValue("");
  await expect(timeline.locator("[data-run]")).toHaveCount(3);
});

test("Activity keeps the selected room and day in sync while history refreshes @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const room = timeline.getByRole("combobox", { name: "Room", exact: true });
  const day = timeline.getByRole("combobox", { name: "Day", exact: true });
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
  await day.selectOption("2026-03-12");
  await expect(timeline.locator("[data-run]")).toHaveCount(1);
  await refresh(null);
  await expect(timeline.locator("[data-run]")).toHaveCount(0);
  await refresh("LIBRARY");
  await expect(timeline.locator('[data-run="filtered-clean"]')).toBeVisible();
  await expect(room).toHaveValue("LIBRARY");
  await expect(day).toHaveValue("2026-03-12");
  await refresh("");
  await expect(timeline.getByText("No activity matches these filters.")).toBeVisible();
  await expect(room.locator("option:checked")).toHaveText(/^library$/i);
  await expect(day).toHaveValue("2026-03-12");
  await timeline.getByRole("button", { name: "Clear filters" }).click();
  await expect(room).toHaveValue("");
  await expect(day).toHaveValue("");
  await expect(timeline.locator("[data-run]")).toHaveCount(3);
});

for (const change of ["switching robots", "losing administrator access"]) {
  test(`Activity clears room and day filters when ${change}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    await timeline.getByRole("combobox", { name: "Room", exact: true }).selectOption({ index: 1 });
    await timeline.getByRole("combobox", { name: "Day", exact: true }).selectOption({ index: 1 });
    const clear = timeline.getByRole("button", { name: "Clear filters" });
    await expect(clear).toBeVisible();
    await gallery.evaluate((element, switchRobot) => {
      const state = element.getWorkspaceSnapshot();
      const entry = { ...state.resources.entry, entryId: "another-robot" };
      element.replaceWorkspaceState(switchRobot
        ? { ...state, resources: { ...state.resources, entry } }
        : { ...state, host: { ...state.host, administrator: false } });
    }, change === "switching robots");
    await expect(clear).toHaveCount(0);
    await expect(timeline.getByRole("combobox", { name: "Filter by type" })).toHaveValue("all");
    await expect(timeline.locator("label option:checked:not([value=''])")).toHaveCount(0);
  });
}

test("Activity keeps the map on screen and scopes filters to the selected type @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs", narrow:true});
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  // The runs fixture starts with a trail selected. Closing it restores the feed.
  await expect(gallery.locator("matic-map-canvas-v4")).toBeVisible();
  await gallery.evaluate(el => el.replaceWorkspaceState({...el.getWorkspaceSnapshot(), trail:null}));
  await expect(gallery.locator("matic-map-canvas-v4")).toBeVisible();
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  const room = timeline.getByRole("combobox", {name:"Room", exact:true});
  await room.selectOption("Kitchen");
  await expect(timeline.locator("[data-run]")).toHaveCount(2);
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("maps");
  await expect(room).toHaveCount(0);
  await expect(timeline.locator(".entry").first()).toBeVisible();
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("all");
  await expect(room).toHaveValue("");
});

test("Activity separates manual photos across local dates and opens the filtered room", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("photos");
  await expect(timeline.locator(".photo-entry")).toHaveCount(2);
  await gallery.evaluate(el => { el.dates = {language:"en-US", timeZone:"Asia/Tokyo"}; });
  await expect(timeline.locator(".photo-entry")).toHaveCount(3);
  const singles = timeline.locator(".photo-entry").filter({ has: page.getByText("Photo", { exact: true }) });
  await expect(singles).toHaveCount(2);
  await expect(singles.first().locator("small")).not.toContainText("1 photo");
  await timeline.getByRole("combobox", {name:"Room", exact:true}).selectOption("Office");
  const tour = timeline.getByRole("button", {name:/^Photo check/});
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
  const cleans = gallery.getByRole("combobox", { name: "Filter by type" });
  await cleans.selectOption("cleans");
  const row = gallery.locator('[data-run="run-3"]');
  await row.click();
  const detail = row.locator("xpath=ancestor::article");
  await expect(detail.getByRole("button", {name:"Show trail on map"})).toBeVisible();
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
  await expect(row).toHaveAttribute("aria-expanded","true");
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
  const filter = timeline.getByRole("combobox", { name: "Filter by type" });
  await filter.selectOption("photos");
  await expect(filter).toHaveValue("photos");
  await expect(timeline.getByRole("button", {name:"Open Photos"})).toHaveCount(0);
  await expect(row).toHaveCount(0);
  const tour = timeline.getByRole("button", {name:/^Photo check/});
  await expect(tour).toBeVisible();
  await expect(timeline.locator(".photo-entry img")).toHaveCount(4);
  await page.screenshot({path:test.info().outputPath("activity-photos.png"),scale:"css",animations:"disabled"});
  await timeline.getByRole("button",{name:/^Office · /}).tap();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
});

test("Frequent map saves never push cleans or photos out of the Activity feed", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const history = state.resources.history;
    const floors = history.value.floors.map((floor, index) => index ? floor : {...floor,
      snapshots:[...Array.from({length:60}, (_, version) => ({
        ...floor.snapshots[0],
        id:`regular-save-${version}`,
        name:null,
        createdAt:new Date(Date.UTC(2026, 11, 20, 0, version)).toISOString(),
      })), ...floor.snapshots],
    });
    el.replaceWorkspaceState({...state, trail:null, resources:{...state.resources,
      history:{...history, value:{...history.value, floors}}}});
  });
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  const filter = timeline.getByRole("combobox", {name:"Filter by type"});
  await expect(filter).toHaveValue("all");
  await expect(timeline.locator("[data-map-id]")).toHaveCount(0);
  await expect(timeline.locator("[data-run]").first()).toBeVisible();
  await expect(timeline.locator("[data-photo-row]").first()).toBeVisible();
  await filter.selectOption("maps");
  await expect(timeline.locator('[data-map-id="regular-save-59"]')).toBeVisible();
  await expect(timeline.locator("[data-run]")).toHaveCount(0);
  await expect(timeline.getByRole("button", {name:"Map history", exact:true})).toBeVisible();
  await filter.selectOption("all");
  await expect(timeline.locator("[data-map-id]")).toHaveCount(0);
  await expect(timeline.locator("[data-run]").first()).toBeVisible();
});

test("Maps shows the saved name, floor and time and opens the selected version @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs", narrow:true});
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const history = state.resources.history;
    const floors = history.value.floors.map(floor => ({...floor, snapshots:floor.snapshots.map(snapshot =>
      snapshot.id === "current-new" ? {...snapshot, name:"Kitchen update"} : snapshot)}));
    el.replaceWorkspaceState({...state, trail:null, resources:{...state.resources,
      history:{...history, value:{...history.value, floors}}}});
    el.addEventListener("matic-workspace-intent", event => {
      if (event.detail.type === "set-history") window.selectedMap = event.detail.historyId;
    },true);
  });
  const timeline = gallery.getByRole("region", {name:"Activity timeline"});
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("maps");
  const latest = timeline.getByRole("button",{name:/Kitchen update/});
  await expect(latest).toContainText("House");
  await expect(latest.locator("time")).toHaveAttribute("datetime","2026-08-29T16:12:00Z");
  await expect(timeline.getByText("Map updated")).toHaveCount(0);
  await expect(timeline.getByRole("button",{name:"Map history"})).toBeInViewport();
  await page.screenshot({path:test.info().outputPath("activity-maps.png"),scale:"css",animations:"disabled"});
  await gallery.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    const history = s.resources.history;
    const floors = history.value.floors.map(floor => ({...floor, label:null}));
    el.replaceWorkspaceState({...s,resources:{...s.resources,history:{...history,value:{...history.value,floors}}}});
  });
  await expect(latest).toContainText("Current floor");
  await expect(timeline.getByText("Saved floor 2")).toBeVisible();
  await timeline.getByRole("combobox",{name:"Day",exact:true}).selectOption("2026-08-29");
  await expect(timeline.locator(".map-entry")).toHaveCount(2);
  await latest.tap();
  expect(await page.evaluate(() => window.selectedMap)).toBe("current-new");
  // The live floor can replace the selected version before Back.
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, selection: {...state.selection, historyId: null}});
  });
  await gallery.getByRole("button", { name: "Back to Activity" }).tap();
  await expect(timeline.getByRole("combobox", { name: "Filter by type" })).toHaveValue("maps");
  await expect(timeline.getByRole("combobox", { name: "Day", exact: true })).toHaveValue("2026-08-29");
  await expect(latest).toBeFocused();
});

for (const move of [false, true]) {
  test(`late Activity data respects ${move ? "new focus" : "the saved map opener"} @mobile`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
    await gallery.evaluate(el => {
      const state = el.getWorkspaceSnapshot();
      window.originalResources = state.resources;
      el.replaceWorkspaceState({ ...state, trail: null });
    });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    const filter = timeline.getByRole("combobox", { name: "Filter by type" });
    await filter.selectOption("maps");
    const map = timeline.locator('[data-map-id="current-new"]');
    await map.tap();
    await gallery.evaluate(el => {
      const state = el.getWorkspaceSnapshot();
      const pending = { status: "loading", value: null, problem: null };
      el.replaceWorkspaceState({ ...state, resources: { ...state.resources, history: pending, runs: pending } });
    });
    await gallery.getByRole("button", { name: "Back to Activity" }).tap();
    await expect(filter).toBeFocused();
    const history = timeline.getByRole("button", { name: "Map history" });
    if (move) await history.focus();
    for (const key of ["history", "runs"]) {
      await gallery.evaluate((el, key) => {
        const state = el.getWorkspaceSnapshot();
        el.replaceWorkspaceState({ ...state, resources: { ...state.resources, [key]: window.originalResources[key] } });
      }, key);
      await expect(map).toBeVisible();
      await expect(move ? history : map).toBeFocused();
    }
    // Revalidation may also begin after focus is already back on the row.
    for (const pending of [true, false]) {
      await gallery.evaluate((el, pending) => {
        const state = el.getWorkspaceSnapshot();
        const history = pending ? { status: "loading", value: null, problem: null } : window.originalResources.history;
        el.replaceWorkspaceState({ ...state, resources: { ...state.resources, history } });
      }, pending);
      await expect(move ? history : pending ? filter : map).toBeFocused();
    }
  });
}

for (const narrow of [false, true]) {
  test(`Office photo return preserves Activity filters and focus${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs", narrow });
    await gallery.evaluate(el => {
      el.replaceWorkspaceState({ ...el.getWorkspaceSnapshot(), trail: null });
    });
    const feed = gallery.getByRole("region", { name: "Activity timeline" });
    const type = feed.getByRole("combobox", { name: "Filter by type" });
    const room = feed.getByRole("combobox", { name: "Room", exact: true });
    await type.selectOption("photos");
    await room.selectOption("Office");
    const latest = feed.locator(".photo-entry .ms-row").first();
    const title = await latest.innerText();
    await latest.click();
    await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Office · /);
    await page.keyboard.press("Escape");
    await expect(gallery.getByRole("dialog")).toHaveCount(0);
    await gallery.getByRole("button", { name: "Back to Activity" }).click();
    await expect(type).toHaveValue("photos");
    await expect(room).toHaveValue("Office");
    await expect(latest).toHaveText(title, { useInnerText: true });
    await expect(latest).toBeFocused();
    await spaceTab(gallery, "Plans").click();
    await spaceTab(gallery, "Activity").click();
    await expect(type).toHaveValue("photos");
    await expect(room).toHaveValue("Office");
    await feed.getByRole("button", { name: "Clear filters" }).click();
    await expect(type).toHaveValue("all");
  });
}
