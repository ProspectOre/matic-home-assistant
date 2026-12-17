import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { overlayShapes } from "./overlay-shapes"; export { contrast } from "./theme-probe"; export { TRAIL_COLOURS, TRAIL_EDGE, trailColourRuns, trailProgress } from "./trail-colours";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { contrast, overlayShapes, TRAIL_COLOURS, TRAIL_EDGE, trailColourRuns, trailProgress } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

const PALETTE = { accent: [6, 120, 206], onAccent: [255, 255, 255], text: [38, 50, 56], quiet: [75, 92, 105],
  plate: [250, 252, 253], roomFill: [231, 238, 242], forced: false };
const square = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const room = (id, name, x) => ({ id, roomId: id, name, center: [x + 2, 2], boundary: square(x, 0, 4) });
// A 10 m square map of 0.1 m cells whose corner cell sits at (1 m, 2 m).
const scene = (rooms = [room("room-b", "Kitchen", 0), room("room-a", "Office", 6)]) => ({
  metadata: { metersPerCell: 0.1, origin: [10, 20], span: [101, 101], rooms },
});
const state = (patch = {}) => ({
  labelsVisible: false, view: "top", appearance: "photo", workflow: "home", dataMode: "live",
  floor: { readOnly: false }, selection: { floorId: "current", roomIds: [] }, planDraft: { rooms: [] },
  floorTypes: null, wifiSignal: null, trail: null,
  map: { floorCoherent: true, sessionVerified: true },
  resources: { entry: { mapSessionKey: "session", mapFloorCoherent: true, mapSessionVerified: true },
    scene: { value: { source: "live" } }, plans: { value: null },
    areas: { value: { rooms: [{ roomId: "room-a", name: "Office" }, { roomId: "room-b", name: "Kitchen" }], zones: [] } } },
  ...patch,
});
const close = (actual, expected) => assert.deepEqual([...actual].map((value) => Math.round(value * 1e4) / 1e4), expected);

test("no room is drawn with names off and nothing selected", () => {
  assert.deepEqual(overlayShapes(scene(), state(), PALETTE), []);
});

test("rooms sit on the floor plane mirrored in x, in metres from the scene centre", () => {
  const [fill, outline] = overlayShapes(scene([room("room-a", "Office", 0)]), state({ labelsVisible: true }), PALETTE);
  // Cell (0, 0) is 5 m from the centre of a 101-cell span on both axes.
  close(fill.rings[0], [5, -5, 4.6, -5, 4.6, -4.6, 5, -4.6]);
  assert.equal(outline.rings, fill.rings);
  close([fill.height], [0.02]);
});

test("Room names on outlines every room quietly and fills the selected one with the accent", () => {
  const shapes = overlayShapes(scene(), state({ labelsVisible: true, workflow: "rooms",
    selection: { floorId: "current", roomIds: ["room-a"] } }), PALETTE);
  assert.deepEqual(shapes.map(({ kind, colour, alpha, width, closed }) => ({ kind, colour, alpha, width, closed })), [
    { kind: "fill", colour: PALETTE.plate, alpha: 0.04, width: undefined, closed: undefined },
    { kind: "stroke", colour: PALETTE.quiet, alpha: 0.7, width: 1.5, closed: true },
    { kind: "fill", colour: PALETTE.accent, alpha: 0.26, width: undefined, closed: undefined },
    { kind: "stroke", colour: PALETTE.accent, alpha: 1, width: 3, closed: true },
  ]);
});

test("with names off only the selected rooms are drawn, and Home selects none", () => {
  const selection = { floorId: "current", roomIds: ["room-a"] };
  const shapes = overlayShapes(scene(), state({ workflow: "rooms", selection }), PALETTE);
  assert.deepEqual(shapes.map(({ kind, colour }) => [kind, colour]), [["fill", PALETTE.accent], ["stroke", PALETTE.accent]]);
  assert.deepEqual(overlayShapes(scene(), state({ workflow: "home", selection }), PALETTE), []);
  const plan = overlayShapes(scene(), state({ workflow: "plan", planDraft: { rooms: [{ roomId: "room-b" }] } }), PALETTE);
  close(plan[0].rings[0].subarray(0, 2), [5, -5]);
});

test("Room colors gives each room a hue by its id, whatever order the scene lists them in", () => {
  const rooms = state({ appearance: "rooms" });
  const [kitchen, office, kitchenHalo, kitchenOutline] = overlayShapes(scene(), rooms, PALETTE);
  const reordered = overlayShapes(scene([room("room-a", "Office", 6), room("room-b", "Kitchen", 0)]), rooms, PALETTE);
  assert.deepEqual(reordered[0].colour, office.colour);
  assert.deepEqual(reordered[1].colour, kitchen.colour);
  assert.notDeepEqual(kitchen.colour, office.colour);
  assert.equal(kitchen.alpha, 0.94);
  assert.equal(kitchenOutline.width, 2);
  assert.equal(kitchenHalo.width, 4);
  assert.ok(contrast(kitchenOutline.colour, kitchen.colour) >= 3);
  assert.ok(contrast(kitchenOutline.colour, kitchenHalo.colour) >= 3);
  // The 3D view keeps the photo, so the colours do not apply there.
  assert.deepEqual(overlayShapes(scene(), state({ appearance: "rooms", view: "three" }), PALETTE), []);
});

test("room colours paint all fills first, with contrasting edges and the selected room on top", () => {
  const rooms = Array.from({ length: 12 }, (_, index) => room(`room-${index}`, `Room ${index}`, index * 6));
  const settings = state({ appearance: "rooms", workflow: "rooms", selection: { floorId: "current", roomIds: ["room-0"] } });
  settings.resources.plans.value = { rooms: rooms.map(({ roomId, name }) => ({ roomId, name })) };
  for (const background of [[231, 238, 242], [40, 40, 40]]) {
    const palette = { ...PALETTE, plate: background, roomFill: background };
    const shapes = overlayShapes(scene(rooms), settings, palette);
    const fills = shapes.slice(0, rooms.length);
    assert.ok(fills.every((shape) => shape.kind === "fill"));
    const edges = shapes.slice(rooms.length);
    const roomOrder = [...fills.slice(1), fills[0]];
    roomOrder.forEach((fill, index) => {
      const [halo, edge] = edges.slice(index * 2, index * 2 + 2);
      const rendered = fill.colour.map((value, channel) => value * fill.alpha + background[channel] * (1 - fill.alpha));
      assert.equal(edge.rings, fill.rings);
      assert.ok(contrast(rendered, edge.colour) >= 3);
      assert.ok(contrast(halo.colour, edge.colour) >= 3);
    });
    assert.deepEqual(shapes.at(-1).colour, palette.accent);
    assert.equal(shapes.at(-1).rings, fills[0].rings);
  }
});

test("forced colours fill every room with the system canvas colour and outline it in text", () => {
  const forced = { ...PALETTE, forced: true };
  const coloured = overlayShapes(scene(), state({ appearance: "rooms" }), forced);
  assert.deepEqual(coloured.filter(({ kind }) => kind === "fill").map(({ colour }) => colour), [forced.roomFill, forced.roomFill]);
  const [, outline] = overlayShapes(scene(), state({ labelsVisible: true }), forced);
  assert.deepEqual([outline.colour, outline.alpha, outline.width], [forced.text, 1, 1.5]);
});

test("a boundary of more than 512 points is thinned to at most 512", () => {
  const boundary = Array.from({ length: 1_300 }, (_, index) => [index % 100, Math.floor(index / 100)]);
  const [fill] = overlayShapes(scene([{ ...room("room-a", "Office", 0), boundary }]), state({ labelsVisible: true }), PALETTE);
  assert.equal(fill.rings[0].length / 2, Math.ceil(1_300 / 3));
});

test("each zone kind fills in the Matic app colour around its holes; pass-through and unknown zones get dashed outlines", () => {
  const zones = [
    { kind: "no_go", outline: square(1, 2, 2), holes: [square(1.5, 2.5, 0.5)] },
    { kind: "stairs", outline: square(8, 8, 1), holes: [] },
    { kind: "pass_through", outline: square(10, 10, 1), holes: [] },
    { kind: "unknown", outline: square(5, 5, 1), holes: [] },
  ];
  const resources = { ...state().resources, areas: { value: { rooms: [], zones } } };
  const shapes = overlayShapes(scene(), state({ resources }), PALETTE);
  assert.deepEqual(shapes.map(({ kind, alpha, dashed, width, height }) => ({ kind, alpha, dashed, width, height })), [
    { kind: "fill", alpha: 0.3, dashed: undefined, width: undefined, height: 0 },
    { kind: "stroke", alpha: 0.9, dashed: false, width: 1.5, height: 0 },
    { kind: "fill", alpha: 0.3, dashed: undefined, width: undefined, height: 0 },
    { kind: "stroke", alpha: 0.9, dashed: false, width: 1.5, height: 0 },
    { kind: "fill", alpha: 0.3, dashed: undefined, width: undefined, height: 0 },
    { kind: "stroke", alpha: 0.9, dashed: true, width: 1.5, height: 0 },
    { kind: "stroke", alpha: 0.6, dashed: true, width: 1.5, height: 0 },
  ]);
  assert.equal(shapes[0].rings.length, 2, "the hole is a ring of the same fill");
  // (1 m, 2 m) is the corner cell: 5 m from the centre.
  close(shapes[0].rings[0].subarray(0, 2), [5, -5]);
  const [red, orange, white] = [[203, 50, 3], [251, 105, 69], [255, 255, 255]];
  // White on a light map needs an edge, so pass-through is edged in the text colour.
  assert.deepEqual(shapes.map(({ colour }) => colour), [red, red, orange, orange, white, PALETTE.text, PALETTE.text]);
  for (const patch of [{ dataMode: "history" }, { selection: { floorId: "floor-2", roomIds: [] } }]) {
    assert.deepEqual(overlayShapes(scene(), state({ resources, ...patch }), PALETTE), [], "zones belong to the robot's current map");
  }
});

test("floor types fill carpet and vents with their holes, on the live floor only", () => {
  const floorTypes = { status: "ready", carpet: [square(1, 2, 3), square(2, 3, 1)], vent: [square(6, 6, 0.3)] };
  const shapes = overlayShapes(scene(), state({ floorTypes }), PALETTE);
  assert.deepEqual(shapes.map(({ kind, alpha, width, rings }) => [kind, alpha, width, rings.length]), [
    ["fill", 0.35, undefined, 2], ["stroke", 0.8, 1.25, 2], ["fill", 0.35, undefined, 1], ["stroke", 0.8, 1.25, 1],
  ]);
  assert.deepEqual([shapes[0].colour, shapes[2].colour], [[166, 103, 48], [25, 145, 230]]);
  assert.deepEqual(overlayShapes(scene(), state({ floorTypes: { ...floorTypes, vent: [] } }), PALETTE).length, 2);
  assert.deepEqual(overlayShapes(scene(), state({ floorTypes: { status: "loading", carpet: [], vent: [] } }), PALETTE), []);
  assert.deepEqual(overlayShapes(scene(), state({ floorTypes, floor: { readOnly: true } }), PALETTE), [],
    "a held scene may belong to another floor");
});

test("Wi-Fi readings become one texture on the floor plane, with dead zones outlined", () => {
  const now = Date.now() / 1000;
  const cells = [{ x: 1.5, y: 2.5, size: 0.3048, dbm: -50, samples: 5, updatedAt: now }, { x: 2.5, y: 2.5, size: 0.3048, dbm: -95, samples: 5, updatedAt: now }];
  // Without rooms nothing is clipped.
  const [surface, outline] = overlayShapes(scene([]), state({ wifiSignal: { status: "ready", cells, rooms: [] } }), PALETTE);
  assert.equal(surface.kind, "surface");
  assert.equal(surface.values.length, surface.columns * surface.rows * 2);
  // 0.1 m texels span the readings plus the 1.5 m reach and a texel: map x -0.1 to 4.1 m and
  // y 0.9 to 4.1 m, mirrored in x like every shape.
  assert.ok(surface.columns < 42 && surface.rows < 32);
  assert.ok(outline, "dead zone outlines remain available when room boundaries are absent");
  assert.equal(overlayShapes(scene(), state({ wifiSignal: { status: "ready", cells: [], rooms: [] } }), PALETTE).length, 0);
});

test("the GPU uses the same trail segments for the outline and the colours", () => {
  const trail = { id: "live", mapSessionKey: "session", segments: [
    [[1, 2], [1.5, 2], [2, 2]],
    [[4, 2], [4.5, 2]],
    [],
    [[8, 2]],
    [[3, 3]],
  ] };
  const shapes = overlayShapes(scene(), state({ trail }), PALETTE, true);
  assert.deepEqual(shapes.map(({ kind, colour, width, closed, dashed }) => ({ kind, colour, width, closed, dashed })), [
    { kind: "stroke", colour: [17, 24, 39], width: 9, closed: false, dashed: false },
    { kind: "stroke", colour: [17, 24, 39], width: 6, closed: false, dashed: false },
  ]);
  assert.equal(shapes[0].rings, shapes[1].rings, "both strokes share one set of segments");
  assert.deepEqual(shapes[1].trail, { progress: [[0, 1 / 3, 2 / 3], [2 / 3, 1], [1], [1]], coloured: true, backing: null });
  assert.deepEqual(shapes[0].rings.map((ring) => ring.length / 2), [3, 2, 1, 1]);
  assert.deepEqual(overlayShapes(scene(), state({ trail: { ...trail, mapSessionKey: "other" } }), PALETTE), [],
    "a trail from another map session is not drawn");
  assert.deepEqual(overlayShapes(scene(), state({ trail: { ...trail, id: "run-1" } }), PALETTE), [],
    "a past run's trail waits for Cleaning history");
  assert.equal(overlayShapes(scene(), state({ trail: { ...trail, id: "run-1" }, workflow: "runs" }), PALETTE, true).length, 2);
  const forced = overlayShapes(scene(), state({ trail }), { ...PALETTE, forced: true });
  assert.deepEqual(forced.map(({ colour }) => colour), [PALETTE.plate, PALETTE.text]);
  assert.equal(forced[0].rings, forced[1].rings, "the entire path remains visible without hue");
});

test("an archived trail overlays only the loaded saved map with the same frame", () => {
  const trail = { id: "archive", mapSessionKey: "older-frame", segments: [[[1, 2], [1.5, 2]]] };
  const history = state({ workflow: "runs", dataMode: "history", trail,
    selection: { floorId: "saved", historyId: "selected", roomIds: [] } });
  const view = (historyRecordId, trailMapSessionKey) => overlayShapes(scene(), { ...history,
    resources: { ...history.resources, scene: { value: { source: "history", historyRecordId, trailMapSessionKey } } },
  }, PALETTE, true);
  assert.equal(view("selected", "older-frame").length, 2);
  assert.deepEqual(view("previous", "older-frame"), []);
  assert.deepEqual(view("selected", "another-frame"), []);
});

test("trail colours follow travel westward across separate sets of observations", () => {
  // No times: eight bands of equal travel, 8 m in all.
  const points = [[[8, 0], [3, 0]], [], [[-2, 0], [-5, 0]], [[20, 8]]];
  const banded = trailColourRuns(points);
  assert.deepEqual(banded.slice(0, -1).map((runs) => runs.map((run) => run[0][0])), [[8], [7], [6], [5], [4], [3, -2], [-3]]);
  assert.deepEqual(banded.at(-1), [[[-4, 0], [-5, 0]], [[20, 8]]]);
  assert.deepEqual(trailColourRuns([[[1, 2]]]).at(-1), [[[1, 2]]]);
  const trail = { id: "live", mapSessionKey: "session", segments: points };
  const [, ...paint] = overlayShapes(scene(), state({ trail }), PALETTE);
  assert.deepEqual(paint.map(({ colour }) => colour), TRAIL_COLOURS);
});

test("trail colours follow the time the robot was there, not how far it went", () => {
  // Eight seconds: one long fast stretch, then small slow moves in place.
  const timed = [[[0, 0, 100], [4, 0, 101]], [[4, 0, 102], [4.02, 0, 104], [4, 0.02, 108]]];
  assert.deepEqual(trailProgress(timed), [[0, 0.125], [0.25, 0.5, 1]]);
  const banded = trailColourRuns(timed);
  assert.deepEqual(banded[0], [[[0, 0, 100], [4, 0]]], "the fast stretch is one band");
  assert.equal(banded.slice(2).flat().length, 6, "the slow moves spread over the six later bands");
  // A point without a time, or times running backwards, falls back to distance.
  assert.deepEqual(trailProgress([[[0, 0, 100], [1, 0], [4, 0, 108]]]), [[0, 0.25, 1]]);
  assert.deepEqual(trailProgress([[[0, 0, 108], [1, 0, 100], [4, 0, 104]]]), [[0, 0.25, 1]]);
  assert.deepEqual(trailProgress([[[0, 0, 100], [0, 0, 100]]]), [[1, 1]]);
  assert.deepEqual(trailProgress([]), []);
});

test("trail colours brighten step by step and stand out from the trail's edge", () => {
  const luminance = TRAIL_COLOURS.map((colour) => contrast(colour, [0, 0, 0]));
  assert.ok(luminance.every((value, index) => !index || value > luminance[index - 1]));
  assert.ok(TRAIL_COLOURS.every((colour) => contrast(colour, TRAIL_EDGE) >= 3));
});

test("shapes come in paint order: rooms, floor types, Wi-Fi, zones, travel path", () => {
  const resources = { ...state().resources,
    areas: { value: { rooms: [], zones: [{ kind: "no_go", outline: square(1, 2, 2), holes: [] }] } } };
  const shapes = overlayShapes(scene([room("room-a", "Office", 0)]), state({
    labelsVisible: true, resources,
    floorTypes: { status: "ready", carpet: [square(1, 2, 3)], vent: [] },
    wifiSignal: { status: "ready", cells: [{ x: 1, y: 2, size: 0.3048, dbm: -60, samples: 1, updatedAt: Date.now() / 1000 }], rooms: [] },
    trail: { id: "live", mapSessionKey: "session", segments: [[[1, 2], [1.5, 2]]] },
  }), PALETTE, true);
  assert.deepEqual(shapes.map(({ kind, height }) => [kind, Math.round(height * 1e3) / 1e3]), [
    ["fill", 0.02], ["stroke", 0.02], ["fill", 0.005], ["stroke", 0.005], ["surface", 0.01],
    ["fill", 0], ["stroke", 0], ["stroke", 0], ["stroke", 0],
  ]);
});

test("live passes align to the same floor cells in 2D and 3D with distinct outlines", () => {
  const liveCoverage = { vacuum: [square(1, 2, .1)], mop: [square(2, 2, .1)], both: [square(3, 2, .1)] };
  for (const view of ["top", "three"]) {
    const shapes = overlayShapes(scene(), state({ view, liveCoverage, activity: "cleaning" }), PALETTE);
    const fills = shapes.filter(shape => shape.kind === "fill");
    assert.equal(new Set(fills.map(shape => shape.colour.join())).size, 3);
    fills.forEach(({rings}, i) => close(rings[0], [5-i,-5,(49-10*i)/10,-5,(49-10*i)/10,-4.9,5-i,-4.9]));
    assert.deepEqual(shapes.filter(s => s.kind === "stroke").map(s => [s.width,s.dashed]),
      [[1.25,false],[1.25,true],[3,false],[1,false]]);
  }
  for (const patch of [{activity:"paused"},{dataMode:"history"},{floor:{readOnly:true}},{wifiSignal:{status:"loading"}}]) {
    assert.deepEqual(overlayShapes(scene(), state({liveCoverage, activity:"cleaning", ...patch}), PALETTE), []);
  }
});

// The dark theme's default tokens (tokens.ts): sunken surface, card and text.
const DARK = { ...PALETTE, plate: [26, 38, 45], roomFill: [20, 30, 35], text: [238, 244, 247] };

test("on a dark surface named rooms take a wash of their room colour over the photo; light keeps it clear", () => {
  const rooms = Array.from({ length: 15 }, (_, index) => room(`room-${index}`, `Room ${index}`, index * 6));
  const fills = (palette) => overlayShapes(scene(rooms), state({ labelsVisible: true }), palette)
    .filter(({ kind }) => kind === "fill");
  assert.ok(fills(PALETTE).every(({ colour, alpha }) => colour === PALETTE.plate && alpha === 0.04));
  const dark = fills(DARK);
  assert.equal(new Set(dark.map(({ colour }) => colour.join())).size, rooms.length);
  for (const { colour, alpha } of dark) {
    assert.equal(alpha, 0.5);
    // A name plate (88 % card) over the wash over the palest photo point
    // keeps its text at 4.5:1 or more.
    const washed = colour.map((value) => value * alpha + 255 * (1 - alpha));
    const plate = DARK.plate.map((value, channel) => value * 0.88 + washed[channel] * 0.12);
    assert.ok(contrast(plate, DARK.text) >= 4.5, `${colour}: ${contrast(plate, DARK.text)}`);
  }
  // Forced colours and Room colors keep their own fills.
  assert.ok(fills({ ...DARK, forced: true }).every(({ colour }) => colour === DARK.plate));
});

test("a chosen room's accent edge sits in a wide contrasting band in every room colour", () => {
  const settings = state({ appearance: "rooms", workflow: "rooms", selection: { floorId: "current", roomIds: ["room-a"] } });
  const strokes = overlayShapes(scene(), settings, PALETTE).filter(({ kind }) => kind === "stroke");
  assert.deepEqual(strokes.slice(-3).map(({ width }) => width), [11, 8, 5]);
  assert.deepEqual(strokes.at(-1).colour, PALETTE.accent);
});

test("on a dark surface the other rooms' wash stays under the chosen room's fill", () => {
  const rooms = Array.from({ length: 3 }, (_, index) => room(`room-${index}`, `Room ${index}`, index * 6));
  const settings = state({ labelsVisible: true, workflow: "rooms", selection: { floorId: "current", roomIds: ["room-1"] } });
  settings.resources.plans.value = { rooms: rooms.map(({ roomId, name }) => ({ roomId, name })) };
  const shapes = overlayShapes(scene(rooms), settings, DARK).filter(({ kind }) => kind === "fill");
  const chosen = shapes.find(({ colour }) => colour === DARK.accent);
  assert.ok(chosen);
  for (const shape of shapes) if (shape !== chosen) assert.ok(shape.alpha < chosen.alpha, `wash ${shape.alpha} outweighs ${chosen.alpha}`);
});
