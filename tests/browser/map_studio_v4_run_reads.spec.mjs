// How often an open page asks the robot for its cleaning history: each read is
// the whole history over the robot's one link.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const HARNESS = "/run-reads-test.js";

async function loadHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state"; export { watchRuns } from "./frontend/map-studio-v4/run-history-data";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route(`**${HARNESS}`, (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.clock.install();
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

/** A page that shows Activity, a run the list still calls running, and the count of its reads. */
const open = (page, activity, run) => page.evaluate(async ([harness, activity, run]) => {
  const { WorkspaceStore, createGalleryState, watchRuns } = await import(harness);
  const ready = createGalleryState("ready");
  const store = new WorkspaceStore({ ...ready, workflow: "runs", activity, lastRun: run, resources: { ...ready.resources,
    runs: { status: "ready", value: { runs: [{ id: "run-1", outcome: "running" }] }, problem: null } } });
  window.reads = 0;
  window.store = store;
  window.stopWatching = watchRuns(store, async () => { window.reads += 1; });
  // Every pose and battery report changes the store. One a second is quicker
  // than any read; the clock spends real time on each one.
  window.setInterval(() => store.replace({ ...store.value }), 1_000);
}, [HARNESS, activity, run]);

const reads = (page) => page.evaluate(() => window.reads);
const change = (page, next) => page.evaluate((next) => window.store.replace({ ...window.store.value, ...next }), next);
const RUN = { runId: "run-1", outcome: "running", completedRoomCount: 0, roomCount: 2 };

test("a clean under way is read twice a minute, and at once when a room is done", async ({ page }) => {
  await loadHarness(page);
  await open(page, "cleaning", RUN);
  await page.clock.runFor(29_000);
  expect(await reads(page)).toBe(0);
  await page.clock.runFor(272_000);
  expect(await reads(page)).toBe(10);
  await change(page, { lastRun: { ...RUN, completedRoomCount: 1 } });
  expect(await reads(page)).toBe(11);
  await page.clock.runFor(29_000);
  expect(await reads(page)).toBe(11);
});

test("a run whose result is late is read soon after the robot is done, then less and less", async ({ page }) => {
  await loadHarness(page);
  await open(page, "returning", RUN);
  await page.clock.runFor(20_000);
  expect(await reads(page)).toBe(0);
  await change(page, { activity: "docked" });
  await page.clock.runFor(2_200);
  expect(await reads(page)).toBe(1);
  await page.clock.runFor(4_200);
  expect(await reads(page)).toBe(2);
  await page.clock.runFor(300_000);
  expect(await reads(page)).toBeLessThanOrEqual(14);
  // Nothing is left to wait for once the list has the result.
  const seen = await reads(page);
  await page.evaluate(() => {
    const { resources } = window.store.value;
    window.store.replace({ ...window.store.value, resources: { ...resources,
      runs: { ...resources.runs, value: { runs: [{ id: "run-1", outcome: "finished" }] } } } });
  });
  await page.clock.runFor(120_000);
  expect(await reads(page)).toBe(seen);
});

test("a page that stops watching reads nothing more", async ({ page }) => {
  await loadHarness(page);
  await open(page, "docked", RUN);
  await page.clock.runFor(2_200);
  expect(await reads(page)).toBe(1);
  await page.evaluate(() => window.stopWatching());
  await page.clock.runFor(120_000);
  expect(await reads(page)).toBe(1);
});
