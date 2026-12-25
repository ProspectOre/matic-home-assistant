import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { drawTrailArrows, trailArrows } from "./trail-arrows";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { drawTrailArrows, trailArrows } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

const near = (value) => Math.round(value * 1e6) / 1e6;
const PALETTE = { text: [38, 50, 56], plate: [250, 252, 253], forced: false };
const line = (from, to, start, count = 50) => Array.from({ length: count + 1 }, (_, index) =>
  [from[0] + (to[0] - from[0]) * index / count, from[1] + (to[1] - from[1]) * index / count, start + index]);
const state = (segments, patch = {}) => ({ dataMode: "live", workflow: "home", floor: { readOnly: false }, selection: {},
  resources: { entry: { mapSessionKey: "session" } }, trail: { id: "live", mapSessionKey: "session", segments }, ...patch });

/** Each arrowhead's place and the way it points, on a 1,000 px square view at `scale` pixels a metre. */
const drawn = (workspace, scale = 100, palette = PALETTE, project = (x, y) => ({ x: x * scale, y: y * scale })) => {
  const arrows = [];
  let place = null;
  const context = new Proxy({}, {
    get: (target, name) => name in target ? target[name] : (...args) => {
      if (name === "translate") place = args;
      if (name === "rotate") arrows.push([...place.map(near), near(args[0])]);
      if (name === "fill") arrows.at(-1).push(target.fillStyle);
    },
  });
  drawTrailArrows(context, workspace, palette, { width: 1000, height: 1000 }, scale, project);
  return arrows;
};

test("arrows follow travel, oldest first, and stay put when a wider spacing is used", () => {
  const trail = { segments: [line([0, 0], [6, 0], 100), line([6, 2], [2, 2], 400)] };
  const arrows = trailArrows(trail, trail, 0.6);
  const [out, back] = [0, 2].map((y) => arrows.filter(({ from }) => from[1] === y));
  assert.deepEqual(arrows, [...out, ...back]);
  assert.ok(out.length && out.every(({ from, to }) => to[0] > from[0]));
  assert.ok(back.length && back.every(({ from, to }) => to[0] < from[0]), "the later pass goes the other way");
  assert.ok(arrows.every(({ progress }, index) => !index || progress >= arrows[index - 1].progress));
  const places = (step) => trailArrows(trail, trail, step).map(({ from, to }) => `${near((from[0] + to[0]) / 2)},${from[1]}`);
  assert.ok(places(1.2).every((place) => places(0.6).includes(place)));
});

test("a tight turn has no arrow, and neither has a lone point", () => {
  const corner = { segments: [[[0, 0], [0.6, 0], [0.6, 0.6]], [[3, 3]]] };
  assert.deepEqual(trailArrows(corner, corner, 0.6), []);
});

test("arrows keep apart, and clear of the robot and the view's edge", () => {
  const passes = [0, 1, 2, 3].map((row) => line([-2, 1 + row * 0.2], [6, 1 + row * 0.2], 1_000 * row));
  const arrows = drawn(state(passes));
  assert.ok(arrows.length > 5);
  for (const [x, y] of arrows) {
    assert.ok(x >= 0 && Math.hypot(x - 600, y - 160) >= 35);
    assert.equal(arrows.filter(([otherX, otherY]) => Math.hypot(otherX - x, otherY - y) < 44).length, 1);
  }
  assert.ok(arrows.every(([, , turn]) => turn === 0));
});

test("a replay's arrows stop at the robot and take the trail's colours", () => {
  const points = line([0, 1], [8, 1], 0, 400);
  const replay = (trailPoint) => state([points], { workflow: "runs", trailPoint,
    trail: { id: "run-1", mapSessionKey: "session", segments: [points] } });
  const half = drawn(replay(points[200]));
  assert.ok(half.length && half.every(([x]) => x < 400));
  assert.notEqual(half[0][3], half.at(-1)[3]);
  const whole = drawn(replay(null));
  assert.ok(whole.some(([x]) => x > 600));
  assert.ok(half.every(([x, , , fill]) => whole.every((arrow) => arrow[0] !== x || arrow[3] === fill)), "an arrow keeps its colour");
  assert.deepEqual([...new Set(drawn(replay(null), 100, { ...PALETTE, forced: true }).map(([, , , fill]) => fill))], ["rgba(38,50,56,1)"]);
});

test("no arrow disappears while a replay crosses its own path, except beside the robot", () => {
  const rows = Array.from({ length: 12 }, (_, row) => line([1, 1 + row * 0.25], [5, 1 + row * 0.25], row * 100, 40));
  const columns = Array.from({ length: 12 }, (_, column) => line([1 + column * 0.3, 1], [1 + column * 0.3, 4], 2_000 + column * 100, 30));
  const points = [...rows, ...columns].flat();
  const trail = { id: "run-1", mapSessionKey: "session", segments: [points] };
  for (const scale of [40, 70, 120]) {
    let before = [];
    for (let index = 10; index < points.length; index += 5) {
      const point = points[index];
      const arrows = drawn(state([], { workflow: "runs", trail, trailPoint: point }), scale);
      const places = new Set(arrows.map(([x, y]) => `${x},${y}`));
      for (const [x, y] of before) {
        assert.ok(places.has(`${x},${y}`) || Math.hypot(x - point[0] * scale, y - point[1] * scale) < Math.max(22, 0.35 * scale) + 1e-3);
      }
      before = arrows;
    }
    assert.ok(before.length > 4, `${before.length} arrows at ${scale}`);
  }
});

test("arrows stay in view when the trail ends behind the camera", () => {
  const ahead = (x, y) => x > 5 ? null : { x: x * 100, y: y * 100 };
  const arrows = drawn(state([line([0, 1], [8, 1], 0)]), 100, PALETTE, ahead);
  assert.ok(arrows.length > 2 && arrows.every(([x]) => x <= 500));
});

test("no arrows for a trail the map doesn't draw, or one with no points", () => {
  assert.deepEqual(drawn(state([line([0, 1], [8, 1], 0)], { dataMode: "history" })), []);
  assert.deepEqual(drawn(state([])), []);
});
