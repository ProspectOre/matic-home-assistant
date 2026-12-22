import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { drawRoomNames } from "./renderer-layers"; export { createGalleryState } from "../map-studio-v4-review/gallery-state";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { drawRoomNames, createGalleryState } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

// Floating controls are found in the canvas's shadow root.
globalThis.ShadowRoot ??= class ShadowRoot {};
const PALETTE = { accent: [6, 120, 206], onAccent: [255, 255, 255], text: [38, 50, 56], quiet: [75, 92, 105],
  plate: [250, 252, 253], roomFill: [231, 238, 242], forced: false };
const BOUNDS = { width: 800, height: 600 };
const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });

/** A 2D context that records each name plate as [left, top, width]. */
const context = (floating = []) => {
  const plates = [];
  const root = Object.assign(new globalThis.ShadowRoot(), { querySelectorAll: () => floating.map((rect) => ({ getBoundingClientRect: () => rect })) });
  const canvas = { getRootNode: () => root, getBoundingClientRect: () => box(0, 0, BOUNDS.width, BOUNDS.height) };
  const ignore = () => {};
  return {
    plates, canvas, measureText: (text) => ({ width: text.length * 7 }),
    fillRect: (left, top, width) => plates.push([left, top, width]),
    beginPath: ignore, moveTo: ignore, lineTo: ignore, stroke: ignore, fill: ignore, roundRect: ignore, fillText: ignore,
  };
};
const room = (id, name, x, y) => ({ id, name, center: [x, y], boundary: [] });
// Screen pixels equal map cells and map metres, so positions read directly.
const identity = (x, y) => ({ x, y });
const clear = ([left, top, width], [x0, y0, x1, y1]) => left >= x1 || left + width <= x0 || top >= y1 || top + 20 <= y0;

const layout = ({ rooms, state, bounds = BOUNDS, floating = [], circles = [], previous = new Map(), unplacedFresh = new Set() }) => {
  const ctx = context(floating);
  const result = drawRoomNames(ctx, rooms, PALETTE, bounds, state, new Set(), previous, identity, circles, identity, unplacedFresh);
  return { plates: ctx.plates, result };
};
const home = (patch = {}) => ({ ...createGalleryState("ready"), followMode: "off", ...patch });

test("a name plate placed afresh keeps clear of the robot", () => {
  const state = home();
  const robot = { ...state.resources.pose.value, position: [400, 300] };
  const posed = { ...state, map: { ...state.map, exactPose: true }, resources: { ...state.resources, pose: { ...state.resources.pose, value: robot } } };
  const { plates } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300)], state: posed });
  assert.equal(plates.length, 1);
  assert.ok(clear(plates[0], [391, 291, 409, 309]), `plate ${plates[0]} covers the robot`);
});

test("a name plate keeps clear of the controls floating over the map", () => {
  const controls = box(330, 280, 470, 330);
  const { plates } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300)], state: home(), floating: [controls] });
  assert.equal(plates.length, 1);
  assert.ok(clear(plates[0], [330, 280, 470, 330]), `plate ${plates[0]} covers a control`);
});

test("a name plate keeps clear of the area being drawn", () => {
  const circles = [{ x: 400, y: 300, radius: 40 }];
  const { plates } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300)], state: home({ workflow: "draw" }), circles });
  assert.equal(plates.length, 1);
  // The circle blocks the 16 px cells under its bounding square.
  assert.ok(clear(plates[0], [352, 256, 448, 352]), `plate ${plates[0]} covers the drawn area`);
});

test("a name the drawn area blocks everywhere is left out without a repack", () => {
  const circles = [{ x: 400, y: 300, radius: 1000 }];
  const previous = new Map([["office", [0, 0]]]);
  const { plates, result } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300), room("office", "Office", 100, 100)],
    state: home({ workflow: "draw" }), circles, previous });
  assert.deepEqual([plates.length, result.retryWithoutHistory], [0, false]);
});

test("a shallow map with no room for an ordered room's name keeps its number", () => {
  const state = createGalleryState("plan-saved-ordered");
  const [first] = state.planDraft.rooms;
  const name = "A very long room name that cannot fit";
  // The whole name is wider than the map; the order number fits.
  const shallow = { width: 120, height: 60 };
  const { plates } = layout({ rooms: [room(first.roomId, name, 60, 30)], state: { ...state, followMode: "off" }, bounds: shallow });
  assert.equal(plates.length, 1);
  assert.ok(plates[0][2] < 40, `plate ${plates[0]} is wider than a number`);
});

test("a name plate moved off a cached spot keeps clear of the robot", () => {
  const state = home();
  const robot = { ...state.resources.pose.value, position: [400, 300] };
  const posed = { ...state, map: { ...state.map, exactPose: true }, resources: { ...state.resources, pose: { ...state.resources.pose, value: robot } } };
  // Pantry's cached spot is Kitchen's plate, so it searches afresh.
  const kitchen = layout({ rooms: [room("kitchen", "Kitchen", 400, 300)], state: posed });
  const [dx, dy] = kitchen.result.offsets.get("kitchen");
  const previous = new Map([["pantry", [dx, dy]]]);
  const { plates } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300), room("pantry", "Pantry", 400, 300)], state: posed, previous });
  assert.equal(plates.length, 2);
  for (const plate of plates) assert.ok(clear(plate, [391, 291, 409, 309]), `plate ${plate} covers the robot`);
});

test("a name the robot reaches moves off it, and holds still otherwise", () => {
  const rooms = [room("kitchen", "Kitchen", 400, 300)];
  const at = (position) => {
    const state = home();
    return { ...state, map: { ...state.map, exactPose: true }, resources: { ...state.resources,
      pose: { ...state.resources.pose, value: { ...state.resources.pose.value, position } } } };
  };
  const away = layout({ rooms, state: at([100, 100]) });
  const reached = layout({ rooms, state: at([400, 300]), previous: away.result.offsets });
  assert.ok(clear(reached.plates[0], [391, 291, 409, 309]), `plate ${reached.plates[0]} covers the robot`);
  const passed = layout({ rooms, state: at([100, 100]), previous: reached.result.offsets });
  assert.deepEqual(passed.plates, reached.plates);
});

test("a room name keeps clear of the listed areas' names", () => {
  const state = home({ workflow: "areas" });
  const area = { id: "rug", name: "Hallway rug", circles: [{ x: 400, y: 334, radius: 20 }], outline: null };
  const listed = { ...state, resources: { ...state.resources, areas: { ...state.resources.areas,
    value: { ...state.resources.areas.value, areas: [{ ...state.resources.areas.value.areas[0], ...area }] } } } };
  // The area's name is centred 14 px above its shape: 400, 300.
  const { plates } = layout({ rooms: [room("kitchen", "Kitchen", 400, 300)], state: listed });
  assert.equal(plates.length, 1);
  assert.ok(clear(plates[0], [356, 290, 444, 310]), `plate ${plates[0]} covers the area's name`);
});

test("a name that a pass left unplaced without history is not repacked again", () => {
  const rooms = Array.from({ length: 60 }, (_, index) => room("r" + index, "Room" + index, 400, 300));
  const previous = new Map([["r0", [0, 0]]]);
  const state = home();
  assert.equal(layout({ rooms, state, previous }).result.retryWithoutHistory, true);
  const ids = new Set(rooms.map((entry) => entry.id));
  assert.equal(layout({ rooms, state, previous, unplacedFresh: ids }).result.retryWithoutHistory, false);
});
