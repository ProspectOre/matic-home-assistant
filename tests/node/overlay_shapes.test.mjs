import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { overlayShapes } from "./overlay-shapes"; export { contrast } from "./theme-probe"; export { TRAIL_COLOURS, TRAIL_EDGE, trailAgeRuns, trailAges, trailColour, trailScale, trailWidth } from "./trail-colours";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { contrast, overlayShapes, TRAIL_COLOURS, TRAIL_EDGE, trailAgeRuns, trailAges, trailColour, trailScale, trailWidth } = await import(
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
  const [outline] = overlayShapes(scene([room("room-a", "Office", 0)]), state({ labelsVisible: true }), PALETTE);
  // Cell (0, 0) is 5 m from the centre of a 101-cell span on both axes.
  close(outline.rings[0], [5, -5, 4.6, -5, 4.6, -4.6, 5, -4.6]);
  close([outline.height], [0.02]);
});

test("Room names on outlines every room and turns the chosen one the accent colour, in 2D and 3D", () => {
  for (const view of ["top", "three"]) {
    const shapes = overlayShapes(scene(), state({ view, labelsVisible: true, workflow: "rooms",
      selection: { floorId: "current", roomIds: ["room-a"] } }), PALETTE);
    assert.deepEqual(shapes.map(({ kind, colour, alpha, width, closed }) => ({ kind, colour, alpha, width, closed })), [
      { kind: "stroke", colour: PALETTE.quiet, alpha: 0.7, width: 1.5, closed: true },
      { kind: "fill", colour: PALETTE.accent, alpha: 0.5, width: undefined, closed: undefined },
      { kind: "stroke", colour: PALETTE.accent, alpha: 1, width: 3, closed: true },
    ]);
  }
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
  const [outline] = overlayShapes(scene([{ ...room("room-a", "Office", 0), boundary }]), state({ labelsVisible: true }), PALETTE);
  assert.equal(outline.rings[0].length / 2, Math.ceil(1_300 / 3));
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
  // 1.5 m of travel without times, of the 24 m a stretch takes to settle.
  assert.deepEqual(shapes[1].trail, { ages: [[1.5 / 24, 1 / 24, 0.5 / 24], [0.5 / 24, 0], [0], [0]], settledWidth: 2, coloured: true, backing: null });
  assert.equal(shapes[0].trail.settledWidth, 3.5, "the edge thins with the trail");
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

test("a replayed trail is coloured up to its point and faint after it", () => {
  const points = [[0, 0, 0], [1, 0, 5], [2, 0, 10], [3, 0, 15]];
  const trail = { id: "run-1", mapSessionKey: "session", segments: [points] };
  const replay = (trailPoint) => overlayShapes(scene(), state({ trail, trailPoint, workflow: "runs" }), PALETTE, true);
  const [rest, ...reached] = replay(points[1]);
  assert.equal(rest.rings[0].length, 8, "x and y of all four points");
  assert.ok(rest.alpha < 0.5 && !rest.trail);
  assert.deepEqual(reached.map(({ rings, alpha }) => [rings[0].length, alpha]), [[4, 1], [4, 1]]);
  assert.equal(replay(null).length, 2, "the whole trail has no rest");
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

test("the 2D painter splits a trail by age, oldest first, without joining segments", () => {
  // No times: 48 m in all, so the first 24 m have settled.
  const points = [[[48, 0], [18, 0]], [], [[-2, 0], [-20, 0]], [[60, 8]]];
  const runs = trailAgeRuns(points);
  assert.deepEqual(runs[0], { age: 1, runs: [[[48, 0], [24, 0]]] });
  assert.deepEqual(runs[1].runs.map((run) => run.map(([x]) => Math.round(x * 1e6) / 1e6)), [[24, 22]]);
  assert.deepEqual(runs.at(-1), { age: 0, runs: [[[-18, 0], [-20, 0]], [[60, 8]]] });
  assert.equal(runs.flatMap(({ runs: lines }) => lines).filter((run) => run.some(([x]) => x > 0) && run.some(([x]) => x < 0)).length, 0);
  const trail = { id: "live", mapSessionKey: "session", segments: points };
  const paint = overlayShapes(scene(), state({ trail }), PALETTE);
  assert.deepEqual(paint.map(({ width }) => width), [...runs.map(({ age }) => trailWidth(age) * 1.375 + 0.75), ...runs.map(({ age }) => trailWidth(age))]);
  assert.deepEqual(paint.slice(runs.length).map(({ colour }) => colour), runs.map(({ age }) => trailColour(age)));
});

test("a stretch settles by the robot's clock, and then never changes", () => {
  const timed = [[[0, 0, 100], [4, 0, 101]], [[4, 0, 160], [4.02, 0, 220], [4, 0.02, 340]]];
  assert.deepEqual(trailAges(timed), [[2, 239 / 120], [1.5, 1, 0]]);
  assert.deepEqual([1, 1.5, 40].map(trailColour), [TRAIL_COLOURS[0], TRAIL_COLOURS[0], TRAIL_COLOURS[0]]);
  assert.deepEqual([0, 1, 40].map(trailWidth), [6, 2, 2]);
  // A point without a time, or times running backwards, falls back to distance.
  assert.deepEqual(trailAges([[[0, 0, 100], [6, 0], [24, 0, 108]]]), [[1, 0.75, 0]]);
  assert.deepEqual(trailAges([[[0, 0, 108], [6, 0, 100], [24, 0, 104]]]), [[1, 0.75, 0]]);
  assert.deepEqual(trailAges([[[0, 0, 100], [0, 0, 100]]]), [[0, 0]]);
  assert.deepEqual(trailAges([]), []);
});

test("the trail narrows when the map is zoomed out, by half at most", () => {
  assert.deepEqual([10, 27.5, 44, 55, 200].map(trailScale), [0.5, 0.5, 0.8, 1, 1]);
});

test("trail colours brighten step by step and stand out from the trail's edge", () => {
  const luminance = TRAIL_COLOURS.map((colour) => contrast(colour, [0, 0, 0]));
  assert.ok(luminance.every((value, index) => !index || value > luminance[index - 1]));
  const ages = Array.from({ length: 101 }, (_, index) => index / 100);
  assert.ok(ages.every((age) => contrast(trailColour(age), TRAIL_EDGE) >= 3), "the blends between steps too");
  assert.deepEqual([trailColour(0), trailColour(1)], [TRAIL_COLOURS.at(-1), TRAIL_COLOURS[0]]);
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
    ["stroke", 0.02], ["fill", 0.005], ["stroke", 0.005], ["surface", 0.01],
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

test("photographic maps keep all room outlines and never tint the room interiors", () => {
  for (const palette of [PALETTE, DARK, { ...DARK, forced: true }]) {
    for (const appearance of ["photo", "rooms"]) {
      const shapes = overlayShapes(scene(), state({labelsVisible: true, view: "three", appearance}), palette);
      assert.equal(shapes.length, 2);
      assert.ok(shapes.every(({ kind, closed }) => kind === "stroke" && closed));
    }
  }
});

test("in Room colors a chosen room is the accent's own shade inside an accent edge, whatever its colour was", () => {
  const settings = state({ appearance: "rooms", workflow: "rooms", selection: { floorId: "current", roomIds: ["room-a"] } });
  const shapes = overlayShapes(scene(), settings, PALETTE);
  assert.deepEqual(shapes[1].colour, PALETTE.accent.map((value, index) => Math.round((value + PALETTE.roomFill[index]) / 2)));
  const strokes = shapes.filter(({ kind }) => kind === "stroke");
  assert.deepEqual(strokes.slice(-3).map(({ width }) => width), [7, 5, 3]);
  assert.deepEqual(strokes.at(-1).colour, PALETTE.accent);
});
