import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const source = buildSync({
  entryPoints: ["frontend/map-studio-v4/schedule-times.ts"],
  bundle: true, platform: "node", format: "cjs", write: false,
}).outputFiles[0].text;
const module = { exports: {} };
runInNewContext(source, { module, exports: module.exports, require: createRequire(import.meta.url), Intl, Date });
test("compares actual instants across the spring clock change", () => {
  const ny = { weekdays: ["sunday"], minute: 195, timezone: "America/New_York" };
  const utc = { weekdays: ["sunday"], minute: 450, timezone: "UTC" };
  assert.equal(module.exports.nextRun([ny, utc], undefined, new Date("2026-03-08T05:30:00Z")).run, ny);
});

test("moves a missing local minute forward and uses the first repeated minute", () => {
  const missing = { weekdays: ["sunday"], minute: 150, timezone: "America/New_York" };
  const utc = { weekdays: ["sunday"], minute: 435, timezone: "UTC" };
  assert.equal(module.exports.nextRun([missing, utc], undefined, new Date("2026-03-08T05:30:00Z")).run, utc);
  const repeated = { weekdays: ["sunday"], minute: 90, timezone: "America/New_York" };
  const later = { weekdays: ["sunday"], minute: 390, timezone: "UTC" };
  assert.equal(module.exports.nextRun([repeated, later], undefined, new Date("2026-11-01T06:15:00Z")).run, later);
  assert.equal(module.exports.nextRun([repeated], undefined, new Date("2026-11-01T06:15:00Z")).days, 7);
});
