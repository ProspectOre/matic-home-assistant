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
  metadata: SceneModel["metadata"],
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
  const origin = metadata.origin;
  if (!origin.every(Number.isSafeInteger) || left < 0 || top < 0
    || right > metadata.span[0] || bottom > metadata.span[1]
    || left + origin[0] < -COORDINATE_OFFSET || right + origin[0] > COORDINATE_OFFSET
    || top + origin[1] < -COORDINATE_OFFSET || bottom + origin[1] > COORDINATE_OFFSET) return null;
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

const unknownComparison = (first: SceneModel, second: SceneModel): RoomComparison => {
  const rooms = new Map<string, RoomChange>();
  for (const { id, name, identityVerified } of [...first.metadata.rooms, ...second.metadata.rooms]) {
    if (identityVerified) rooms.set(id, { id, name, status: "unknown" });
  }
  return { status: "unknown", rooms: [...rooms.values()].sort((left, right) => left.id.localeCompare(right.id)) };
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
  if (!compatible || !first.metadata.roomIdentityAvailable || !second.metadata.roomIdentityAvailable) {
    return unknownComparison(first, second);
  }
  let work = 0;
  const charge = (count: number): boolean => {
    work += count;
    return work <= MAX_ROOM_WORK;
  };
  const oldRooms = new Map<string, RoomFootprint>();
  const newRooms = new Map<string, RoomFootprint>();
  for (const room of first.metadata.rooms) {
    const footprint = rasterRoom(room, first.metadata, charge);
    if (!footprint || oldRooms.has(room.id)) return unknownComparison(first, second);
    oldRooms.set(room.id, footprint);
  }
  for (const room of second.metadata.rooms) {
    const footprint = rasterRoom(room, second.metadata, charge);
    if (!footprint || newRooms.has(room.id)) return unknownComparison(first, second);
    newRooms.set(room.id, footprint);
  }
  const observed = (footprint: RoomFootprint | undefined): boolean => {
    if (footprint) {
      for (const cell of footprint.cells) {
        if (!coverageObserves(cell, a, firstMask) || !coverageObserves(cell, b, secondMask)) return false;
      }
    }
    return true;
  };
  const rows: RoomChange[] = [];
  for (const id of [...new Set([...oldRooms.keys(), ...newRooms.keys()])].sort()) {
    const oldRoom = oldRooms.get(id);
    const newRoom = newRooms.get(id);
    const room = newRoom ?? oldRoom!;
    let status: RoomChangeStatus = "unknown";
    if (observed(oldRoom) && observed(newRoom)) {
      if (!oldRoom) status = first.metadata.roomInventoryComplete ? "added" : "unknown";
      else if (!newRoom) status = second.metadata.roomInventoryComplete ? "removed" : "unknown";
      else status = sameCells(oldRoom.cells, newRoom.cells) ? "unchanged" : "changed";
    }
    rows.push({ id, name: room.name, status });
  }
  return { status: rows.some((room) => room.status === "unknown") ? "unknown" : "ready", rooms: rows };
};

const sameCells = (left: ReadonlySet<number>, right: ReadonlySet<number>): boolean => {
  if (left.size !== right.size) return false;
  for (const cell of left) {
    if (!right.has(cell)) return false;
  }
  return true;
};
