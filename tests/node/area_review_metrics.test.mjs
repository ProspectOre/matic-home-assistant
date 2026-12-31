import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../frontend/map-studio-v4/area-review-metrics.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { circleUnionArea, roomsTouchedByCircles } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);
const circle = (x, y = 0, radius = 1) => Object.freeze({ x, y, radius });

test("an unchanged 512-circle drawing needs no second area pass", () => {
  const circles = Object.freeze(Array.from({ length: 512 }, (_, index) => circle(2 * index)));
  let reads = 0;
  const drawing = new Proxy(circles, { get(target, key) { reads++; return target[key]; } });
  assert.ok(Math.abs(circleUnionArea(drawing) - 512 * Math.PI) < 1e-8);
  reads = 0;
  circleUnionArea(drawing);
  assert.equal(reads, 0);
});

test("overlapping, contained, coincident and tangent circles count each part once", () => {
  const same = circle(0);
  const stroke = [same, circle(0), circle(0.5, 0, 0.25)];
  assert.equal(circleUnionArea(stroke), Math.PI);
  assert.equal(circleUnionArea([...stroke, circle(2)]), 2 * Math.PI);
  const overlapped = [...stroke, circle(1)];
  const lens = 2 * Math.PI / 3 - Math.sqrt(3) / 2;
  assert.ok(Math.abs(circleUnionArea(overlapped) - (2 * Math.PI - lens)) < 1e-10);
  assert.equal(circleUnionArea([]), 0);
});

test("coverage follows the current floor, room names and drawing even after undo", () => {
  const room = { roomId: "one", name: "Den", boundary: [[1, -1], [3, -1], [3, 1], [1, 1]] };
  const rooms = [room, { ...room, roomId: "bad", boundary: [[0, 0], [1, 0]] }];
  const original = [circle(0)];
  const touched = roomsTouchedByCircles(original, rooms);
  assert.deepEqual(touched, [room]);
  assert.equal(roomsTouchedByCircles(original, rooms), touched);
  assert.deepEqual(roomsTouchedByCircles([circle(-0.01)], rooms), []);
  const renamed = [{ ...room, name: "Study" }];
  assert.deepEqual(roomsTouchedByCircles(original, renamed), renamed);
  const otherFloor = [{ ...room, boundary: [[5, 1], [7, 1], [7, 3], [5, 3]] }];
  assert.deepEqual(roomsTouchedByCircles(original, otherFloor), []);
  assert.equal(roomsTouchedByCircles(original, rooms), touched);
});
