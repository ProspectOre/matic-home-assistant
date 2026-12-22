import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// Cleaning history's map pictures: a failed read, a 404 included, is asked
// again after a minute, and only the newest sixty object URLs are kept.

test("run pictures retry a failed read and keep the newest sixty", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { readRunThumbnail } from "./frontend/map-studio-v4/run-history-data";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/run-thumbnails.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { readRunThumbnail } = await import("/run-thumbnails.js");
    const store = { value: { runThumbnails: {} }, dispatch({ type: _type, ...next }) { this.value = { ...this.value, ...next }; } };
    const responses = { transient: [503, 200], later: [404, 200] };
    const calls = [];
    const backend = {
      async runThumbnail(_entry, id) {
        calls.push(id);
        const status = (responses[id] ?? [200]).shift() ?? 200;
        if (status !== 200) throw Object.assign(new Error("request-failed"), { status });
        return new Blob(["x"], { type: "image/webp" });
      },
    };
    const pending = { reads: new Set(), retry: new Map(), asked: new Set() };
    const read = (id) => readRunThumbnail(store, backend, "entry", id, pending, () => false);
    let now = 1_000_000;
    Date.now = () => now;
    const timers = [];
    window.setTimeout = (callback, delay) => { timers.push({ callback, delay }); return timers.length; };

    await read("transient");
    const afterFailure = "transient" in store.value.runThumbnails;
    const retryDelay = timers[0]?.delay;
    await read("transient");
    const callsWithinMinute = calls.length;
    const before = store.value;
    now += 60_001;
    timers[0].callback();
    const rerendered = store.value !== before;
    await read("transient");
    const retried = store.value.runThumbnails.transient?.startsWith("blob:");

    await read("later");
    const laterMissing = !("later" in store.value.runThumbnails);
    now += 60_001;
    await read("later");
    const later = store.value.runThumbnails.later?.startsWith("blob:");

    const revoked = [];
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => { revoked.push(url); revoke(url); };
    const first = store.value.runThumbnails.transient;
    for (let index = 0; index < 59; index += 1) await read(`run-${index}`);
    const url = store.value.runThumbnails["run-0"];
    await read("run-0");
    for (let index = 59; index < 118; index += 1) await read(`run-${index}`);
    const usedKept = store.value.runThumbnails["run-0"] === url && !("run-1" in store.value.runThumbnails);
    return {
      usedKept, afterFailure, retryDelay, rerendered, callsWithinMinute, retried, laterMissing, later,
      kept: Object.keys(store.value.runThumbnails).length, firstRevoked: revoked.includes(first),
    };
  });
  expect(result.afterFailure).toBe(false);
  expect(result.retryDelay).toBe(60_000);
  expect(result.rerendered).toBe(true);
  expect(result.callsWithinMinute).toBe(1);
  expect(result.retried).toBe(true);
  expect(result.laterMissing).toBe(true);
  expect(result.later).toBe(true);
  expect(result.kept).toBe(60);
  // A picture whose row was seen again outlives ones read after it.
  expect(result.usedKept).toBe(true);
  expect(result.firstRevoked).toBe(true);
});
