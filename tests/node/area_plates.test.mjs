import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { areaPlates } from "./area-map";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { areaPlates } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

// Seven pixels a letter; the canvas is a phone's width.
const context = (width) => ({ font: "", canvas: { clientWidth: width }, measureText: (text) => ({ width: [...text].length * 7 }) });
const state = (name, circle) => ({
  workflow: "areas", dataMode: "live", areaFocus: null, areaDraft: {}, draw: {},
  map: { exactPose: false },
  resources: { pose: { value: null }, areas: { value: { areas: [{ id: "a", name, circles: [circle], outline: null, status: "current" }] } } },
});
// Meters are 40 pixels, flat.
const project = (x, y) => ({ x: x * 40, y: y * 40 });

test("a long area name gets a plate no wider than its cap", () => {
  const long = "Around the kitchen island and under the breakfast bar stools";
  const [[left, , right]] = areaPlates(context(390), state(long, { x: 5, y: 5, radius: 0.3 }), project);
  assert.ok(right - left <= 168 + 12, `${right - left}`);
});

test("a plate stays on the canvas when its area sits at either edge", () => {
  for (const x of [0.1, 9.8]) {
    const [[left, , right]] = areaPlates(context(390), state("Sofa rug", { x, y: 5, radius: 0.3 }), project);
    assert.ok(left >= 0 && right <= 390, `${left} ${right}`);
  }
});

test("a short name keeps its own width", () => {
  const [[left, , right]] = areaPlates(context(390), state("Rug", { x: 5, y: 5, radius: 0.3 }), project);
  assert.equal(right - left, 3 * 7 + 12);
});

test("an area panned out of view shows no plate", () => {
  for (const x of [-3, 14]) {
    assert.deepEqual(areaPlates(context(390), state("Sofa rug", { x, y: 5, radius: 0.3 }), project), []);
  }
});
