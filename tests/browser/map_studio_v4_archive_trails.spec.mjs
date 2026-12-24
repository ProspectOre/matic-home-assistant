import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";

test("Activity previews archived trails by frame and shows a verified matching saved map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  const timeline = gallery.getByRole("region", { name: "Activity timeline" });
  const row = timeline.locator('[data-run="run-3"]');
  await row.click();
  await gallery.evaluate((element) => {
    window.__trailIntents = [];
    element.addEventListener("matic-workspace-intent", (event) => {
      window.__trailIntents.push(event.detail);
    }, true);
    const state = element.getWorkspaceSnapshot();
    const entry = state.resources.entry;
    const liveFrame = entry.mapSessionKey;
    const savedFrame = "b".repeat(64);
    const otherFrame = "c".repeat(64);
    const history = state.resources.history.value;
    const existing = history.floors[0].snapshots[0];
    const snapshot = { ...existing, id: "archived-trail-map", mapSessionKey: savedFrame, imported: false };
    const otherSnapshot = { ...existing, id: "other-archived-map", mapSessionKey: otherFrame, imported: false };
    const runs = state.resources.runs.value;
    const recorded = runs.runs.find((run) => run.id === "run-3");
    const run = {
      ...recorded,
      trail: "current-trail",
      trails: [
        { id: "current-trail", mapSessionKey: liveFrame, startedAt: "2026-10-29T16:05:00Z" },
        { id: "other-frame-trail", mapSessionKey: otherFrame, startedAt: "2026-10-29T16:10:00Z" },
        { id: "saved-frame-trail", mapSessionKey: savedFrame, startedAt: "2026-10-29T16:20:00Z" },
      ],
    };
    const floors = history.floors.map((floor, index) => index === 0
      ? { ...floor, snapshots: [snapshot, otherSnapshot] }
      : floor);
    const scene = state.resources.scene.value;
    element.replaceWorkspaceState({
      ...state,
      dataMode: "history",
      selection: { ...state.selection, historyId: snapshot.id },
      trail: {
        id: "other-frame-trail",
        mapSessionKey: otherFrame,
        segments: [
          [[1, 1, 1793290200], [2, 2, 1793290260]],
          [[3, 3, 1793290320]],
          [[4, 4, 1793290380], [5, 5, 1793290440]],
        ],
      },
      resources: {
        ...state.resources,
        history: { ...state.resources.history, value: { ...history, floors } },
        scene: { ...state.resources.scene, value: { ...scene, historyRecordId: snapshot.id, trailMapSessionKey: savedFrame } },
        runs: { ...state.resources.runs, value: { ...runs, runs: runs.runs.map((candidate) => candidate.id === run.id ? run : candidate) } },
      },
    });
  });

  const detail = row.locator("xpath=ancestor::article");
  const trailGroup = detail.getByRole("group", { name: "Trails from this clean" });
  await expect(trailGroup.locator("button[aria-pressed]")).toHaveCount(3);
  const preview = detail.getByRole("img", { name: /Path preview from/ });
  await expect(preview).toBeVisible();
  await expect(preview.locator("path")).toHaveCount(2);
  await expect(preview.locator("circle:not(.trail-position)")).toHaveCount(1);
  await expect(preview.locator("circle.trail-position")).toHaveCount(1);
  await expect(detail.getByRole("button", { name: "Hide preview" })).toBeVisible();
  await gallery.locator("matic-map-canvas-v4").evaluate((canvas) => canvas.inspectTrailPoint(0));
  await expect(gallery.getByRole("heading", { name: "Trail point", exact: true })).toHaveCount(0);

  await expect(gallery.locator(".map-key")).toHaveCount(0);
  const scrubber = detail.getByRole("slider", { name: "Clean trail" });
  await expect(scrubber).toHaveAttribute("max", "4");
  await scrubber.fill("2");
  await expect(scrubber).toHaveAttribute("aria-valuetext", /2026/);

  await trailGroup.getByRole("button", { name: "Show trail on saved map" }).first().click();
  expect(await gallery.evaluate(() => window.__trailIntents.at(-1))).toMatchObject({
    type: "show-trail",
    trail: "other-frame-trail",
    snapshotId: "other-archived-map",
  });

  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const trail = {
      id: "saved-frame-trail",
      mapSessionKey: "b".repeat(64),
      segments: [[[1, 1, 1793290200], [2, 2, 1793290260], [3, 3, 1793290320]]],
    };
    element.replaceWorkspaceState({ ...state, trail });
  });
  await expect(trailGroup.getByRole("button", { name: "Hide trail", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(detail.getByRole("img", { name: /Path preview from/ })).toHaveCount(0);
  await expect(gallery.locator(".map-key [data-key=trail]")).toContainText("Earlier");
  await expect(gallery.locator(".map-key [data-key=robot]")).toHaveCount(0);
  const matchingScrubber = detail.getByRole("slider", { name: "Clean trail" });
  await matchingScrubber.fill("1");
  const canvas = gallery.locator("matic-map-canvas-v4");
  await expect(canvas.getByRole("heading", { name: "Trail point", exact: true })).toBeVisible();
});

test("recorded trail playback pauses, seeks, finishes and resets when the trail changes", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  const row = gallery.locator('[data-run="run-3"]');
  await row.click();
  const show = gallery.getByRole("button", {name:"Show trail on map", exact:true});
  const play = gallery.getByRole("button", {name:"Play trail"});
  const pause = gallery.getByRole("button", {name:"Pause trail"});
  const slider = gallery.getByRole("slider", {name:"Clean trail"});
  await show.click();
  await expect(slider).toHaveValue("8");
  await play.click();
  await expect(slider).toHaveValue("0");
  await pause.click();
  await expect(play).toBeVisible();
  await slider.fill("6");
  await play.click();
  await expect(slider).toHaveValue("8");
  await expect(play).toBeVisible();
  await play.click();
  await slider.fill("3");
  await expect(play).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext","4 of 9");
  await play.click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, trail:{...state.trail,segments:[[[0,0],[1,1]]]}});
  });
  await expect(play).toBeVisible();
  await expect(slider).toHaveValue("1");
  await play.click();
  await row.click();
  await expect(slider).toHaveCount(0);
  // Closing the clean takes its trail off the map.
  await row.click();
  await expect(show).toBeVisible();
  await expect(slider).toHaveCount(0);
});

test("the map draws a past trail only while its clean is open", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  const trail = () => gallery.evaluate(el => el.getWorkspaceSnapshot().trail?.id ?? null);
  const row = gallery.locator('[data-run="run-3"]');
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect.poll(trail).toBe(null);
  await row.click();
  expect(await trail()).toBe(null);
  await gallery.getByRole("button", {name:"Show trail on map", exact:true}).click();
  await expect.poll(trail).toBe("trail-3");
  await row.click();
  await expect.poll(trail).toBe(null);
  // Opening another clean drops the first one's trail too.
  await row.click();
  await gallery.getByRole("button", {name:"Show trail on map", exact:true}).click();
  await expect.poll(trail).toBe("trail-3");
  await gallery.locator('[data-run="robot-1"]').click();
  await expect.poll(trail).toBe(null);
  // Leaving Cleaning history closes the clean, also for a trail that lands late.
  await row.click();
  await gallery.getByRole("button", {name:"Show trail on map", exact:true}).click();
  await expect.poll(trail).toBe("trail-3");
  await gallery.getByRole("tab", {name:"Home", exact:true}).click();
  await expect.poll(trail).toBe(null);
  await gallery.getByRole("tab", {name:"Activity", exact:true}).click();
  await expect(row).toBeVisible();
  // So does a filter that hides the clean.
  await row.click();
  await gallery.getByRole("button", {name:"Show trail on map", exact:true}).click();
  await expect.poll(trail).toBe("trail-3");
  await gallery.getByRole("combobox", { name: "Filter by type" }).selectOption("photos");
  await expect(row).toHaveCount(0);
  await expect.poll(trail).toBe(null);
  await gallery.getByRole("combobox", { name: "Filter by type" }).selectOption("all");
  // The live trail is a map layer of its own, and stays.
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, trail:{id:"live", mapSessionKey:state.resources.entry.mapSessionKey, segments:[[[0,0],[1,1]]]}});
  });
  await gallery.locator('[data-run="robot-1"]').click();
  expect(await trail()).toBe("live");
});

test("opening an interrupted clean keeps the room breakdown and timing readable @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs", narrow:true});
  await gallery.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  const row = gallery.locator('[data-run="run-3"]');
  await row.click();
  const detail = row.locator("xpath=ancestor::article");
  await expect(row.locator(".result")).toHaveText("Stopped early · Low battery · Living room and Office not finished");
  await expect(row).not.toContainText("2026");
  await expect(detail.locator("dd")).toHaveText(["Done","Interrupted","Not started"]);
  await expect(detail.getByRole("button",{name:"Show trail on map"})).toBeInViewport();
  await detail.getByRole("button",{name:"Show trail on map"}).tap();
  const review = gallery.getByRole("region",{name:"Clean trail"});
  await expect(review.getByRole("heading")).toHaveText("Daily clean");
  await expect(gallery.getByRole("region",{name:"Activity timeline"})).toHaveCount(0);
  const play = review.getByRole("button",{name:"Play trail"});
  await expect(play).toBeFocused();
  await expect(play).toBeInViewport({ratio:1});
  await play.tap();
  const map = gallery.locator("matic-map-canvas-v4");
  await expect(map.locator('[data-key="marked"]')).toHaveCount(1);
  await expect(map.locator(".inspect")).toHaveCount(0);
  await expect(map.locator(".map-key")).not.toHaveAttribute("open", "");
  await expect(review.getByRole("button",{name:"Pause trail"})).toBeInViewport({ratio:1});
  await review.getByRole("slider").fill("3");
  await expect(review.getByText("Point 4 of 9")).toBeVisible();
  await expect(play).toBeVisible();
  await review.getByRole("button",{name:"Done"}).tap();
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("aria-expanded","true");
  await expect(detail.getByRole("button",{name:"Show trail on map"})).toBeInViewport();
  await expect(gallery.getByRole("combobox", { name: "Filter by type" })).toHaveValue("cleans");
});

test("trail replay shows elapsed recording time only with ordered timestamps @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  await gallery.locator('[data-run="run-3"]').click();
  await gallery.getByRole("button", { name: "Show trail on map", exact: true }).click();
  const setTimes = async times => gallery.evaluate((el, seconds) => {
    const state = el.getWorkspaceSnapshot();
    const start = Date.parse(state.resources.runs.value.runs[0].startedAt) / 1000;
    const segments = state.trail.segments.map(segment => segment.map(([x, y], i) => [x, y, start + seconds[i]]));
    el.replaceWorkspaceState({ ...state, trail: { ...state.trail, segments } });
  }, times);
  await setTimes([0, 120, 360, 540, 720, 900, 1200, 1800, 2160]);
  const review = gallery.getByRole("region", { name: "Clean trail" });
  const slider = review.getByRole("slider");
  await slider.fill("721000");
  await expect(slider).toHaveValue("720000");
  await expect(slider).toHaveAttribute("max", "2160000");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("900000");
  await slider.press("ArrowLeft");
  await expect(review.getByText("12:00 / 36:00")).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", /2026/);
  await page.screenshot({ path: test.info().outputPath("trail-review.png"), scale: "css" });
  const key = gallery.locator(".map-key");
  await key.locator("summary").click();
  await expect(key.getByText("Replay position")).toBeVisible();
  await expect(key.getByText("Robot now")).toBeVisible();
  await expect(key.getByText("Later")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("trail-key.png"), scale: "css" });
  await setTimes([0, 1, 2, 3, 4, 5, 6, 7, 3661]);
  await expect(review.getByText("1:01:01 / 1:01:01")).toBeVisible();
  await setTimes([0, 2, 1, 3, 4, 5, 6, 7, 8]);
  await expect(review.getByText("Point 9 of 9")).toBeVisible();
});

test("a saved map opens directly and an unmatched trail still has a preview @mobile", async ({page}) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    const history = state.resources.history;
    const floor = history.value.floors[0];
    const frame = "e".repeat(64);
    const snapshot = { ...floor.snapshots[0], id: "saved", imported: false, mapSessionKey: frame };
    const run = { ...runs.value.runs[0], trail: null, trails: [{ id: "older", mapSessionKey: frame, startedAt: runs.value.runs[0].startedAt }] };
    window.requests = [];
    el.addEventListener("matic-workspace-intent", event => {
      if (event.detail.type === "show-trail") window.requests.push(event.detail);
    }, true);
    el.replaceWorkspaceState({ ...state, trail: null, resources: { ...state.resources,
      runs: { ...runs, value: { ...runs.value, runs: [run] } },
      history: { ...history, value: { ...history.value, floors: [{ ...floor, snapshots: [snapshot] }] } },
    } });
  });
  await gallery.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  await gallery.locator('[data-run="run-3"]').click();
  const actions = gallery.getByRole("group",{name:"Trails from this clean"});
  const saved = actions.getByRole("button",{name:"Show trail on saved map"});
  await expect(saved).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath("saved-trail.png"), scale:"css"});
  await saved.tap();
  expect(await page.evaluate(() => window.requests.at(-1))).toMatchObject({ trail:"older", snapshotId:"saved" });
  await actions.getByRole("button",{name:"Preview",exact:true}).tap();
  expect(await page.evaluate(() => window.requests.at(-1))).toEqual({ type:"show-trail", trail:"older" });
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const start = Date.parse(state.resources.runs.value.runs[0].startedAt) / 1000;
    const route = [[0,0],[0,3],[4,3],[4,2.5],[.5,2.5],[.5,2],[4,2],[4,1.5],[.5,1.5],[.5,1],[4,1],[4,.5],[.5,.5]];
    const segments = [route.map(([x,y],i) => [x,y,start+i*60]), [[5,0,start+840],[5,3,start+900],[6,3,start+960],[6,0,start+1020]]];
    el.replaceWorkspaceState({ ...state, trail: { id:"older", mapSessionKey:"e".repeat(64), segments } });
  });
  const preview = actions.getByRole("img");
  const slider = actions.getByRole("slider");
  await slider.fill("420000");
  await expect(actions.getByText("7:00 / 17:00")).toBeVisible();
  await expect(preview.locator("path")).toHaveCount(2);
  await expect(preview.locator("polyline")).toHaveCount(1);
  await expect(preview).toBeInViewport({ratio:1});
  await expect(slider).toBeInViewport({ratio:1});
  await expect(actions.getByRole("button",{name:"Hide preview"})).toBeInViewport({ratio:1});
  await expect(gallery.getByRole("combobox", { name: "Filter by type" })).toHaveValue("cleans");
  await expect(spaceTab(gallery, "Activity")).toBeInViewport();
  await page.screenshot({path:test.info().outputPath("inline-trail.png"), scale:"css"});
  await slider.fill("1020000");
  await expect(preview.locator("polyline")).toHaveCount(2);
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, history: { ...state.resources.history, value:null } } });
  });
  await expect(saved).toHaveCount(0);
  await expect(actions.getByRole("slider")).toBeVisible();
  await expect(actions.getByText("The map for this trail is unavailable.")).toBeVisible();
  await actions.getByRole("button",{name:"Hide preview"}).tap();
  expect(await page.evaluate(() => window.requests.at(-1))).toEqual({ type:"show-trail", trail:null });
  await gallery.evaluate(el => el.replaceWorkspaceState({ ...el.getWorkspaceSnapshot(), trail:null }));
  await expect(preview).toHaveCount(0);
  await expect(gallery.locator('[data-run="run-3"]')).toHaveAttribute("aria-expanded", "true");
  await expect(actions.getByRole("button",{name:"Preview trail"})).toBeInViewport();
});

test("packaged replay exits on Done and Enter with filters and focus intact", async ({page}) => {
  await page.setViewportSize({width:800,height:900});
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged"});
  await page.evaluate(() => {
    const map_session_key = "a".repeat(64);
    window.__runHistory = { entry_id:"synthetic-entry",robot_history:true,map_session_key,runs:[{
      id:"run-3",source:"home_assistant",started_at:"2026-10-29T10:00:00Z",ended_at:"2026-10-29T10:30:00Z",
      plan_name:"Daily clean",outcome:"finished",ending:"finished",rooms:[{name:"Office",result:"completed"},{name:"Kitchen",result:"completed"}],
      areas:[],trail:"trail-3",thumbnail:null }] };
    window.__testTrail = {trail:"trail-3",map_session_key,segments:[Array.from({length:9},(_,i)=>[i,1])]};
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  await spaceTab(panel,"Activity").click();
  const kind = panel.getByRole("combobox",{name:"Filter by type"});
  const room = panel.getByRole("combobox",{name:"Room",exact:true});
  await kind.selectOption("cleans");
  await room.selectOption("Office");
  const row = panel.locator('[data-run="run-3"]');
  await row.click();
  const review = panel.getByRole("region",{name:"Clean trail"});
  for (const keyboard of [false,true]) {
    await panel.getByRole("button",{name:"Show trail on map"}).click();
    const done = review.getByRole("button",{name:"Done"});
    await expect(review.getByRole("slider")).toHaveValue("8");
    if (keyboard) await done.press("Enter");
    else {
      await review.getByRole("button",{name:"Play trail"}).click();
      await review.getByRole("slider").fill("6");
      await expect(review.getByText("Point 7 of 9")).toBeVisible();
      await done.click();
    }
    await expect(review).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(kind).toHaveValue("cleans");
    await expect(room).toHaveValue("Office");
  }
});
