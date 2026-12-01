import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `export { linkIntents, parseSpaceLink } from "./space-link";`,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { linkIntents, parseSpaceLink } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

test("parseSpaceLink accepts the four forms and ignores the stage hash", () => {
  assert.deepEqual(parseSpaceLink("#home"), { kind: "home" });
  assert.deepEqual(parseSpaceLink("#plans"), { kind: "plans", planId: null });
  assert.deepEqual(parseSpaceLink("#plans/daily"), { kind: "plans", planId: "daily" });
  assert.deepEqual(parseSpaceLink("#activity"), { kind: "activity", runId: null });
  assert.deepEqual(parseSpaceLink("#activity/run-7"), { kind: "activity", runId: "run-7" });
  assert.deepEqual(parseSpaceLink("#room/room_c1d79365ea288b25"), { kind: "room", roomId: "room_c1d79365ea288b25" });
  // Ids are URI-decoded.
  assert.deepEqual(parseSpaceLink("#plans/Week%20end%2F2"), { kind: "plans", planId: "Week end/2" });
  assert.deepEqual(parseSpaceLink("#room/K%C3%BCche"), { kind: "room", roomId: "Küche" });

  for (const hash of [
    "", "#", "#w=390&h=844&step=3", "#plans/", "#activity/", "#room/", "#room", "#home/x", "#home/",
    "#settings", "#Plans", "#plan/daily", "#runs/run-7", "home", "plans/daily", "#plans/%E0%A4%A",
  ]) {
    assert.equal(parseSpaceLink(hash), null, hash);
  }
});

test("linkIntents opens the space, then the plan or run it names", () => {
  assert.deepEqual(linkIntents({ kind: "home" }), [{ type: "open-space", space: "home" }]);
  assert.deepEqual(linkIntents({ kind: "plans", planId: null }), [{ type: "open-space", space: "plans" }]);
  assert.deepEqual(linkIntents({ kind: "plans", planId: "daily" }),
    [{ type: "open-space", space: "plans" }, { type: "select-plan", planId: "daily" }]);
  assert.deepEqual(linkIntents({ kind: "activity", runId: null }), [{ type: "open-space", space: "activity" }]);
  assert.deepEqual(linkIntents({ kind: "activity", runId: "run-7" }),
    [{ type: "open-space", space: "activity" }, { type: "open-run", runId: "run-7" }]);
  // The room's card is the map's (inspectRoom), after Home opens.
  assert.deepEqual(linkIntents({ kind: "room", roomId: "room_c1d79365ea288b25" }), [{ type: "open-space", space: "home" }]);
});
