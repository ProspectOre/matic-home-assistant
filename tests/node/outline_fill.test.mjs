import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.window ??= { addEventListener() {} };
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { get: () => undefined, define() {} };
const { outputFiles } = await build({
  stdin: { contents: 'export { insideOutline, outlineCircles } from "./outline-editor"; export { inOnePiece } from "./zone-draw"; export * from "./area-outline";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const geometry = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
const { edgeDistance, inOnePiece, insideOutline, outlineCircles } = geometry;

const points = (...pairs) => pairs.map(([x, y]) => ({ x, y }));
const fill = (outline) => outlineCircles(geometry, { closed: true, points: outline }, () => true);
const turned = (outline, angle) => outline.map(({ x, y }) => ({
  x: 3 + x * Math.cos(angle) - y * Math.sin(angle), y: -2 + x * Math.sin(angle) + y * Math.cos(angle) }));
const arms = (length, width) => points([0, 0], [length, 0], [length, width], [width, width], [width, length], [0, length]);
const strip = (length, width) => points([0, 0], [length, 0], [length, width], [0, width]);

const CELL = 0.015;
/** The circles on the robot's grid: how many parts and holes, and how far floor left out lies from the edge. */
const traced = (outline, circles) => {
  const at = (values) => [Math.floor(Math.min(...values) / CELL) - 2, Math.ceil(Math.max(...values) / CELL) + 2];
  const [left, right] = at(outline.map(({ x }) => x)), [low, high] = at(outline.map(({ y }) => y));
  const columns = right - left, rows = high - low;
  const filled = new Uint8Array(columns * rows);
  const centre = (column, row) => ({ x: (left + column + .5) * CELL, y: (low + row + .5) * CELL });
  for (const { x, y, radius } of circles) {
    const span = (value, from, count) => [Math.max(0, Math.floor((value - radius) / CELL) - from), Math.min(count - 1, Math.ceil((value + radius) / CELL) - from)];
    const [firstColumn, lastColumn] = span(x, left, columns), [firstRow, lastRow] = span(y, low, rows);
    for (let row = firstRow; row <= lastRow; row++) for (let column = firstColumn; column <= lastColumn; column++) {
      const p = centre(column, row);
      if (Math.hypot(p.x - x, p.y - y) <= radius) filled[row * columns + column] = 1;
    }
  }
  const parts = (value) => {
    const seen = new Uint8Array(filled.length);
    let count = 0;
    for (let start = 0; start < filled.length; start++) {
      if (filled[start] !== value || seen[start]) continue;
      count++;
      seen[start] = 1;
      for (const waiting = [start]; waiting.length;) {
        const cell = waiting.pop(), column = cell % columns;
        for (const [next, inside] of [[cell - 1, column > 0], [cell + 1, column < columns - 1], [cell - columns, true], [cell + columns, true]]) {
          if (inside && filled[next] === value && !seen[next]) { seen[next] = 1; waiting.push(next); }
        }
      }
    }
    return count;
  };
  let gap = 0;
  for (let cell = 0; cell < filled.length; cell++) {
    const p = centre(cell % columns, Math.floor(cell / columns));
    if (filled[cell] || !insideOutline(p, outline)) continue;
    gap = Math.max(gap, Math.min(...outline.map((a, i) => edgeDistance(p, a, outline[(i + 1) % outline.length]))));
  }
  return { parts: parts(1), holes: parts(0) - 1, gap };
};

for (const [name, outline] of [
  ...[[4, .2], [5, .25], [6, .3], [8, .2], [8, .5]].flatMap(([length, width]) =>
    [0, .4, Math.PI / 4].map((angle) => [`two ${length} m arms ${width} m wide, turned ${angle.toFixed(1)}`, turned(arms(length, width), angle)])),
  ...[[3, .2], [8, .3], [8, .2], [15, .2]].flatMap(([length, width]) =>
    [0, .64, Math.PI / 4].map((angle) => [`a ${length} m strip ${width} m wide, turned ${angle.toFixed(1)}`, turned(strip(length, width), angle)])),
  ["a big room with a narrow arm", points([0, 0], [5, 0], [5, 2], [9, 2], [9, 2.2], [5, 2.2], [5, 5], [0, 5])],
  ["a triangle", points([0, 0], [3, .5], [1, 2.5])],
  ["a small square", strip(.4, .4)],
]) {
  test(`${name} is filled as one zone without holes`, () => {
    const circles = fill(outline);
    assert.ok(circles.length > 0 && circles.length <= 512, `${circles.length} circles`);
    assert.ok(circles.every((circle) => insideOutline(circle, outline)
      && outline.every((a, i) => edgeDistance(circle, a, outline[(i + 1) % outline.length]) >= circle.radius)));
    assert.ok(inOnePiece(circles));
    const { parts, holes, gap } = traced(outline, circles);
    assert.deepEqual({ parts, holes }, { parts: 1, holes: 0 });
    assert.ok(gap < .06, `${gap.toFixed(3)} m from the edge is left out, with ${circles.length} circles`);
  });
}

test("a shape too long and narrow for the robot's circles is not filled in part", () => {
  assert.deepEqual(fill(strip(60, .15)), []);
});

test("parts that only touch or lie apart are not one piece", () => {
  const circle = (x, radius = .3) => ({ x, y: 0, radius });
  assert.equal(inOnePiece([circle(0)]), true);
  assert.equal(inOnePiece([circle(0), circle(1), circle(.5)]), true);
  assert.equal(inOnePiece([circle(0), circle(.6)]), false);
  assert.equal(inOnePiece([circle(0), circle(1)]), false);
});

test("filling stays quick for a long outline", () => {
  const start = performance.now();
  fill(turned(arms(12, .3), .5));
  assert.ok(performance.now() - start < 1_000);
});
