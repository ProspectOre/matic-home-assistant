import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";

test("Activity previews archived trails by frame and shows a verified matching saved map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs" });
  await gallery.locator('[data-run="run-3"]').click();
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

  const detail = gallery.locator("matic-run-page-v4");
  const choices = detail.getByRole("group", { name: "Trails from this clean" }).getByRole("button");
  await expect(choices).toHaveCount(3);
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  const preview = detail.getByRole("img", { name: /Path preview from/ });
  const drawn = () => preview.locator("path").last().getAttribute("d").then((path) => path.split("M").length - 1);
  await expect(preview).toBeVisible();
  // Three stretches, the middle one a lone point, and the robot at the end.
  await expect.poll(drawn).toBe(3);
  await expect(preview.locator("g[transform]")).toHaveCount(1);

  // Another map's trail is never drawn on this one.
  await expect(gallery.locator(".map-key")).toHaveCount(0);
  const scrubber = detail.getByRole("slider", { name: "Clean trail" });
  await scrubber.fill("60000");
  await expect.poll(drawn).toBe(1);
  await scrubber.fill("120000");
  await expect.poll(drawn).toBe(2);
  // Nothing tells which way the robot faced at a lone point, so a dot marks it.
  await expect(preview.locator("g[transform]")).toHaveCount(0);
  await expect(preview.locator("circle")).toHaveCount(1);

  await detail.getByRole("button", { name: "Show trail on saved map" }).click();
  await expect.poll(() => gallery.evaluate(() => window.__trailIntents.at(-1))).toMatchObject({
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
  await expect(choices.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(preview).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Show trail on saved map" })).toHaveCount(0);
  await expect(gallery.locator(".map-key [data-key=trail]")).toContainText("Robot trail");
  await expect(gallery.locator(".map-key [data-key=robot]")).toContainText("Replay position");
  // Leaving the clean leaves its saved map too.
  await detail.getByRole("button", { name: "Back to Activity" }).click();
  await expect.poll(() => gallery.evaluate(() => window.__trailIntents)).toContainEqual({ type: "set-floor", floorId: "current" });
});

const trailPoint = (gallery) => gallery.evaluate((element) => {
  const { trail, trailPoint } = element.getWorkspaceSnapshot();
  return trail?.segments.flat().indexOf(trailPoint) ?? null;
});

test("a clean's trail replays: it pauses, seeks, finishes and resets when the trail changes", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  await gallery.locator('[data-run="run-3"]').click();
  const play = gallery.getByRole("button", {name:"Play trail"});
  const pause = gallery.getByRole("button", {name:"Pause trail"});
  const slider = gallery.getByRole("slider", {name:"Clean trail"});
  // The page shows its trail by itself, whole.
  await expect(slider).toHaveValue("8");
  await play.click();
  await expect(slider).toHaveValue("0");
  await pause.click();
  await expect(play).toBeVisible();
  await slider.fill("6");
  await expect.poll(() => trailPoint(gallery)).toBe(6);
  await play.click();
  await expect(slider).toHaveValue("8");
  await expect(play).toBeVisible();
  await play.click();
  await slider.fill("3");
  await expect(play).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", /^4 of 9/);
  await play.click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, trail:{...state.trail,segments:[[[0,0],[1,1]]]}});
  });
  await expect(play).toBeVisible();
  await expect(slider).toHaveValue("1");
});

test("a point picked on the map stops the replay there", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  await gallery.locator('[data-run="run-3"]').click();
  await gallery.getByRole("button", {name:"Play trail"}).click();
  await expect(gallery.getByRole("button", {name:"Pause trail"})).toBeVisible();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, trailPoint:state.trail.segments.flat()[5]});
  });
  await expect(gallery.getByRole("button", {name:"Play trail"})).toBeVisible();
  await expect(gallery.getByRole("slider", {name:"Clean trail"})).toHaveValue("5");
});

test("a trail read cut off while the page was hidden is asked for again", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  await gallery.locator('[data-run="run-3"]').click();
  const asked = await gallery.evaluate(async (gallery) => {
    const state = gallery.getWorkspaceSnapshot();
    const run = state.resources.runs.value.runs.find(({id}) => id === "run-3");
    const element = document.createElement("matic-run-page-v4");
    const asked = [];
    Object.assign(element, {run, state:{...state, trail:null}, emit:(intent) => asked.push(intent.trail)});
    document.body.append(element);
    const settle = async () => { await element.updateComplete; await new Promise(requestAnimationFrame); };
    await settle();
    // A live trail that grows meanwhile isn't the answer.
    element.state = {...element.state, trail:{id:"live", mapSessionKey:"", segments:[[]]}};
    await settle();
    for (const pageActive of [false, true]) {
      element.state = {...element.state, pageActive};
      await settle();
    }
    return asked;
  });
  expect(asked).toHaveLength(2);
  expect(asked[1]).toBe(asked[0]);
});

test("leaving a clean the list doesn't show puts focus on the list", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const {runs} = state.resources;
    const [run] = runs.value.runs;
    // Offline, so Map history isn't there to take focus.
    el.replaceWorkspaceState({...state, host:{...state.host, connected:false}, selection:{...state.selection, runId:"clean-59"},
      resources:{...state.resources, runs:{...runs, value:{...runs.value,
        runs:Array.from({length:60}, (_, index) => ({...run, id:`clean-${index}`, trail:null, trails:[]}))}}}});
  });
  await gallery.getByRole("button", {name:"Back to Activity"}).click();
  await expect(gallery.locator("[data-run]")).toHaveCount(50);
  await expect.poll(() => gallery.evaluate(el => {
    let active = el.shadowRoot.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active?.localName ?? null;
  })).toMatch(/^(select|button)$/u);
});

test("the map draws a past trail only while its clean is open", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs"});
  const trail = () => gallery.evaluate(el => el.getWorkspaceSnapshot().trail?.id ?? null);
  const row = gallery.locator('[data-run="run-3"]');
  const back = gallery.getByRole("button", {name:"Back to Activity"});
  await expect.poll(trail).toBe(null);
  await row.click();
  await expect.poll(trail).toBe("trail-3");
  await back.click();
  await expect.poll(trail).toBe(null);
  // Another clean has none of it.
  await gallery.locator('[data-run="robot-1"]').click();
  expect(await trail()).toBe(null);
  await back.click();
  // Leaving Activity closes the clean, also for a trail that lands late.
  await row.click();
  await expect.poll(trail).toBe("trail-3");
  await spaceTab(gallery, "Home").click();
  await expect.poll(trail).toBe(null);
  await spaceTab(gallery, "Activity").click();
  await expect(row).toBeVisible();
  // The live trail is a map layer of its own, and stays.
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({...state, trail:{id:"live", mapSessionKey:state.resources.entry.mapSessionKey, segments:[[[0,0],[1,1]]]}});
  });
  await gallery.locator('[data-run="robot-1"]').click();
  expect(await trail()).toBe("live");
});

test("an interrupted clean's page keeps the player, rooms and timing readable @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"runs", narrow:true});
  await gallery.locator('[data-run="run-3"]').click();
  const clean = gallery.locator("matic-run-page-v4");
  await expect(clean.locator(".result")).toHaveText("Stopped early · Low battery · Living room and Office not finished");
  await expect(clean.locator("header")).not.toContainText("2026");
  await expect(clean.locator("dd")).toHaveText(["Done","Interrupted","Not started"]);
  await expect(gallery.getByRole("region",{name:"Activity timeline"})).toHaveCount(0);
  const play = clean.getByRole("button",{name:"Play trail"});
  await expect(clean.getByRole("heading")).toBeInViewport({ratio:1});
  await expect(play).toBeInViewport({ratio:1});
  await play.tap();
  const map = gallery.locator("matic-map-canvas-v4");
  await expect(map.locator('[data-key="robot"]')).toHaveCount(1);
  await expect(map.locator(".inspect")).toHaveCount(0);
  await expect(map.locator(".map-key")).not.toHaveAttribute("open", "");
  await expect(clean.getByRole("button",{name:"Pause trail"})).toBeInViewport({ratio:1});
  await clean.getByRole("slider").fill("3");
  await expect(clean.locator("output")).toContainText("4 of 9");
  await expect(play).toBeVisible();
  await clean.getByRole("button",{name:"Back to Activity"}).tap();
  await expect(gallery.locator('[data-run="run-3"]')).toBeFocused();
});

test("the player shows the time and room at its point, by the clock only with ordered timestamps @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  await gallery.locator('[data-run="run-3"]').click();
  const clean = gallery.locator("matic-run-page-v4");
  const slider = clean.getByRole("slider");
  await expect(slider).toHaveValue("8");
  const setTimes = async times => gallery.evaluate((el, seconds) => {
    const state = el.getWorkspaceSnapshot();
    const start = Date.parse(state.resources.runs.value.runs[0].startedAt) / 1000;
    const segments = state.trail.segments.map(segment => segment.map(([x, y], i) => [x, y, start + seconds[i]]));
    el.replaceWorkspaceState({ ...state, trail: { ...state.trail, segments } });
  }, times);
  await setTimes([0, 120, 360, 540, 720, 900, 1200, 1800, 2160]);
  await expect(slider).toHaveAttribute("max", "2160000");
  // The track carries the trail's colours at the times the robot was there.
  const track = await slider.evaluate(el => el.style.getPropertyValue("--trail-colours"));
  expect(track).toMatch(/^rgb\(52 110 235\) 0\.0%,.*rgb\(255 230 90\) 100\.0%$/u);
  expect(track).toContain(") 5.6%");
  await slider.fill("721000");
  await expect(slider).toHaveValue("720000");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("900000");
  await slider.press("ArrowLeft");
  const position = await gallery.evaluate((el) => {
    const start = Date.parse(el.getWorkspaceSnapshot().resources.runs.value.runs[0].startedAt);
    const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "short" });
    return clock.format(start + 720_000) + " · Kitchen";
  });
  await expect(clean.locator("output")).toHaveText(position);
  await expect(slider).toHaveAttribute("aria-valuetext", position);
  const key = gallery.locator(".map-key");
  await key.locator("summary").click();
  await expect(key.getByText("Replay position")).toBeVisible();
  await expect(key.getByText("Direction of travel")).toBeVisible();
  await setTimes([0, 2, 1, 3, 4, 5, 6, 7, 8]);
  await expect(slider).toHaveAttribute("max", "8");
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
  await gallery.locator('[data-run="run-3"]').click();
  const clean = gallery.locator("matic-run-page-v4");
  await expect.poll(() => page.evaluate(() => window.requests.at(-1))).toEqual({ type:"show-trail", trail:"older" });
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const start = Date.parse(state.resources.runs.value.runs[0].startedAt) / 1000;
    const route = [[0,0],[0,3],[4,3],[4,2.5],[.5,2.5],[.5,2],[4,2],[4,1.5],[.5,1.5],[.5,1],[4,1],[4,.5],[.5,.5]];
    const segments = [route.map(([x,y],i) => [x,y,start+i*60]), [[5,0,start+840],[5,3,start+900],[6,3,start+960],[6,0,start+1020]]];
    el.replaceWorkspaceState({ ...state, trail: { id:"older", mapSessionKey:"e".repeat(64), segments } });
  });
  const preview = clean.getByRole("img");
  const slider = clean.getByRole("slider");
  const saved = clean.getByRole("button",{name:"Show trail on saved map"});
  const ends = () => preview.locator("path").last().getAttribute("d").then(path => path.split(/[ML]/u).length - 1);
  // The preview's path stops at the dot, as the map's does.
  await slider.fill("420000");
  await expect.poll(ends).toBe(8);
  // The rest of the path stays, faint.
  await expect(preview.locator(".rest")).toHaveAttribute("d", /(?:[ML][^ML]+){12}/u);
  await expect(preview).toBeInViewport({ratio:1});
  await expect(slider).toBeInViewport({ratio:1});
  await expect(spaceTab(gallery, "Activity")).toBeInViewport();
  await slider.fill("1020000");
  await expect.poll(ends).toBe(17);
  await saved.tap();
  await expect.poll(() => page.evaluate(() => window.requests.at(-1))).toMatchObject({ trail:"older", snapshotId:"saved" });
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, history: { ...state.resources.history, value:null } } });
  });
  await expect(saved).toHaveCount(0);
  await expect(slider).toBeVisible();
  await expect(clean.getByText("The map for this trail is unavailable.")).toBeVisible();
});

test("the packaged panel shows a clean's trail and returns to its row with the room kept", async ({page}) => {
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
  const room = panel.getByRole("combobox",{name:"Room",exact:true});
  await room.selectOption("Office");
  const row = panel.locator('[data-run="run-3"]');
  const clean = panel.locator("matic-run-page-v4");
  for (const keyboard of [false,true]) {
    await row.click();
    await expect(clean.getByRole("slider")).toHaveValue("8");
    const back = clean.getByRole("button",{name:"Back to Activity"});
    if (keyboard) await back.press("Enter");
    else {
      await clean.getByRole("button",{name:"Play trail"}).click();
      await clean.getByRole("slider").fill("6");
      await expect(clean.locator("output")).toContainText("7 of 9");
      await back.click();
    }
    await expect(clean).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(room).toHaveValue("Office");
  }
});
