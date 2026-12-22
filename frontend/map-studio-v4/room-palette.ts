import type { SceneRoom } from "./backend-contracts";
import type { Channel } from "./theme-probe";

// Soft colours, so names, trails and selection stay in front. None is blue:
// blue means a chosen room. Toned with the light room fill (ROOM_TONE), any
// two of the first five stay at least 17 CIELAB units apart with normal
// vision and under simulated protanopia, deuteranopia and tritanopia, and any
// two of all of them at least 9 (tests/node/room_palette.test.mjs). Rooms
// take them in this order, so a typical floor uses only the first, gentlest
// ones; the rest extend the palette for larger floors.
export const ROOM_PALETTE: readonly Channel[] = [
  [204, 192, 252], [96, 132, 48], [168, 252, 216], [168, 120, 120], [252, 204, 120],
  [156, 180, 108], [248, 204, 240], [72, 192, 168], [204, 156, 60], [204, 252, 180],
  [144, 204, 156], [156, 156, 252], [180, 72, 132], [98, 94, 180], [36, 120, 60],
];

/**
 * How much of a base colour a room fill keeps; the rest is the theme's room
 * fill. Enough to tell rooms apart at a glance, light enough that the
 * selection, labels and map detail stay in front.
 */
export const ROOM_TONE = .6;

/** Theme-toned base colours, then light and dark shades for larger floors. */
export const roomFill = (slot: number, background: Channel): Channel => {
  const base = ROOM_PALETTE[slot % ROOM_PALETTE.length]!;
  const repeat = Math.floor(slot / ROOM_PALETTE.length);
  const blend = repeat === 0 ? 0 : .06 + .032 * Math.ceil(repeat / 2);
  const shade = repeat % 2 ? 255 : 0;
  const channel = (index: 0 | 1 | 2): number =>
    Math.round(ROOM_TONE * (base[index] * (1 - blend) + shade * blend) + (1 - ROOM_TONE) * background[index]);
  return [channel(0), channel(1), channel(2)];
};

// Rooms closer than this share a wall or a doorway.
const NEIGHBOUR_METERS = 0.3;

type Piece = [room: number, ax: number, ay: number, bx: number, by: number];

const toPiece = (x: number, y: number, [, ax, ay, bx, by]: Piece): number => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
};

/** Pairs of rooms whose outlines come within NEIGHBOUR_METERS of each other. */
export const roomNeighbours = (rooms: readonly SceneRoom[], metersPerCell: number): Set<number>[] => {
  const reach = NEIGHBOUR_METERS / metersPerCell;
  const neighbours = rooms.map(() => new Set<number>());
  // Outlines are cut into pieces no longer than `reach`. Two such pieces that
  // come within `reach` have an end within `reach` of the other piece, and
  // midpoints at most twice `reach` apart, so pieces are bucketed by midpoint
  // in cells that size and compared only with the nine buckets around them.
  const size = 2 * reach;
  const buckets = new Map<string, Piece[]>();
  rooms.forEach((room, index) => {
    const boundary = room.boundary;
    boundary.forEach(([x0, y0], corner) => {
      const [x1, y1] = boundary[(corner + 1) % boundary.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / reach));
      for (let step = 0; step < steps; step += 1) {
        const piece: Piece = [index,
          x0 + (x1 - x0) * step / steps, y0 + (y1 - y0) * step / steps,
          x0 + (x1 - x0) * (step + 1) / steps, y0 + (y1 - y0) * (step + 1) / steps];
        const column = Math.floor((piece[1] + piece[3]) / 2 / size), row = Math.floor((piece[2] + piece[4]) / 2 / size);
        for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
          for (const other of buckets.get(`${column + dx},${row + dy}`) ?? []) {
            if (other[0] === index || neighbours[index]!.has(other[0])) continue;
            if (Math.min(toPiece(piece[1], piece[2], other), toPiece(piece[3], piece[4], other),
              toPiece(other[1], other[2], piece), toPiece(other[3], other[4], piece)) <= reach) {
              neighbours[index]!.add(other[0]);
              neighbours[other[0]]!.add(index);
            }
          }
        }
        const key = `${column},${row}`;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(piece);
        else buckets.set(key, [piece]);
      }
    });
  });
  return neighbours;
};

const assigned = new WeakMap<readonly SceneRoom[], ReadonlyMap<string, number>>();

const ROOM_BACKGROUNDS: readonly Channel[] = [[231, 238, 242], [40, 40, 40]];
const ADJACENT_DISTANCE = .094;
const displayedColours = new Map<number, Channel[]>();

// OKLab separates changes in hue and lightness on a perceptual scale.
const oklab = (colour: Channel): Channel => {
  const linear = (value: number) => value > 10 ? ((value / 255 + .055) / 1.055) ** 2.4 : value / 3294.6;
  const [r, g, b] = colour.map(linear) as unknown as Channel;
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [
    .2104542553 * l + .793617785 * m - .0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + .4505937099 * s,
    .0259040371 * l + .7827717662 * m - .808675766 * s,
  ];
};

const roomColourDistance = (first: number, second: number): number => {
  const tones = (slot: number) => {
    let value = displayedColours.get(slot);
    if (!value) {
      value = ROOM_BACKGROUNDS.map((background) => oklab(roomFill(slot, background)));
      displayedColours.set(slot, value);
    }
    return value;
  };
  const other = tones(second);
  return Math.min(...tones(first).map(([l, a, b], index) => {
    const [otherL, otherA, otherB] = other[index]!;
    return Math.hypot(l - otherL, a - otherA, b - otherB);
  }));
};

/**
 * Each room gets a distinct palette slot. Prefer an unused base colour, the
 * earliest in palette order, and keep neighbours in different base colours
 * whenever possible. Processing
 * rooms by neighbour count and ID makes the result independent of scene order.
 */
export const roomSlots = (rooms: readonly SceneRoom[], metersPerCell: number): ReadonlyMap<string, number> => {
  const cached = assigned.get(rooms);
  if (cached) return cached;
  const neighbours = roomNeighbours(rooms, metersPerCell);
  const order = rooms.map((_, index) => index).sort((a, b) => neighbours[b]!.size - neighbours[a]!.size
    || (rooms[a]!.id < rooms[b]!.id ? -1 : rooms[a]!.id > rooms[b]!.id ? 1 : 0));
  const slots: number[] = [];
  const counts = ROOM_PALETTE.map(() => 0);
  const familyLimit = Math.ceil(rooms.length / ROOM_PALETTE.length) + 2;
  for (const index of order) {
    const adjacent = [...neighbours[index]!].map((other) => slots[other]).filter((slot) => slot !== undefined);
    const choices = counts.flatMap((count, base) => {
      if (count >= familyLimit) return [];
      const slot = base + count * ROOM_PALETTE.length;
      const distance = Math.min(...adjacent.map((other) => roomColourDistance(slot, other)));
      const distinct = adjacent.every((other) => other % ROOM_PALETTE.length !== base);
      return [{ base, slot, distance, distinct, count }];
    });
    const best = choices.filter(({ distance, distinct }) => distinct && distance >= ADJACENT_DISTANCE)
      .sort((a, b) => a.count - b.count || a.base - b.base)[0]
      ?? choices.sort((a, b) => b.distance - a.distance || a.count - b.count)[0]!;
    slots[index] = best.slot;
    counts[best.base]! += 1;
  }
  const result = new Map(rooms.map((room, index) => [room.id, slots[index]!]));
  assigned.set(rooms, result);
  return result;
};
