import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export { mapOffsets, statusCopy, shouldToast } from "./shell-presentation"; export { createGalleryState } from "../map-studio-v4-review/gallery-state";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { mapOffsets, statusCopy, shouldToast, createGalleryState } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

test("ordinary status updates skip unrelated robot alerts and mapping translations", () => {
  const state = createGalleryState("ready");
  const keys = [];
  const localize = key => { keys.push(key); return key; };
  const normal = statusCopy(state);
  assert.deepEqual(statusCopy(state, localize), normal);
  assert.ok(keys.length);
  assert.ok(!keys.some(key => /v4_(?:bag_|lid_|exploring|labeling_rooms|clearing_map)/.test(key)));
  assert.deepEqual(statusCopy({ ...state, mapping: "constructor" }), normal);
});

test("comparison status is read-only and connectivity gates retain priority", () => {
  const ready = createGalleryState("ready");
  const comparing = { ...ready, comparisonActive: true };
  assert.equal(statusCopy(comparing).title, "Comparing saved maps");
  assert.match(statusCopy(comparing).detail, /Read-only comparison/);

  const locating = { ...comparing, comparisonActive: false, coherence: "verifying" };
  assert.equal(statusCopy(locating).title, "Locating");

  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, connected: false } }).title, "Reconnecting to Home Assistant");
  // The household view shows a user who is not an administrator the same robot status.
  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, administrator: false } }).title, "Comparing saved maps");
  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, robotConnected: false } }).title, "Robot offline");
  assert.equal(statusCopy({ ...comparing, activity: "problem" }).title, "Robot needs help");
  assert.equal(statusCopy({ ...comparing, command: "settling" }).title, "Stopping");
  // The backend's Stop fence outlasts the drive home, so the robot's own report decides the title.
  const fenced = { ...comparing, resources: { ...comparing.resources, entry: { ...comparing.resources.entry, stopSettlePending: true } } };
  for (const [activity, title] of [["cleaning", "Stopping"], ["paused", "Stopping"], ["idle", "Returning to the dock"],
    ["returning", "Returning to the dock"], ["docked", "Comparing saved maps"]]) {
    assert.equal(statusCopy({ ...fenced, activity }).title, title, activity);
    assert.equal(statusCopy({ ...fenced, activity, command: "settling" }).title, activity === "idle" ? title : "Stopping", activity);
  }
  assert.deepEqual(statusCopy({ ...comparing, smartStop: { phase: "returning_to_dock", kind: "room", target: null } }), { title: "Returning to the dock", detail: "Smart Stop" });
});


test("comparison keeps current robot work visible", () => {
  const ready = createGalleryState("ready");
  for (const dataMode of ["live", "history"]) {
    const comparing = { ...ready, dataMode, comparisonActive: true, coherence: "verifying" };
    for (const [activity, title] of [["starting", "Starting"], ["cleaning", "Cleaning"], ["paused", "Paused"],
      ["returning", "Returning to the dock"], ["recharging", "Charging to resume"]]) {
      assert.equal(statusCopy({ ...comparing, activity }).title, title, `${dataMode} ${activity}`);
    }
    for (const activity of ["idle", "docked", "unknown"]) {
      const active = { ...comparing, activity, resources: { ...comparing.resources, entry: {
        ...comparing.resources.entry, nativeSessionActive: true,
      } } };
      assert.equal(statusCopy(active).title, "Run in progress", `${dataMode} ${activity}`);
    }
    for (const activity of ["idle", "docked", "unknown"]) {
      assert.equal(statusCopy({ ...comparing, activity, command: "starting" }).title, "Starting");
    }
    assert.equal(statusCopy({ ...comparing, activity: "idle" }).title, "Comparing saved maps");
  }
});

test("a photo check reads the same on every drive, and gives way to trouble and to a Stop", () => {
  const checking = { ...createGalleryState("ready"), goingTo: "photo" };
  for (const activity of ["returning", "idle", "docked"]) assert.equal(statusCopy({ ...checking, activity }).title, "Taking photos", activity);
  assert.equal(statusCopy({ ...checking, activity: "problem" }).title, "Robot needs help");
  assert.equal(statusCopy({ ...checking, host: { ...checking.host, robotConnected: false } }).title, "Robot offline");
  assert.equal(statusCopy({ ...checking, command: "settling" }).title, "Stopping");
});

test("shouldToast skips a notice that repeats the status line", () => {
  const status = { title: "Robot offline", detail: "Reconnect it to clean." };
  const notice = (tone, fallback) => ({ tone, key: "v4_notice_sample", fallback });
  // The shell passes the notice's translated text; untranslated, that is its fallback.
  const toasts = (tone, fallback, slotVisible, text = fallback) => shouldToast(notice(tone, fallback), status, slotVisible, text);
  assert.equal(toasts("success", "Plan saved", true), true);
  assert.equal(toasts("success", "Plan saved", false), true);
  assert.equal(toasts("error", "Save failed", true), true);
  assert.equal(toasts("error", "Save failed", false), true);
  // slotVisible is the third argument: false means the inline slot is hidden.
  assert.equal(toasts("info", "Robot offline", false), false);
  assert.equal(toasts("warning", "Reconnect it to clean.", false), false);
  assert.equal(toasts("warning", "Plan changed", true), false);
  assert.equal(toasts("warning", "Plan changed", false), true);
  assert.equal(toasts("info", "Plan changed", false), true);
  assert.equal(toasts("info", "Plan changed", true), false);
  assert.equal(toasts("warning", "Plan changed", false, "Plan geändert"), true);
  assert.equal(toasts("warning", "Plan changed", false, "Robot offline"), false);
});

test("mapOffsets lifts the toast above the sheet, the Draw dock or the Full map pill", () => {
  const pill = "calc(var(--ms-control-lg) + 3 * var(--ms-space-3))";
  const abovePill = (extra) => `--ms-toast-offset:calc(var(--ms-control-lg) + 3 * var(--ms-space-3) + max(var(--ms-space-3), var(--ms-safe-bottom)) + ${extra})`;
  const aboveControls = "--ms-toast-offset:calc(5.25rem + var(--ms-safe-bottom))";
  // fullMap, narrow, draw, sheet height
  assert.deepEqual(mapOffsets(false, true, false, 240), ["--map-sheet-offset:240px", "--ms-toast-offset:calc(240px + var(--ms-space-2))"]);
  assert.deepEqual(mapOffsets(false, false, false, 240), ["--map-sheet-offset:0px", aboveControls]);
  assert.deepEqual(mapOffsets(false, false, true, 240), ["--map-sheet-offset:0px", aboveControls]);
  assert.deepEqual(mapOffsets(true, true, true, 240), [`--map-sheet-offset:${pill}`, abovePill("52px")]);
  assert.deepEqual(mapOffsets(true, false, true, 240), [`--map-sheet-offset:${pill}`, abovePill("5.25rem")]);
  assert.deepEqual(mapOffsets(true, false, false, 240), [`--map-sheet-offset:${pill}`, abovePill("0px")]);
});

test("an unconfirmed command says why the buttons wait during a Smart Stop and an alert", () => {
  const ready = createGalleryState("ready");
  const held = { ...ready, command: "failed", unconfirmedStart: true, holdReason: "failed" };
  const reload = "Reload the page to try again.";
  const smartStop = { phase: "finishing_room", kind: "room", target: "Kitchen" };
  for (const activity of ["cleaning", "paused"]) {
    const stopping = { ...held, activity, smartStop };
    assert.equal(statusCopy(stopping).detail, reload, activity);
    assert.equal(statusCopy(stopping).title, statusCopy({ ...stopping, unconfirmedStart: false }).title);
  }
  assert.deepEqual(statusCopy({ ...held, activity: "paused", robotAlert: "bag_full" }), { title: "Bag is full", detail: reload });
  // A stopped robot is not asked until someone fixes it, so the fix stays.
  assert.deepEqual(statusCopy({ ...held, activity: "problem", robotAlert: "bag_full" }), { title: "Bag is full", detail: "Replace the bag and close the lid." });
});
