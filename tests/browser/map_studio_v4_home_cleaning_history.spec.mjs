import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { loadGallery, patchState, snapshot } from "./map_studio_v4_gallery.mjs";

const HARNESS = "/home-rooms-test.js";

// The store and gallery fixtures, bundled from source, for reducer-level
// assertions that need no rendering.
async function loadStoreHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state"; export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { GestureController } from "./frontend/map-studio-v4/gesture-controller"; export { roomsSummary, roomTapAnnouncement } from "./frontend/map-studio-v4/rooms-view"; export { extendLiveTrail, watchRuns } from "./frontend/map-studio-v4/run-history-data";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route(`**${HARNESS}`, (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

test.describe("cleaning history", () => {
  test("entering Activity refreshes a clean that started while Home was open", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const finished = { id: "older-run", outcome: "finished" };
      const running = { runId: "new-run", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      const store = new WorkspaceStore({
        ...createGalleryState("ready"),
        lastRun: running,
        resources: {
          ...createGalleryState("ready").resources,
          runs: { status: "ready", value: { runs: [finished] }, problem: null },
        },
      });
      let count = 0;
      const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };
      const stop = watchRuns(store, () => { count += 1; });
      await settle();
      const whileHome = count;
      store.replace({ ...store.value, workflow: "runs" });
      await settle();
      stop();
      return [whileHome, count];
    }, HARNESS);
    expect(reads).toEqual([0, 1]);
  });

  test("polls an open history only while it still contains a running clean", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore(createGalleryState("ready"));
      const running = { id: "run-1", outcome: "running" };
      store.replace({
        ...store.value,
        workflow: "runs",
        resources: {
          ...store.value.resources,
          runs: { status: "ready", value: { runs: [running] }, problem: null },
        },
      });
      let reads = 0;
      const stop = watchRuns(store, () => { reads += 1; });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const whileRunning = reads;
      store.replace({
        ...store.value,
        resources: {
          ...store.value.resources,
          runs: { ...store.value.resources.runs, value: { runs: [{ ...running, outcome: "finished" }] } },
        },
      });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      stop();
      return [whileRunning, reads];
    }, HARNESS);
    expect(reads[0]).toBe(1);
    expect(reads[1]).toBe(1);
  });

  test("does not overlap a slow history read or reschedule after unsubscribe", async ({ page }) => {
    await loadStoreHarness(page);
    const calls = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore(createGalleryState("ready"));
      store.replace({ ...store.value, workflow: "runs", resources: { ...store.value.resources,
        runs: { status: "ready", value: { runs: [{ id: "run-1", outcome: "running" }] }, problem: null } } });
      let resolveRead;
      let reads = 0;
      const pending = new Promise((resolve) => { resolveRead = resolve; });
      const stop = watchRuns(store, () => { reads += 1; return pending; });
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const duringRead = reads;
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      const beforeStop = reads;
      stop();
      resolveRead();
      await new Promise((resolve) => window.setTimeout(resolve, 2_200));
      return [duringRead, beforeStop, reads];
    }, HARNESS);
    expect(calls).toEqual([1, 1, 1]);
  });

  test("shows runs in the Activity timeline with type and room filters", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    await timeline.getByRole("button", { name: "Cleans", exact: true }).click();
    await expect(timeline.locator(".entry")).toHaveCount(3);
    await expect(timeline.locator(".day")).toHaveCount(3);
    await expect(timeline.locator('[data-run="run-3"]').locator("xpath=ancestor::article")).toContainText("Stopped because the battery was low");

    const day = timeline.locator("label.date-filter select");
    await expect(day.locator("option")).toHaveCount(8);
    await day.selectOption("2026-10-29");
    await expect(timeline.locator(".day")).toHaveCount(1);
    await expect(timeline.locator(".entry")).toHaveCount(1);
    await day.selectOption("");
    await expect(timeline.locator(".entry")).toHaveCount(3);

    await timeline.getByLabel("Room").selectOption("Kitchen");
    await expect(timeline.locator(".entry")).toHaveCount(2);
    const currentRun = timeline.locator('[data-run="run-3"]');
    await currentRun.click();
    await expect(timeline).toContainText("Let the robot charge, then clean the rest.");
    await expect(timeline.locator("dt")).toHaveText(["Kitchen", "Living room", "Office"]);
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const runs = state.resources.runs.value;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: {
        ...state.resources.runs,
        value: { ...runs, runs: runs.runs.map((run) => run.id === "run-2"
          ? { ...run, ending: "smart_stop", smartStopTarget: { kind: "room", id: "room-kitchen", name: "Kitchen" } }
          : run) },
      } } });
    });
    await timeline.locator('[data-run="run-2"]').click();
    await expect(timeline.locator('[data-run="run-2"]').locator("xpath=ancestor::article")).toContainText("Smart Stop finished Kitchen, then docked.");
  });

  test("a robot-started run shows the robot's map of the clean once it arrives", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    const robot = timeline.locator('[data-run="robot-1"]');
    const detail = robot.locator("xpath=ancestor::article");
    await robot.click();
    await expect(detail).toContainText("Started from the Matic app or the robot");
    await expect(detail.locator("dd")).toHaveText(["Partly done"]);
    const picture = detail.getByRole("img", { name: "The robot's map of this clean" });
    await expect(picture).toHaveCount(0);
    // A 1×1 WebP stands in for the object URL effects.ts makes from the robot's picture.
    const webp = "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    await patchState(gallery, { runThumbnails: { "robot-1": webp } });
    await expect(picture).toHaveAttribute("src", webp);
    await patchState(gallery, { runThumbnails: {} });
    await expect(picture).toHaveCount(0);
    await expect(detail.getByRole("img")).toHaveCount(0);
  });

  test("an empty history, a failed read and a robot whose history can't be read each say so", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const timeline = gallery.getByRole("region", { name: "Activity timeline" });
    await timeline.getByRole("button", { name: "Cleans", exact: true }).click();
    const state = await snapshot(page);
    const runs = state.resources.runs;
    await patchState(gallery, { resources: { ...state.resources, runs: { ...runs, value: {
      ...runs.value, entryId: state.resources.entry.entryId, robotHistory: false, runs: [],
    } } } });
    await expect(gallery.getByText("No activity matches these filters.")).toBeVisible();
    await expect(gallery.getByText("Cleans started from the Matic app can't be read right now.")).toBeVisible();

    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, runs: { status: "error", value: null, problem: "runs-unavailable" } } });
    await expect(gallery.getByText("Home Assistant can't load cleaning history right now. Try again.")).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(timeline.locator(".entry")).toHaveCount(0);
  });

  test("shows the next run of a schedule set in the Matic app, even while history loads", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    const next = gallery.getByRole("region", { name: "Next scheduled clean" });
    await expect(next).toHaveCount(0);
    await patchState(gallery, { nextSchedule: { name: "Weekday mornings", startsAt: "2026-11-02T10:30:00-08:00", detail: "Vacuum\nRooms in this order: Kitchen, Office" } });
    await expect(next).toContainText("Weekday mornings");
    await expect(next).toContainText("Set in the Matic app");
    await expect(next.locator("p").nth(2)).toHaveText("Vacuum\nRooms in this order: Kitchen, Office");
    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, runs: { status: "error", value: null, problem: "runs-unavailable" } } });
    await expect(next).toContainText("Weekday mornings");
    await expect(gallery.getByText("Home Assistant can't load cleaning history right now. Try again.")).toBeVisible();
  });

  test("projects the next scheduled run only from the selected robot's calendar", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/schedule-projection.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { HassAdapter } = await import("/schedule-projection.js");
      const calendar = (entry, next) => ({ state: "on", attributes: { matic_entry_id: entry, message: "Run under way", matic_next_run: next } });
      const states = {
        "vacuum.one": { state: "docked", attributes: { matic_entry_id: "one" } },
        "vacuum.two": { state: "docked", attributes: { matic_entry_id: "two" } },
        "calendar.one": calendar("one", { name: "Mornings", start: "2026-11-02T10:30:00-08:00", description: "Vacuum" }),
        "calendar.two": calendar("two", { name: "Evenings", start: "2026-11-02T19:00:00-08:00", description: null }),
      };
      const hass = { connected: true, user: { is_admin: true }, states };
      const read = (entry) => new HassAdapter().project(hass, undefined, entry).nextSchedule;
      const one = read("one");
      const two = read("two");
      states["calendar.one"] = calendar("one", null);
      const none = read("one");
      states["calendar.one"] = calendar("one", { name: "Mornings", start: "not a time" });
      const invalid = read("one");
      states["calendar.one"] = calendar("one", { name: " ", start: "2026-11-02T10:30:00-08:00" });
      const unnamed = read("one");
      delete states["calendar.one"];
      const missing = read("one");
      return { one, two, none, invalid, unnamed, missing };
    });
    expect(result.one).toEqual({ name: "Mornings", startsAt: "2026-11-02T10:30:00-08:00", detail: "Vacuum" });
    expect(result.two).toEqual({ name: "Evenings", startsAt: "2026-11-02T19:00:00-08:00", detail: null });
    expect(result.none).toBeNull();
    expect(result.invalid).toBeNull();
    expect(result.unnamed).toBeNull();
    expect(result.missing).toBeNull();
  });

  test("the live trail grows only during a run and starts empty for the next one", async ({ page }) => {
    await loadStoreHarness(page);
    const steps = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, extendLiveTrail } = await import(harness);
      const ready = createGalleryState("ready");
      const key = ready.resources.entry.mapSessionKey;
      const store = new WorkspaceStore({ ...ready, activity: "cleaning", trail: { id: "live", mapSessionKey: key, segments: [[[0, 0]]] } });
      const pose = (x) => ({ ...ready.resources.pose.value, mapSessionKey: key, position: [x, 0] });
      const points = () => store.value.trail.segments.flat().map(([x]) => x);
      const seen = [];
      extendLiveTrail(store, pose(1));
      extendLiveTrail(store, pose(1.1));
      seen.push(points());
      store.replace({ ...store.value, activity: "docked" });
      extendLiveTrail(store, pose(2));
      seen.push(points());
      store.replace({ ...store.value, activity: "cleaning" });
      extendLiveTrail(store, pose(3));
      seen.push(points());
      store.replace({ ...store.value, lastRun: { runId: "run-2", outcome: "running", completedRoomCount: 0, roomCount: 1 } });
      extendLiveTrail(store, pose(4));
      seen.push(points());
      store.replace({ ...store.value, activity: "recharging" });
      extendLiveTrail(store, pose(5));
      seen.push(points());
      // A new verified map starts the trail over in its own frame.
      extendLiveTrail(store, { ...pose(6), mapSessionKey: "next-map" });
      seen.push([store.value.trail.mapSessionKey, ...points()]);
      return seen;
    }, HARNESS);
    expect(steps).toEqual([[0, 1, 1.1], [0, 1, 1.1], [3], [4], [4, 5], ["next-map", 6]]);
  });

  test("an open history rereads when the run it reports changes", async ({ page }) => {
    await loadStoreHarness(page);
    const reloads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow: "runs" });
      let count = 0;
      const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };
      // A disposed controller's watcher stops; its replacement takes over.
      const stop = watchRuns(store, () => { count += 100; });
      stop();
      watchRuns(store, () => { count += 1; });
      const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      const seen = [];
      store.replace({ ...store.value, lastRun: run });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, activity: "cleaning" });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, lastRun: { ...run, outcome: "partial", completedRoomCount: 1 } });
      await settle();
      seen.push(count);
      store.replace({ ...store.value, workflow: "none", lastRun: { ...run, outcome: "partial", completedRoomCount: 2 } });
      await settle();
      seen.push(count);
      // Once no managed run is running, the robot docking rereads, and so
      // does a task started from the Matic app as it starts and as it ends.
      store.replace({ ...store.value, workflow: "runs", activity: "docked" });
      await settle();
      seen.push(count);
      for (const activity of ["cleaning", "paused", "returning", "docked"]) {
        store.replace({ ...store.value, activity });
        await settle();
        seen.push(count);
      }
      return seen;
    }, HARNESS);
    expect(reloads).toEqual([1, 1, 2, 2, 3, 4, 4, 4, 5]);
  });

  test("a run change during a history read triggers one follow-up read", async ({ page }) => {
    await loadStoreHarness(page);
    const reads = await page.evaluate(async (harness) => {
      const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
      const store = new WorkspaceStore({ ...createGalleryState("ready"), workflow: "runs" });
      let resolveFirst;
      let calls = 0;
      const firstRead = new Promise((resolve) => { resolveFirst = resolve; });
      const stop = watchRuns(store, () => {
        calls += 1;
        return calls === 1 ? firstRead : Promise.resolve();
      });
      const run = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 2 };
      store.replace({ ...store.value, lastRun: run });
      store.replace({ ...store.value, lastRun: { ...run, completedRoomCount: 1 } });
      const duringFirstRead = calls;
      resolveFirst();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      const afterFollowUp = calls;
      stop();
      return [duringFirstRead, afterFollowUp];
    }, HARNESS);
    expect(reads).toEqual([1, 2]);
  });

  test("a saved map offers no Robot trail, which only draws on the live map @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "history", narrow: true });
    const canvas = gallery.locator("matic-map-canvas-v4");
    await canvas.getByRole("button", { name: "Layers", exact: true }).click();
    await expect(canvas.locator(".map-control-panel[aria-label='Layers']").getByRole("button", { name: /Robot trail/ })).toHaveCount(0);
  });
});

test.describe("change this clean", () => {
  for (const smartStopEnabled of [false, true]) {
    test(`shows an active custom area without room edits (Smart Stop ${smartStopEnabled ? "on" : "off"})`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "cleaning" });
      await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
      await gallery.evaluate((element, enabled) => {
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({
          ...state,
          currentArea: "Entry rug",
          lastRun: {
            ...state.lastRun,
            runId: "run-area",
            outcome: "running",
            completedRoomCount: 0,
            roomCount: 2,
            target: enabled ? { kind: "area", id: "entry-rug", name: "Entry rug" } : null,
            smartStopEnabled: enabled,
          },
        });
      }, smartStopEnabled);

      const queue = gallery.getByRole("region", { name: "Change this clean" });
      await expect(queue.getByRole("status")).toHaveText("Cleaning custom area: Entry rug");
      await expect(queue.getByRole("combobox")).toHaveCount(0);
      await expect(queue.getByRole("group")).toHaveCount(0);
      await expect(queue.getByRole("button")).toHaveCount(0);
      await expect(queue).not.toContainText("%");

      const stop = smartStopEnabled
        ? gallery.getByRole("button", { name: "Finish after this area", exact: true })
        : gallery.getByRole("button", { name: "Stop cleaning", exact: true });
      await expect(stop).toBeEnabled();
      if (smartStopEnabled) {
        await gallery.evaluate((element) => {
          const state = element.getWorkspaceSnapshot();
          element.replaceWorkspaceState({
            ...state,
            smartStop: { runId: "run-area", target: "Entry rug", kind: "area", phase: "finishing_area" },
          });
        });
        await expect(queue.getByRole("status")).toHaveText("Cleaning custom area: Entry rug");
        await expect(queue.getByRole("combobox")).toHaveCount(0);
        await expect(queue.getByRole("group")).toHaveCount(0);
        await expect(queue.getByRole("button")).toHaveCount(0);
      }
    });
  }

  test("keeps an unnamed active custom area read-only", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        currentArea: null,
        lastRun: {
          ...state.lastRun,
          runId: "run-area",
          outcome: "running",
          completedRoomCount: 0,
          roomCount: 2,
          target: { kind: "area", id: "entry-rug", name: null },
          smartStopEnabled: false,
        },
      });
    });

    const queue = gallery.getByRole("region", { name: "Change this clean" });
    await expect(queue.getByRole("status")).toHaveText("Cleaning a custom area");
    await expect(queue.getByRole("combobox")).toHaveCount(0);
    await expect(queue.getByRole("group")).toHaveCount(0);
  });

  test("offers skip, clean next and clean again for the room the robot is in, or one picked", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await page.evaluate(() => {
      window.__queueActions = [];
      document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
    });
    const queue = gallery.getByRole("region", { name: "Change this clean" });
    await expect(queue).toContainText("All mapped rooms are listed. Skip and Clean next work only for rooms in the robot's current queue.");
    const room = queue.getByRole("combobox", { name: "Room" });
    await expect(room.locator("option:checked")).toHaveText("Kitchen");
    const actions = queue.getByRole("group", { name: "Change Kitchen" }).getByRole("button");
    await expect(actions).toHaveText(["Skip", "Clean next", "Clean again"]);
    // One inset group of rows (A2), not three boxed buttons.
    expect(await actions.evaluateAll((rows) => rows.map((row) => [getComputedStyle(row.parentElement).borderRadius !== "0px", getComputedStyle(row).borderRadius])))
      .toEqual([[true, expect.stringMatching(/px 0px 0px$/u)], [true, "0px"], [true, expect.stringMatching(/^0px 0px/u)]]);
    await actions.nth(0).click();
    await room.selectOption({ label: "Office" });
    await queue.getByRole("group", { name: "Change Office" }).getByRole("button", { name: "Clean again" }).click();
    expect(await page.evaluate(() => window.__queueActions.map(({ id, change, room }) => ({ id, change, room })))).toEqual([
      { id: "change-queue", change: "skip_room", room: "Kitchen" },
      { id: "change-queue", change: "clean_room_again", room: "Office" },
    ]);

    // While the robot confirms a change, the buttons hold and say so.
    await patchState(gallery, { queuePending: true });
    await expect(queue.getByRole("status")).toHaveText("Waiting for the robot to confirm…");
    await expect(queue.getByRole("button", { name: "Skip" })).toHaveAttribute("aria-disabled", "true");
    await queue.getByRole("button", { name: "Skip" }).click({ force: true });
    expect(await page.evaluate(() => window.__queueActions.length)).toBe(2);

    // Only a robot cleaning a room can take a change.
    await patchState(gallery, { queuePending: false, activity: "paused" });
    await expect(queue).toHaveCount(0);
  });

  test("shows confirmed queue rows and adds a room with its selected settings", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "cleaning" });
    await page.evaluate(() => {
      window.__queueActions = [];
      document.addEventListener("matic-workspace-action", (event) => window.__queueActions.push(event.detail));
    });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: {
        status: "ready", problem: null, value: { entryId: state.selection.entryId, runId: "run-a",
          source: "robot", observedAt: 100, currentRoomId: "room-kitchen", rooms: [
            { roomId: "room-kitchen", name: "Kitchen", position: "current", cleaningMode: "vacuum", coverageSetting: "standard" },
          ] },
      } } });
    });
    const queue = gallery.getByRole("region", { name: "Change this clean" });
    await expect(queue.getByRole("list", { name: "Current room queue" })).toContainText("Kitchen");
    await queue.getByRole("combobox", { name: "Room" }).selectOption({ label: "Office" });
    await expect(queue.getByRole("button", { name: "Add room" })).toBeVisible();
    await queue.getByRole("combobox", { name: "Cleaning mode" }).selectOption("mop");
    await queue.getByRole("combobox", { name: "Coverage" }).selectOption("quick");
    await queue.getByRole("button", { name: "Add room" }).click();
    expect(await page.evaluate(() => window.__queueActions.map(({ change, room, cleaningMode, coverageSetting }) =>
      ({ change, room, cleaningMode, coverageSetting })))).toEqual([
      { change: "clean_room_again", room: "Office", cleaningMode: "mop", coverageSetting: "quick" },
    ]);
  });
});
