import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { backingUp, replayPose, thinSegments } from "./trail-path";
      export { extendLiveTrail, parseRunTrail } from "./run-history-data";
      export { WorkspaceStore } from "./state";
      export { createGalleryState } from "../map-studio-v4-review/gallery-state";
    `,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { backingUp, extendLiveTrail, parseRunTrail, replayPose, thinSegments, WorkspaceStore, createGalleryState } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

// The cases run_history.py and trail_path.py are held to (tests/test_trail_path.py).
const fixture = JSON.parse(readFileSync(new URL("../fixtures/trail_path_v1.json", import.meta.url), "utf8"));
globalThis.window ??= globalThis;

for (const { name, poses, segments } of fixture.record) {
  test(`the live trail ${name}, as the server records it`, () => {
    const ready = createGalleryState("ready");
    const key = ready.resources.entry.mapSessionKey;
    const store = new WorkspaceStore({ ...ready, activity: "cleaning", trail: { id: "live", mapSessionKey: key, segments: [[]] } });
    for (const [x, y, observedAt] of poses) {
      extendLiveTrail(store, { ...ready.resources.pose.value, mapSessionKey: key, position: [x, y], observedAt, heading: null });
    }
    assert.deepEqual(store.value.trail.segments, segments);
  });
}

test("keeps the successive poses of a tight circle below the straight sampling distance", () => {
  const ready = createGalleryState("ready");
  const mapSessionKey = ready.resources.entry.mapSessionKey;
  const store = new WorkspaceStore({ ...ready, activity: "cleaning", trail: { id: "live", mapSessionKey, segments: [[]] } });
  for (let index = 0; index <= 16; index += 1) {
    const theta = index * Math.PI / 8;
    const position = [0.12 * Math.cos(theta), 0.12 * Math.sin(theta)];
    const heading = Math.atan2(Math.cos(theta), -Math.sin(theta));
    extendLiveTrail(store, { ...ready.resources.pose.value, mapSessionKey, position, observedAt: 1_800_000_000 + index / 5, heading });
  }
  const [loop] = store.value.trail.segments;
  assert.equal(loop.length, 17);
  assert.deepEqual(loop[0].slice(0, 2), [0.12, 0]);
  assert.deepEqual(loop[4].slice(0, 2), [0, 0.12]);
  assert.deepEqual(loop[8].slice(0, 2), [-0.12, 0]);
  assert.ok(loop.slice(1).every((point, index) => !backingUp(loop[index], point)));
});

test("heading metadata keeps legacy points readable and supports backing only with two agreeing poses", () => {
  const seen = 1_800_000_000;
  const old = { trail: "live", map_session_key: "map", segments: [[[0.10, 0, seen], [0.05, 0, seen + 1]], [[1, 1]]] };
  assert.deepEqual(parseRunTrail(old).segments, old.segments);
  const [backing, lone] = parseRunTrail({ ...old, headings: [[0, 0], [null]] }).segments;
  assert.deepEqual(backing[0], [0.10, 0, seen, 0]);
  assert.deepEqual(lone, [[1, 1]]);
  assert.equal(backingUp(...backing), true);
  assert.equal(backingUp(backing[0], [0.05, 0, seen + 1, Math.PI]), false, "turning is not backing");
  assert.equal(backingUp(backing[0], [0.05, 0, seen + 3, 0]), false, "sparse readings do not support backing");
  assert.equal(backingUp(backing[0], [0.05, 0, seen + 1]), false, "missing heading is unknown");
  assert.equal(backingUp(backing[0], [0.10, 0, seen + 1, 0]), false, "standing still is not backing");
  const [westbound] = parseRunTrail({ ...old, headings: [[-3.1416, 3.1416], [null]] }).segments;
  assert.deepEqual(westbound.map((point) => point[3]), [-3.1416, 3.1416]);
  assert.equal(backingUp(...westbound), false, "rounding at the half turn preserves a westbound heading");
  assert.deepEqual(parseRunTrail({ ...old, headings: [[0], [8]] }).segments, old.segments);
});

test("thinning keeps the samples needed to see a short backward movement", () => {
  const seen = 1_800_000_000;
  const path = [0.0, 0.7, 1.0, 0.85, 0.8, 0.91, 1.1].map((x, index) => [x, 0, seen + index, 0]);
  const [retained] = thinSegments([path], 5);
  assert.deepEqual(retained, [path[0], path[2], path[3], path[4], path.at(-1)]);
  assert.equal(backingUp(retained[1], retained[2]), true);
  assert.equal(backingUp(retained[2], retained[3]), true);
});

for (const { name, limit, segments, kept } of fixture.thin) {
  test(`thinning: ${name}, as the server thins`, () => {
    assert.deepEqual(thinSegments(segments, limit), kept);
  });
}

test("a replay puts the robot at its point, facing as recorded or the way it drove", () => {
  const trail = { id: "past", mapSessionKey: "session", segments: [[[1, 1, 1, 2], [2, 1, 2], [2, 3, 3, 0.5]], [], [[5, 5]]] };
  const [[first, second, third], , [lone]] = trail.segments;
  const pose = (x, y, heading) => ({ position: [x, y], heading, replay: true });
  assert.deepEqual(replayPose(trail, first), pose(1, 1, 2));
  assert.deepEqual(replayPose(trail, second), pose(2, 1, 0), "no heading: the way it came");
  assert.deepEqual(replayPose(trail, third), pose(2, 3, 0.5));
  assert.deepEqual(replayPose(trail, lone), pose(5, 5, null), "a lone point has no direction");
  assert.deepEqual(replayPose(trail, null), pose(5, 5, null), "without a point it is at the end");
  const bare = { ...trail, segments: [[[1, 1], [1, 2]]] };
  assert.deepEqual(replayPose(bare, bare.segments[0][0]), pose(1, 1, Math.PI / 2), "at the start, the way it leaves");
  assert.equal(replayPose({ ...trail, segments: [[]] }, null), null);
});
