// Where the live trail breaks and which of its points it keeps: the rules of
// trail_path.py, so the trail this browser grows matches the one a reload
// returns. Both are held to tests/fixtures/trail_path_v1.json.
import type { RobotPose } from "./renderer-overlays";
import type { RunTrail, TrailPoint } from "./run-history-data";

const TRAIL_STEP_METERS = 0.06;
const TRAIL_TURN_STEP_METERS = 0.02;
const TURN = Math.PI / 12;
const TRAIL_JUMP_METERS = 1;
const TRAIL_GAP_SECONDS = 8;

/** Whether a kept pose begins a new segment: a jump, or a stretch the robot went unseen. */
export const startsSegment = (last: TrailPoint, lastSeen: number | null, point: TrailPoint, seen: number | null): boolean =>
  Math.hypot(point[0] - last[0], point[1] - last[1]) > TRAIL_JUMP_METERS || wentUnseen(lastSeen, seen);

/** Whether the robot was unseen too long for the path between to be known. */
export const wentUnseen = (lastSeen: number | null, seen: number | null): boolean =>
  lastSeen !== null && seen !== null && seen - lastSeen > TRAIL_GAP_SECONDS;

/**
 * Keep finer position detail when the robot turns, backs along its last kept
 * step or steps aside from it (leaves_line in trail_path.py).
 */
export const keepTrailPoint = (previous: TrailPoint | undefined, last: TrailPoint, x: number, y: number, heading: number | null): boolean => {
  const delta = last[3] !== undefined && heading !== null ? Math.abs(last[3] - heading) : 0;
  const turned = Math.min(delta, Math.abs(2 * Math.PI - delta)) >= TURN;
  const [px, py] = [x - last[0], y - last[1]];
  if (Math.hypot(px, py) >= (turned ? TRAIL_TURN_STEP_METERS : TRAIL_STEP_METERS)) return true;
  if (!previous) return false;
  const [dx, dy] = [last[0] - previous[0], last[1] - previous[1]];
  const length = Math.hypot(dx, dy);
  return length > 0 && ((px * dx + py * dy) / length <= -TRAIL_TURN_STEP_METERS
    || Math.abs(px * dy - py * dx) / length >= TRAIL_TURN_STEP_METERS);
};

/** Two timed, near-adjacent poses must both face against travel to mark backing. */
export const backingUp = (from: TrailPoint, to: TrailPoint): boolean => {
  if (typeof from[2] !== "number" || typeof to[2] !== "number" || from[3] === undefined || to[3] === undefined) return false;
  const elapsed = to[2] - from[2];
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  if (elapsed < 0 || elapsed > 2 || length < 0.025 || length > 0.3 || Math.cos(to[3] - from[3]) < 0.9) return false;
  const opposite = (heading: number) => dx * Math.cos(heading) + dy * Math.sin(heading) <= -0.75 * length;
  return opposite(from[3]) && opposite(to[3]);
};

const trailBacking = new WeakMap<RunTrail, readonly (readonly boolean[])[] | null>();

/** Flags each edge independently, leaving gaps and ambiguous headings unmarked. */
export const backingLinks = (trail: RunTrail): readonly (readonly boolean[])[] | null => {
  if (trailBacking.has(trail)) return trailBacking.get(trail)!;
  const links = trail.segments.map((segment) => segment.slice(1).map((point, index) => backingUp(segment[index]!, point)));
  const result = links.some((segment) => segment.includes(true)) ? links : null;
  trailBacking.set(trail, result);
  return result;
};

/** A past trail up to the point its scrubber is on, so it grows and shrinks with it; the trail itself without one, or at its end. */
export const trailUpTo = (trail: RunTrail, point: TrailPoint | null | undefined): RunTrail => {
  const last = point && point !== trail.segments.flat().at(-1) ? trail.segments.findIndex((segment) => segment.includes(point)) : -1;
  return last < 0 ? trail : { ...trail, segments: trail.segments.slice(0, last + 1).map((segment, index) =>
    index === last ? segment.slice(0, segment.indexOf(point!) + 1) : segment) };
};

/**
 * Where the robot was at the replay's position, turned the way it faced. A
 * trail recorded without headings turns it the way it drove; a lone point has
 * neither.
 */
export const replayPose = (trail: RunTrail, point: TrailPoint | null | undefined): RobotPose | null => {
  const reached = trailUpTo(trail, point).segments.filter((segment) => segment.length).at(-1);
  if (!reached) return null;
  const [x, y, , heading] = reached.at(-1)!;
  const [from, to] = reached.length > 1 ? reached.slice(-2) : trail.segments.find((segment) => segment[0] === reached[0])!;
  return { position: [x, y], heading: heading ?? (to ? Math.atan2(to[1] - from![1], to[0] - from![0]) : null), replay: true };
};

/** Squared distance from a point to the segment between its kept neighbours. */
const weight = (point: TrailPoint, first: TrailPoint, last: TrailPoint): number => {
  const dx = last[0] - first[0], dy = last[1] - first[1];
  const px = point[0] - first[0], py = point[1] - first[1];
  const length = dx * dx + dy * dy;
  const along = length ? Math.min(1, Math.max(0, (px * dx + py * dy) / length)) : 0;
  const ex = px - along * dx, ey = py - along * dy;
  return ex * ex + ey * ey;
};

// [backing priority, weight, index, previous, following], as in trail_path.py.
type Entry = readonly [number, number, number, number, number];
const before = (a: Entry, b: Entry): boolean => {
  for (let field = 0; field < a.length; field += 1) if (a[field] !== b[field]) return a[field]! < b[field]!;
  return false;
};

/** A binary min-heap, as heapq; any order of equal-ranked pops gives the same result. */
class Heap {
  readonly #items: Entry[] = [];
  push(entry: Entry): void {
    const items = this.#items;
    let at = items.push(entry) - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!before(items[at]!, items[parent]!)) break;
      [items[at], items[parent]] = [items[parent]!, items[at]!];
      at = parent;
    }
  }
  pop(): Entry {
    const items = this.#items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length) {
      items[0] = last;
      for (let at = 0; ;) {
        const left = 2 * at + 1, right = left + 1;
        let least = at;
        if (left < items.length && before(items[left]!, items[least]!)) least = left;
        if (right < items.length && before(items[right]!, items[least]!)) least = right;
        if (least === at) break;
        [items[at], items[least]] = [items[least]!, items[at]!];
        at = least;
      }
    }
    return top;
  }
}

/**
 * Keeps at most `limit` points, removing the least shape-defining first, as
 * trail_path.thin_segments does: keep each segment's ends, then favour points
 * that prove backing. Among points with equal weight, remove the oldest first.
 */
export const thinSegments = (segments: readonly (readonly TrailPoint[])[], limit: number): TrailPoint[][] => {
  let paths = segments.filter((segment) => segment.length > 0);
  let ends = 0;
  let first = paths.length;
  while (first && ends + Math.min(2, paths[first - 1]!.length) <= limit) {
    first -= 1;
    ends += Math.min(2, paths[first]!.length);
  }
  paths = paths.slice(first);
  const points = paths.flat();
  let remaining = points.length;
  if (remaining <= limit) return paths.map((path) => [...path]);
  const previous = points.map((_, index) => index - 1);
  const following = points.map((_, index) => index + 1);
  const candidate = new Array<boolean>(points.length).fill(false);
  let start = 0;
  for (const path of paths) {
    for (let index = start + 1; index < start + path.length - 1; index += 1) candidate[index] = true;
    start += path.length;
  }
  const backing = candidate.map((interior, index) => Number(interior
    && (backingUp(points[index - 1]!, points[index]!) || backingUp(points[index]!, points[index + 1]!))));
  const removed = new Array<boolean>(points.length).fill(false);
  const weighed = (index: number): Entry => {
    const [p, f] = [previous[index]!, following[index]!];
    return [backing[index]!, weight(points[index]!, points[p]!, points[f]!), index, p, f];
  };
  const heap = new Heap();
  candidate.forEach((interior, index) => { if (interior) heap.push(weighed(index)); });
  while (remaining > limit) {
    const [, , index, p, f] = heap.pop();
    if (removed[index] || previous[index] !== p || following[index] !== f) continue;
    removed[index] = true;
    remaining -= 1;
    following[p] = f;
    previous[f] = p;
    for (const neighbour of [p, f]) if (candidate[neighbour]) heap.push(weighed(neighbour));
  }
  start = 0;
  return paths.map((path) => {
    const kept = path.filter((_, offset) => !removed[start + offset]);
    start += path.length;
    return kept;
  });
};
