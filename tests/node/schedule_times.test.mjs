import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["frontend/map-studio-v4/schedule-times.ts"], bundle: true, write: false, format: "esm" });
const { nextRun, nextText, otherZone, timeParts, whenText } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const t = (_key, fallback, values = {}) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), fallback);
const plain = (text) => text.replace(/\s/gu, " ");
const dates = { language: "en", timeZone: "America/Los_Angeles" };
// A Friday, 8:30 AM in Los Angeles.
const now = new Date("2026-12-25T16:30:00Z");
const run = (weekdays, minute, timezone = dates.timeZone) => ({ weekdays, minute, timezone });
const next = (...runs) => {
  const found = nextRun(runs, dates, now);
  return found && plain(nextText(t, found.run, found.days, dates, now));
};

test("the next run is the soonest one that hasn't started", () => {
  assert.equal(next(), null);
  assert.equal(next(run(["friday"], 511), run(["friday"], 900)), "Today at 8:31 AM");
  assert.equal(next(run(["friday"], 510), run(["sunday"], 0), run(["saturday"], 1_439)), "Tomorrow at 11:59 PM");
  assert.equal(next(run(["monday", "thursday"], 540)), "Monday at 9:00 AM");
  // Started a minute ago: a week from now has the same weekday, so it is dated.
  assert.equal(next(run(["friday"], 510)), "Friday, Jan 1 at 8:30 AM");
  assert.equal(next(run(["friday"], null)), null);
  // A zone this browser doesn't know still gets a date.
  const unknown = { language: "en", timeZone: "Not/A_Zone" };
  assert.match(plain(nextText(t, run(["friday"], 0, "Not/A_Zone"), 7, unknown, now)), /^Friday, Jan 1 at 12:00 AM/u);
});

test("each schedule runs on its own time zone's clock", () => {
  // It is already Saturday, 1:30 AM in Tokyo.
  assert.equal(next(run(["saturday"], 120, "Asia/Tokyo"), run(["friday"], 600)), "Today at 2:00 AM (Asia/Tokyo)");
});

test("a time zone is named only when its clock differs", () => {
  assert.equal(otherZone("US/Pacific", dates, now), null);
  assert.equal(otherZone(null, dates, now), null);
  // The same clock in winter, not in summer.
  assert.equal(otherZone("America/Phoenix", { language: "en", timeZone: "America/Denver" }, now), "America/Phoenix");
  assert.equal(otherZone("Not/A_Zone", dates, now), "Not/A_Zone");
  // Home Assistant shows the browser's own time zone unless told otherwise.
  assert.equal(otherZone(Intl.DateTimeFormat().resolvedOptions().timeZone, { language: "en" }, now), null);
});

test("days read as a person would say them", () => {
  const week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const when = (days, language = "en") => plain(whenText(t, run(days, 540), { ...dates, language }));
  assert.equal(when(week), "Every day at 9:00 AM");
  assert.equal(when(week.slice(0, 5)), "Weekdays at 9:00 AM");
  assert.equal(when(week.slice(5)), "Weekends at 9:00 AM");
  assert.equal(when(["tuesday"]), "Tuesday at 9:00 AM");
  assert.equal(when(["tuesday", "thursday"]), "Tue and Thu at 9:00 AM");
  assert.deepEqual(timeParts("en", 1_110), ["6:30", "PM"]);
  assert.deepEqual(timeParts("fr", 1_110), ["18:30", ""]);
});
