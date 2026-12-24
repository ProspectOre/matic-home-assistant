import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export * from "./last-clean"; export * from "./run-starter";', resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { roomsSummary, lastCleanLine, runOutcomeLabel, runStarterLabel } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
const run = (id, overrides = {}) => ({ id, source: "robot", startedAt: "2026-12-01T08:00:00Z", endedAt: "2026-12-01T08:30:00Z", planName: null, outcome: "finished", ending: "finished", rooms: [], areas: [], trail: null, thumbnail: id, ...overrides });
const t = (_key, fallback, values = {}) => fallback.replace(/\{(\w+)\}/gu, (_, name) => String(values[name]));

test("Repeat names the robot rooms, including the additional room count", () => {
  assert.equal(roomsSummary(["Kitchen", "Hall", "Bath"], t), "Kitchen + 2");
  assert.equal(roomsSummary(["Den"], t), "Den");
});

test("the last-clean line includes room progress and its ending", () => {
  const ended = run("ended", { endedAt: new Date().toISOString(), ending: "low_battery", outcome: "not_finished", rooms: [
    { name: "Kitchen", result: "completed" }, { name: "Hall", result: "partial" },
  ] });
  assert.equal(lastCleanLine(ended, t, { language: "en", timeZone: "UTC" }), "Low battery · 1 of 2 rooms · today");
  assert.equal(lastCleanLine({ ...ended, ending: "finished", outcome: "finished", endedAt: "2026-01-05T08:30:00Z" }, t, { language: "en", timeZone: "UTC" }),
    "Finished · 1 of 2 rooms · Jan\u00a05");
});

test("one custom area uses the translated singular progress message", () => {
  const area = run("rug", { endedAt: new Date().toISOString(), areas: [{ name: "Rug", result: "completed" }] });
  const localize = (key, fallback, values) => key === "v4_run_single_area_progress"
    ? `Alfombra (${values.completed}/1)` : t(key, fallback, values);
  assert.match(lastCleanLine(area, localize), / · Alfombra \(1\/1\)/u);
});

test("a clean from the robot's history says what started it", () => {
  assert.deepEqual(["home_assistant", "app", "schedule", "button", "voice", "gesture", "matter"].map((startedBy) => runStarterLabel(run("x", { startedBy }), t)), [
    "Started from Home Assistant",
    "Started from the Matic app",
    "Started by a schedule set in the Matic app",
    "Started with the robot's button",
    "Started by voice",
    "Started with a gesture",
    "Started through Matter",
  ]);
  assert.equal(runStarterLabel(run("x", { startedBy: null }), t), "Started from the Matic app or the robot");
});

test("a clean that cleaned nothing never reads as finished", () => {
  assert.equal(runOutcomeLabel(run("x", { ending: "not_cleaned", outcome: "not_finished" }), t), "Ended without cleaning anything");
});

test("a taken-over run names what started the task that replaced it, once known", () => {
  const taken = (takenOverBy) => run("x", { source: "home_assistant", ending: "taken_over", outcome: "not_finished", takenOverBy });
  assert.deepEqual(["home_assistant", "app", "schedule", "button", "voice", "gesture", "matter"].map((source) => runOutcomeLabel(taken(source), t)), [
    "Another clean took over",
    "A clean started from the Matic app took over",
    "A schedule set in the Matic app took over",
    "A clean started with the robot's button took over",
    "A clean started by voice took over",
    "A clean started with a gesture took over",
    "A clean started through Matter took over",
  ]);
  assert.equal(runOutcomeLabel(taken(null), t), "The robot started a different task");
  // Only a taken-over run reads the source.
  assert.equal(runOutcomeLabel(run("x", { takenOverBy: "app" }), t), "Finished");
});
