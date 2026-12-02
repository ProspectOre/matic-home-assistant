import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export * from "./last-clean";', resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { repeatableRun, lastFinishedRun, roomsSummary, lastCleanLine } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
const run = (id, overrides = {}) => ({ id, source: "robot", startedAt: "2026-12-01T08:00:00Z", endedAt: "2026-12-01T08:30:00Z", planName: null, outcome: "finished", ending: "finished", rooms: [], areas: [], trail: null, thumbnail: id, ...overrides });
const t = (_key, fallback) => fallback;

test("Repeat selects the newest ended robot record with a thumbnail", () => {
  const expected = run("repeatable");
  assert.equal(repeatableRun([run("running", { endedAt: null }), run("missing thumbnail", { thumbnail: null }), expected]), expected);
  assert.equal(repeatableRun([]), null);
});

test("the last clean can show an ended record without a repeatable thumbnail", () => {
  const ended = run("ended", { thumbnail: null });
  assert.equal(lastFinishedRun([run("running", { endedAt: null }), ended]), ended);
  assert.equal(lastFinishedRun([]), null);
});

test("Repeat names its rooms or areas and falls back to the plan", () => {
  assert.equal(roomsSummary(run("x", { rooms: [{ name: "Kitchen" }, { name: "Hall" }, { name: "Bath" }] }), t), "Kitchen + 2");
  assert.equal(roomsSummary(run("x", { areas: [{ name: "Entry" }] }), t), "Entry");
  assert.equal(roomsSummary(run("x", { planName: "Weekday", rooms: [] }), t), "Weekday");
});

test("the last-clean line includes room progress and its ending", () => {
  const ended = run("ended", { ending: "low_battery", outcome: "not_finished", rooms: [
    { name: "Kitchen", result: "completed" }, { name: "Hall", result: "partial" },
  ] });
  assert.equal(lastCleanLine(ended, t), "1 of 2 rooms · Stopped because the battery was low · today");
});
