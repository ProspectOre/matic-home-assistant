import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { brushStroke } from "./draw-overlays";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { brushStroke } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const at = (x) => ({ x, y: 1 });
const circle = (x) => Object.freeze({ ...at(x), radius: 0.25 });

test("painting and erasing keep the draft on a miss and preserve undo snapshots on a change", () => {
  const saved = Object.freeze([circle(0), circle(1), circle(2), circle(3)]);
  assert.equal(brushStroke(saved, at(0), at(0.01), 0.25, false), saved);
  assert.equal(brushStroke(saved, at(0), at(4), 0.25, true), saved);
  const erased = brushStroke(saved, at(0), at(1.5), 0.25, true);
  assert.deepEqual(erased, [saved[0], saved[3]]);
  assert.equal(erased[1], saved[3]);
  const painted = brushStroke(erased, at(1.12501), at(1.12501), 0.249, false);
  assert.deepEqual(painted, [...erased, circle(1.125)]);
  assert.equal(brushStroke(painted, at(1.125), at(1.125), 0.25, false), painted);
  assert.equal(erased.length, 2);
});

test("a drag samples the whole path, stays within the circle limit and avoids duplicate endpoints", () => {
  const initial = Object.freeze([circle(0)]);
  const stroke = brushStroke(initial, at(0), at(0.5), 0.25, false);
  assert.deepEqual(stroke, [0, 0.125, 0.25, 0.375, 0.5].map(circle));
  const full = brushStroke(stroke, at(0.5), at(80), 0.25, false);
  assert.equal(full.length, 512);
  assert.equal(brushStroke(full, at(81), at(82), 0.25, false), full);
  assert.equal(brushStroke(full, at(0), at(90), 0.25, true), full);
  assert.ok(brushStroke(full, at(0), at(0), 0.25, true).length < full.length);
});
