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

test("comparison status is read-only and authorization/connectivity gates retain priority", () => {
  const ready = createGalleryState("ready");
  const comparing = { ...ready, comparisonActive: true };
  assert.equal(statusCopy(comparing).title, "Comparing saved maps");
  assert.match(statusCopy(comparing).detail, /Read-only comparison/);

  const locating = { ...comparing, comparisonActive: false, coherence: "verifying" };
  assert.equal(statusCopy(locating).title, "Locating");

  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, connected: false } }).title, "Reconnecting");
  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, administrator: false } }).title, "Access required");
  assert.equal(statusCopy({ ...comparing, host: { ...comparing.host, robotConnected: false } }).title, "Robot offline");
  assert.equal(statusCopy({ ...comparing, activity: "problem" }).title, "Needs attention");
  assert.equal(statusCopy({ ...comparing, command: "settling" }).title, "Stopping");
  assert.equal(statusCopy({ ...comparing, resources: { ...comparing.resources, entry: { ...comparing.resources.entry, stopSettlePending: true } } }).title, "Stopping");
  assert.equal(statusCopy({ ...comparing, smartStop: { phase: "returning_to_dock", kind: "room", target: null } }).title, "Smart Stop");
});


test("comparison keeps current robot work visible", () => {
  const ready = createGalleryState("ready");
  for (const dataMode of ["live", "history"]) {
    const comparing = { ...ready, dataMode, comparisonActive: true, coherence: "verifying" };
    for (const [activity, title] of [["starting", "Starting"], ["cleaning", "Cleaning"], ["paused", "Paused"],
      ["returning", "Returning"], ["recharging", "Charging to resume"]]) {
      const actual = statusCopy({ ...comparing, activity });
      assert.equal(actual.title, title, `${dataMode} ${activity}`);
      assert.equal(actual.notable, true, `${dataMode} ${activity}`);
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

test("shouldToast skips a notice that repeats the status line", () => {
  const status = { title: "Robot offline", detail: "Reconnect it to clean.", icon: "", notable: true };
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

test("mapOffsets lifts the toast above the sheet, the Draw dock or the Full map HUD", () => {
  const hud = "calc(var(--ms-control-lg) + 3 * var(--ms-space-3))";
  const aboveHud = (extra) => `--ms-toast-offset:calc(var(--ms-control-lg) + 3 * var(--ms-space-3) + max(var(--ms-space-3), var(--ms-safe-bottom)) + ${extra})`;
  // fullMap, narrow, draw, sheet height
  assert.deepEqual(mapOffsets(false, true, false, 240), ["--map-sheet-offset:240px", "--ms-toast-offset:calc(240px + var(--ms-space-2))"]);
  assert.deepEqual(mapOffsets(false, false, false, 240), ["--map-sheet-offset:0px", "--ms-toast-offset:4.75rem"]);
  assert.deepEqual(mapOffsets(false, false, true, 240), ["--map-sheet-offset:0px", "--ms-toast-offset:5.25rem"]);
  assert.deepEqual(mapOffsets(true, true, true, 240), [`--map-sheet-offset:${hud}`, aboveHud("52px")]);
  assert.deepEqual(mapOffsets(true, false, true, 240), [`--map-sheet-offset:${hud}`, aboveHud("5.25rem")]);
  assert.deepEqual(mapOffsets(true, false, false, 240), [`--map-sheet-offset:${hud}`, aboveHud("0px")]);
});
