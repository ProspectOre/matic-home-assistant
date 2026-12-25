import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.window ??= { addEventListener() {} };
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { get: () => undefined, define() {} };
const { outputFiles } = await build({
  stdin: { contents: 'export { areaActions, selectPrimaryAction } from "./space-shell"; export { createGalleryState } from "../map-studio-v4-review/gallery-state";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { areaActions, selectPrimaryAction, createGalleryState } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const ready = createGalleryState("ready");
const review = (areaOrigin) => ({ ...ready, workflow: "areaReview", areaOrigin,
  areaDraft: { ...ready.areaDraft, id: null, name: "Rug", dirty: true }, areaDraftFloorToken: ready.resources.areas.value.floorToken,
  draw: { ...ready.draw, dirty: true, circles: [{ x: 1, y: 1, radius: 0.3 }] } });
const save = (state, drawOverlayReady = true) => {
  const { primary, tertiary } = areaActions(state, selectPrimaryAction(state), drawOverlayReady);
  const { enabled, reasonKey } = [primary, tertiary].find(({ id }) => id === "save-area");
  return [enabled, reasonKey];
};

test("Save area waits for the map drawing, and for a redraw once the map changed, from Home and Plans", () => {
  for (const origin of ["home", "plans"]) {
    const state = review(origin);
    assert.deepEqual(save(state), [true, undefined], origin);
    assert.deepEqual(save(state, false), [false, "v4_draw_overlay_action_unavailable"], origin);
    assert.deepEqual(save({ ...state, areaDraftFloorToken: "old" }), [false, "v4_area_map_changed"], origin);
  }
});
