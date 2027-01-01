import type { AreaCircle, MapRoom } from "./backend-contracts";

const TAU = Math.PI * 2;
const angle = (value: number): number => ((value % TAU) + TAU) % TAU;

/** A stretch of one circle's edge that no other circle covers, in radians. */
export interface ExposedArc {
  readonly circle: AreaCircle;
  readonly start: number;
  readonly end: number;
}

/** The outer edge of circles taken together, inner overlaps left out. */
export const exposedArcs = (circles: readonly AreaCircle[]): readonly ExposedArc[] => {
  const arcs: ExposedArc[] = [];
  for (let i = 0; i < circles.length; i += 1) {
    const circle = circles[i]!;
    const intervals: [number, number][] = [];
    let fullyCovered = false;
    for (let j = 0; j < circles.length; j += 1) {
      if (i === j) continue;
      const other = circles[j]!;
      const dx = other.x - circle.x, dy = other.y - circle.y;
      // Most pairs in a long brush stroke are nowhere near one another.
      const reach = circle.radius + other.radius;
      if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) continue;
      const distance = Math.hypot(dx, dy);
      if (distance >= reach) continue;
      if (distance <= Math.abs(circle.radius - other.radius)) {
        if (other.radius > circle.radius || (other.radius === circle.radius && j < i)) {
          fullyCovered = true;
          break;
        }
        continue;
      }
      const center = Math.atan2(dy, dx);
      const half = Math.acos(Math.max(-1, Math.min(1,
        (circle.radius ** 2 + distance ** 2 - other.radius ** 2) / (2 * circle.radius * distance))));
      const start = angle(center - half), end = angle(center + half);
      if (start <= end) intervals.push([start, end]);
      else { intervals.push([start, TAU]); intervals.push([0, end]); }
    }
    if (fullyCovered) continue;
    intervals.sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [start, end] of intervals) {
      if (start > cursor) arcs.push({ circle, start: cursor, end: start });
      cursor = Math.max(cursor, end);
    }
    if (cursor < TAU) arcs.push({ circle, start: cursor, end: TAU });
  }
  return arcs;
};

// Each edit replaces the immutable circles array. Status and camera updates
// can reuse its measurement without keeping old drafts or floor plans alive.
const measuredAreas = new WeakMap<readonly AreaCircle[], number>();

/** Area of the union of the robot-cleanable circles, in square map metres. */
export const circleUnionArea = (circles: readonly AreaCircle[]): number => {
  const measured = measuredAreas.get(circles);
  if (measured !== undefined) return measured;
  let area = 0;
  // Green's theorem over each exposed circular arc. Translate the origin to
  // keep the center terms numerically stable for large map coordinates.
  const originX = circles[0]?.x ?? 0, originY = circles[0]?.y ?? 0;
  for (const { circle, start, end } of exposedArcs(circles)) {
    const x = circle.x - originX, y = circle.y - originY, r = circle.radius;
    area += .5 * (r * x * (Math.sin(end) - Math.sin(start))
      + r * y * (Math.cos(start) - Math.cos(end)) + r * r * (end - start));
  }
  const result = Math.max(0, area);
  measuredAreas.set(circles, result);
  return result;
};

const inside = (x: number, y: number, boundary: MapRoom["boundary"]): boolean => {
  let result = false;
  for (let i = 0, j = boundary.length - 1; i < boundary.length; j = i++) {
    const [xi, yi] = boundary[i]!, [xj, yj] = boundary[j]!;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) result = !result;
  }
  return result;
};

const segmentDistance = (x: number, y: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax, dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
};

interface RoomBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const roomBounds = new WeakMap<MapRoom["boundary"], RoomBounds>();

const boundsOf = ({ boundary }: MapRoom): RoomBounds => {
  const known = roomBounds.get(boundary);
  if (known) return known;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of boundary) {
    minX = Math.min(x, minX);
    maxX = Math.max(x, maxX);
    minY = Math.min(y, minY);
    maxY = Math.max(y, maxY);
  }
  const bounds = { minX, maxX, minY, maxY };
  roomBounds.set(boundary, bounds);
  return bounds;
};

const circleTouchesRoom = (circle: AreaCircle, room: MapRoom, bounds: RoomBounds): boolean => {
  if (circle.x + circle.radius < bounds.minX || circle.x - circle.radius > bounds.maxX
    || circle.y + circle.radius < bounds.minY || circle.y - circle.radius > bounds.maxY) return false;
  if (inside(circle.x, circle.y, room.boundary)) return true;
  for (let i = 0; i < room.boundary.length; i += 1) {
    const [ax, ay] = room.boundary[i]!, [bx, by] = room.boundary[(i + 1) % room.boundary.length]!;
    if (segmentDistance(circle.x, circle.y, ax, ay, bx, by) <= circle.radius) return true;
  }
  return false;
};

// Undo can revisit an old drawing after rooms have been renamed or remapped.
const coverage = new WeakMap<readonly MapRoom[], WeakMap<readonly AreaCircle[], readonly MapRoom[]>>();

/** Rooms touched by at least one inscribed circle used by the robot. */
export const roomsTouchedByCircles = (circles: readonly AreaCircle[], rooms: readonly MapRoom[]): readonly MapRoom[] => {
  let byDrawing = coverage.get(rooms);
  if (!byDrawing) coverage.set(rooms, byDrawing = new WeakMap());
  const known = byDrawing.get(circles);
  if (known) return known;
  const covered = rooms.filter((room) => {
    if (room.boundary.length < 3) return false;
    const bounds = boundsOf(room);
    return circles.some((circle) => circleTouchesRoom(circle, room, bounds));
  });
  byDrawing.set(circles, covered);
  return covered;
};
