import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { ROOM_PALETTE, ROOM_TONE, roomFill, roomNeighbours, roomSlots } from "./room-palette";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { ROOM_PALETTE, ROOM_TONE, roomFill, roomNeighbours, roomSlots } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

// Cells are 5 cm; a 3 m square room is 60 cells across.
const CELL = 0.05;
const square = (id, x, y, size = 60) => ({ id, name: id, center: [x + size / 2, y + size / 2],
  boundary: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]] });

test("rooms that share a wall or sit within 30 cm are neighbours; rooms further apart are not", () => {
  const rooms = [square("a", 0, 0), square("b", 60, 0), square("c", 125, 0), square("d", 200, 0)];
  assert.deepEqual(roomNeighbours(rooms, CELL).map((set) => [...set].sort()), [[1], [0, 2], [1], []]);
});

test("walls 28.5 cm apart are neighbours wherever their corners fall; walls 31.5 cm apart are not", () => {
  // 1.5 cm cells, the robot's own scale; the second room is shifted along the wall.
  const near = [square("a", 0, 0, 200), square("b", 219, 10, 200)];
  const far = [square("a", 0, 0, 200), square("b", 221, 10, 200)];
  assert.deepEqual(roomNeighbours(near, 0.015).map((set) => [...set]), [[1], [0]]);
  assert.deepEqual(roomNeighbours(far, 0.015).map((set) => [...set]), [[], []]);
});

test("in a three by three grid no room shares a colour with any room it touches, corners included", () => {
  const rooms = [];
  for (let row = 0; row < 3; row += 1) for (let column = 0; column < 3; column += 1) {
    rooms.push(square(`room-${row}-${column}`, column * 60, row * 60));
  }
  const slots = roomSlots(rooms, CELL);
  const neighbours = roomNeighbours(rooms, CELL);
  assert.equal(neighbours[4].size, 8);
  neighbours.forEach((set, index) => {
    for (const other of set) assert.notEqual(slots.get(rooms[index].id), slots.get(rooms[other].id));
  });
  assert.ok(Math.max(...slots.values()) < ROOM_PALETTE.length);
});

test("colours follow the rooms, not the order the scene lists them in", () => {
  const rooms = [square("hall", 60, 0), square("kitchen", 0, 0), square("office", 120, 0)];
  const forward = roomSlots(rooms, CELL);
  const reversed = roomSlots([...rooms].reverse(), CELL);
  assert.deepEqual([...reversed].sort(), [...forward].sort());
  assert.equal(new Set(forward.values()).size, rooms.length);
});

test("the whole palette and its shades keep 256 rooms distinct in either theme", () => {
  const rooms = Array.from({ length: 256 }, (_, i) => square(String(i), i % 16 * 60, Math.floor(i / 16) * 60));
  const slots = roomSlots(rooms, CELL);
  assert.equal(new Set(slots.values()).size, rooms.length);
  for (const background of [[231, 238, 242], [40, 40, 40]]) {
    assert.equal(new Set([...slots.values()].map((slot) => roomFill(slot, background).join(","))).size, rooms.length);
  }
});

// Machado, Oliveira and Fernandes (2009) at full severity, in linear RGB.
const VISION = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const linear = (value) => (value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const lab = ([r, g, b]) => {
  const f = (t) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
// As overlay-shapes.ts paints them over the light theme's room fill.
const ROOM_FILL = [231, 238, 242];
const seen = (colour, matrix) => {
  const rgb = colour.map((value, channel) => linear(Math.round(value * ROOM_TONE + ROOM_FILL[channel] * (1 - ROOM_TONE))));
  return lab(matrix.map((row) => Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]))));
};
const closest = (colours) => Math.min(...Object.values(VISION).flatMap((matrix) => colours.flatMap((a, i) =>
  colours.slice(i + 1).map((b) => Math.hypot(...seen(a, matrix).map((value, k) => value - seen(b, matrix)[k]))))));

test("the palette stays apart with normal vision and each simulated colour-vision deficiency", () => {
  assert.ok(closest(ROOM_PALETTE.slice(0, 5)) >= 17, `first five: ${closest(ROOM_PALETTE.slice(0, 5))}`);
  assert.ok(closest(ROOM_PALETTE) >= 9, `all base colours: ${closest(ROOM_PALETTE)}`);
});

test("no room colour is blue, which means a chosen room", () => {
  for (const colour of ROOM_PALETTE) {
    const [, a, b] = seen(colour, VISION.normal);
    const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    // Only the pale lavender comes near the violet side of blue.
    assert.ok(hue < 200 || hue > 310 || Math.hypot(a, b) <= 21, `${colour} has hue ${Math.round(hue)}`);
  }
});

test("a typical floor takes the first, gentlest colours in palette order", () => {
  const rooms = [square("a", 0, 0), square("b", 60, 0), square("c", 0, 60), square("d", 60, 60)];
  assert.deepEqual([...new Set(roomSlots(rooms, CELL).values())].sort((x, y) => x - y), [0, 1, 2, 3]);
});
