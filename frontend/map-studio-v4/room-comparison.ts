import type { SceneModel } from "./backend-contracts";

export type RoomChangeStatus = "added" | "removed" | "changed" | "unchanged" | "unknown";

export interface RoomChange {
  readonly id: string;
  readonly name: string;
  readonly status: RoomChangeStatus;
}

export interface RoomComparison {
  readonly status: "ready" | "unknown";
  readonly rooms: readonly RoomChange[];
}

const MAX_ROOM_CELLS = 4 * 1024 * 1024;
const MAX_ROOM_WORK = 4 * 1024 * 1024;
const COORDINATE_OFFSET = 131_072;
const COORDINATE_STRIDE = 262_144;
const bit = (mask: Uint8Array, index: number): boolean =>
  (mask[index >>> 3]! & (1 << (index & 7))) !== 0;

interface RoomFootprint {
  readonly id: string;
  readonly name: string;
  readonly cells: ReadonlySet<number>;
}

const rasterRoom = (
  room: SceneModel["metadata"]["rooms"][number],
  origin: readonly [number, number],
  charge: (cells: number) => boolean,
): RoomFootprint | null => {
  if (!room.id || !Array.isArray(room.boundary) || room.boundary.length < 3
    || !room.identityVerified
    || room.boundary.some((point) => point.length !== 2 || !point.every(Number.isFinite))) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of room.boundary) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const left = Math.floor(minX);
  const top = Math.floor(minY);
  const right = Math.ceil(maxX);
  const bottom = Math.ceil(maxY);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const area = width * height;
  const scanWork = area + height * room.boundary.length;
  if (!Number.isSafeInteger(area) || area < 1 || area > MAX_ROOM_CELLS
    || !Number.isSafeInteger(scanWork) || !charge(scanWork)) return null;
  const cells = new Set<number>();
  for (let y = top; y < bottom; y += 1) {
    const scanY = y + 0.5;
    const intersections: number[] = [];
    for (let current = 0, previous = room.boundary.length - 1; current < room.boundary.length; previous = current++) {
      const [x1, y1] = room.boundary[current]!;
      const [x2, y2] = room.boundary[previous]!;
      if ((y1 > scanY) !== (y2 > scanY)) intersections.push(x1 + (scanY - y1) * (x2 - x1) / (y2 - y1));
    }
    intersections.sort((a, b) => a - b);
    for (let index = 0; index + 1 < intersections.length; index += 2) {
      const start = Math.max(left, Math.ceil(intersections[index]! - 0.5));
      const end = Math.min(right, Math.ceil(intersections[index + 1]! - 0.5));
      for (let x = start; x < end; x += 1) {
        const worldX = x + origin[0];
        const worldY = y + origin[1];
        if (Math.abs(worldX) > COORDINATE_OFFSET || Math.abs(worldY) > COORDINATE_OFFSET) return null;
        cells.add((worldY + COORDINATE_OFFSET) * COORDINATE_STRIDE + worldX + COORDINATE_OFFSET);
      }
    }
  }
  return cells.size ? { id: room.id, name: room.name, cells } : null;
};

const coverageObserves = (
  cell: number,
  coverage: NonNullable<SceneModel["metadata"]["coverage"]>,
  mask: Uint8Array,
): boolean => {
  const worldY = Math.floor(cell / COORDINATE_STRIDE) - COORDINATE_OFFSET;
  const worldX = cell % COORDINATE_STRIDE - COORDINATE_OFFSET;
  const x = worldX - coverage.originCells[0];
  const y = worldY - coverage.originCells[1];
  if (x < 0 || y < 0 || x >= coverage.spanCells[0] || y >= coverage.spanCells[1]) return false;
  return bit(mask, y * coverage.spanCells[0] + x);
};

/**
 * Compare stable room identities only inside a verified registered frame.
 * An absent room is reported added/removed only when both maps observed every
 * cell in the candidate footprint. Any missing evidence remains Unknown.
 */
export const compareRooms = (
  first: SceneModel,
  second: SceneModel,
  firstMask: Uint8Array | null,
  secondMask: Uint8Array | null,
  registered: boolean,
): RoomComparison => {
  const a = first.metadata.coverage;
  const b = second.metadata.coverage;
  const compatible = registered && firstMask !== null && secondMask !== null && a && b
    && a.status === "verified" && b.status === "verified" && a.diffEligible && b.diffEligible
    && a.metersPerCell === b.metersPerCell
    && a.metersPerCell === first.metadata.metersPerCell
    && b.metersPerCell === second.metadata.metersPerCell
    && a.originCells[0] === first.metadata.origin[0]
    && a.originCells[1] === first.metadata.origin[1]
    && b.originCells[0] === second.metadata.origin[0]
    && b.originCells[1] === second.metadata.origin[1]
    && a.spanCells[0] === first.metadata.span[0]
    && a.spanCells[1] === first.metadata.span[1]
    && b.spanCells[0] === second.metadata.span[0]
    && b.spanCells[1] === second.metadata.span[1]
    && firstMask.byteLength === Math.ceil(a.spanCells[0] * a.spanCells[1] / 8)
    && secondMask.byteLength === Math.ceil(b.spanCells[0] * b.spanCells[1] / 8);
  let work = 0;
  const charge = (count: number): boolean => {
    work += count;
    return work <= MAX_ROOM_WORK;
  };
  const oldRooms = new Map<string, RoomFootprint>();
  const newRooms = new Map<string, RoomFootprint>();
  let malformed = !first.metadata.roomIdentityAvailable || !second.metadata.roomIdentityAvailable;
  for (const room of first.metadata.rooms) {
    const footprint = rasterRoom(room, first.metadata.origin, charge);
    if (!footprint || oldRooms.has(room.id)) malformed = true;
    else oldRooms.set(room.id, footprint);
  }
  for (const room of second.metadata.rooms) {
    const footprint = rasterRoom(room, second.metadata.origin, charge);
    if (!footprint || newRooms.has(room.id)) malformed = true;
    else newRooms.set(room.id, footprint);
  }
  const rows: RoomChange[] = [];
  for (const id of [...new Set([...oldRooms.keys(), ...newRooms.keys()])].sort()) {
    const oldRoom = oldRooms.get(id);
    const newRoom = newRooms.get(id);
    const room = newRoom ?? oldRoom!;
    let status: RoomChangeStatus = "unknown";
    if (compatible && !malformed && a && b && firstMask && secondMask) {
      const cells = new Set([...(oldRoom?.cells ?? []), ...(newRoom?.cells ?? [])]);
      const observedInBoth = [...cells].every((cell) =>
        coverageObserves(cell, a, firstMask) && coverageObserves(cell, b, secondMask));
      if (observedInBoth) {
        if (!oldRoom) status = "added";
        else if (!newRoom) status = "removed";
        else status = sameCells(oldRoom.cells, newRoom.cells) ? "unchanged" : "changed";
      }
    }
    rows.push({ id, name: room.name, status });
  }
  if (!compatible || malformed) return { status: "unknown", rooms: rows.map((room) => ({ ...room, status: "unknown" })) };
  return { status: rows.some((room) => room.status === "unknown") ? "unknown" : "ready", rooms: rows };
};

const sameCells = (left: ReadonlySet<number>, right: ReadonlySet<number>): boolean =>
  left.size === right.size && [...left].every((cell) => right.has(cell));
