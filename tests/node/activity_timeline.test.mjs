import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { photosInRunWindow, activityTimeline, activityRooms, inRoom, lastSevenDays, groupActivityDays } from "./activity-timeline-data"; export { parseRunHistory } from "./run-history-data";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "es2022",
});
const { photosInRunWindow, activityTimeline, activityRooms, inRoom, lastSevenDays, groupActivityDays, parseRunHistory } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

const run = (id, startedAt, rooms = []) => ({
  id, source: "home_assistant", startedAt, endedAt: null, planName: null,
  outcome: "finished", ending: "finished", smartStopTarget: null, rooms, areas: [], trail: null, thumbnail: null,
});
const photo = (id, capturedAt, area) => ({
  id, capturedAt, fromMaticApp: false, starred: false, area, pose: null,
  url: `/photo/${id}`, previewUrl: `/preview/${id}`,
});
const gallery = {
  map: null, viewpoints: [],
  albums: [{ id: "tour", photos: [photo("p2", "2026-11-30T23:45:00Z", "Kitchen"), photo("p1", "2026-11-30T23:40:00Z", "Hall")] }],
};
const dates = { language: "en-US", timeZone: "America/Los_Angeles" };
const now = new Date("2026-12-01T17:00:00Z");

test("photo matches require a bounded clean and an absolute capture time", () => {
  const clean = { ...run("one", "2026-11-30T15:40:00-08:00"), endedAt:"2026-11-30T23:45:00Z" };
  const shots = { ...gallery, albums:[{ id:"manual", photos:[
    ...gallery.albums[0].photos, photo("bad", "invalid"), photo("local", "2026-11-30T23:42:00"),
    photo("early", "2026-11-30T23:39:59Z"), photo("mid", "2026-11-30T23:41:00Z"),
  ] }] };
  assert.deepEqual(photosInRunWindow(clean, shots).map(item => item.id), ["mid", "p1"]);
  for (const patch of [{startedAt:null}, {endedAt:null, outcome:"running"}, {endedAt:clean.startedAt},
    {endedAt:"2026-11-30T23:30:00Z"}, {startedAt:"2026-11-30"}, {endedAt:"invalid"}]) {
    assert.deepEqual(photosInRunWindow({...clean, ...patch}, shots), []);
  }
  assert.deepEqual(photosInRunWindow(clean, null), []);
});

test("timeline merges real records newest first and groups by local day", () => {
  const entries = activityTimeline([
    run("today", "2026-12-01T16:00:00Z", [{ name: "Study", result: "completed" }]),
    run("yesterday", "2026-11-30T22:00:00Z", [{ name: "Kitchen", result: "completed" }]),
  ], gallery, dates, now);
  assert.deepEqual(entries.map(({ id }) => id), ["run:today", "album:tour:2026-11-30", "run:yesterday"]);
  assert.deepEqual(groupActivityDays(entries).map(({ heading, items }) => [heading, items.map(({ id }) => id)]), [
    ["Today", ["run:today"]],
    ["Yesterday", ["album:tour:2026-11-30", "run:yesterday"]],
  ]);
});

test("the room filter uses record evidence and exposes stable room choices", () => {
  const entries = activityTimeline([
    run("kitchen", "2026-12-01T16:00:00Z", [{ name: "Kitchen", result: "completed" }]),
  ], gallery, dates, now);
  assert.deepEqual(activityRooms(entries, "en"), ["Hall", "Kitchen"]);
  assert.deepEqual(activityRooms(entries, "en", "KITCHEN"), ["Hall", "Kitchen"]);
  assert.deepEqual(activityRooms(entries, "en", "Den"), ["Den", "Hall", "Kitchen"]);
  assert.deepEqual(activityRooms([], "en", "Den"), ["Den"]);
  assert.deepEqual(inRoom(entries, "kitchen").map(({ id }) => id), ["run:kitchen", "album:tour:2026-11-30"]);
  assert.deepEqual(inRoom(entries, null), entries);
  assert.deepEqual(inRoom(entries, "Den"), []);
});

test("records without valid times remain visible without an invented date", () => {
  const entries = activityTimeline([run("unknown", null)], null, dates, now);
  assert.equal(entries[0].dayHeading, "Date not reported");
  assert.equal(groupActivityDays(entries)[0].id, "unknown");
});

test("the year is named only for days of another year", () => {
  const entries = activityTimeline([run("may", "2026-05-05T18:00:00Z"), run("last-year", "2025-12-30T18:00:00Z")], null, dates, now);
  assert.deepEqual(entries.map(({ dayHeading }) => dayHeading), ["Tuesday, May 5", "Tuesday, December 30, 2025"]);
});

test("the week's summary counts dated cleans of the last seven days and the time they took", () => {
  const entries = activityTimeline([
    { ...run("today", "2026-12-01T16:00:00Z"), endedAt: "2026-12-01T16:10:00Z" },
    { ...run("edge", "2026-11-24T17:00:01Z"), endedAt: "2026-11-24T17:20:01Z" },
    { ...run("older", "2026-11-24T17:00:00Z"), endedAt: "2026-11-24T17:30:00Z" },
    { ...run("ahead", "2026-12-01T18:00:00Z"), endedAt: "2026-12-01T18:30:00Z" },
    run("under-way", "2026-12-01T16:50:00Z"), run("undated", null),
  ], gallery, dates, now);
  assert.deepEqual(lastSevenDays(entries, now.getTime()), { cleans: 3, seconds: 1800 });
});

test("Smart Stop history keeps a confirmed target and reads older records without one", () => {
  const base = {
    id: "run", source: "home_assistant", started_at: "2026-12-01T16:00:00Z", ended_at: "2026-12-01T16:10:00Z",
    plan_name: null, outcome: "not_finished", ending: "smart_stop", rooms: [], areas: [], trail: null, thumbnail: null,
  };
  const parsed = parseRunHistory({ entry_id: "entry", map_session_key: null, robot_history: false, runs: [
    { ...base, smart_stop_target: { kind: "area", id: "area-id", name: null } },
    { ...base, id: "legacy" },
    { ...base, id: "malformed", smart_stop_target: { kind: "floor", id: "bad", name: "Unknown" } },
  ] });
  assert.deepEqual(parsed.runs.map(({ smartStopTarget }) => smartStopTarget), [
    { kind: "area", id: "area-id", name: null }, null, null,
  ]);
});

test("run history keeps the start sources it has wording for", () => {
  const base = {
    id: "run", source: "robot", started_at: "2026-12-01T16:00:00Z", ended_at: "2026-12-01T16:10:00Z",
    plan_name: null, outcome: "finished", ending: "finished", rooms: [], areas: [], trail: null, thumbnail: null,
  };
  const parsed = parseRunHistory({ entry_id: "entry", map_session_key: null, robot_history: true, runs: [
    { ...base, started_by: "schedule" },
    { ...base, id: "ours", started_by: "home_assistant" },
    { ...base, id: "atrium", started_by: "atrium" },
    { ...base, id: "legacy" },
    { ...base, id: "managed", source: "home_assistant", ending: "taken_over", taken_over_by: "voice" },
  ] });
  assert.deepEqual(parsed.runs.map(({ startedBy, takenOverBy }) => [startedBy, takenOverBy]), [
    ["schedule", null], ["home_assistant", null], [null, null], [null, null], [null, "voice"],
  ]);
});

test("relative headings use the local calendar across a short daylight-saving day", () => {
  const entries = activityTimeline([
    run("before", "2026-03-08T07:59:00Z"),
    run("start", "2026-03-08T08:00:00Z"),
    run("end", "2026-03-09T06:59:00Z"),
    run("today", "2026-03-09T07:00:00Z"),
    run("unknown", null),
  ], null, { language: "es", timeZone: "America/Los_Angeles" }, new Date("2026-03-09T07:15:00Z"), "Sin fecha");
  assert.deepEqual(entries.slice(0, 3).map(({ dayHeading }) => dayHeading), ["Hoy", "Ayer", "Ayer"]);
  assert.equal(entries[3].dayKey, "2026-03-07");
  assert.equal(entries[4].dayHeading, "Sin fecha");
});

test("only a complete robot target can enable Repeat, independent of the merged timeline", () => {
  const target = { id: "robot-12345678901234567890", ended_at: "2026-12-01T08:30:00Z", rooms: ["Den"] };
  const parse = (value, robot_history = true) =>
    parseRunHistory({ entry_id: "entry", runs: [], robot_history, repeat_target: value }).repeatTarget;
  assert.deepEqual(parse(target), { id: target.id, endedAt: target.ended_at, rooms: ["Den"] });
  assert.equal(parse(target, false), null);
  for (const value of [null, undefined, {}, { ...target, id: "managed" }, { ...target, ended_at: null },
    { ...target, rooms: [] }, { ...target, rooms: ["Den", " "] }, { ...target, rooms: Array(65).fill("Hall") }]) {
    assert.equal(parse(value), null);
  }
});
