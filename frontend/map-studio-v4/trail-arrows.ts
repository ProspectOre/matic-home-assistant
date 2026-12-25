import type { WorkspaceState } from "./contracts";
import { trailVisible } from "./renderer-overlays";
import type { MapPoint } from "./renderer-camera";
import type { RunTrail, TrailPoint } from "./run-history-data";
import { rgba, type CanvasPalette } from "./theme-probe";
import { TRAIL_EDGE, TRAIL_WIDTH, trailColour, trailProgress, trailScale } from "./trail-colours";
import { trailUpTo } from "./trail-path";

type Project = (x: number, y: number) => MapPoint | null;

interface Arrow {
  readonly from: TrailPoint;
  readonly to: TrailPoint;
  readonly progress: number;
}

/** Arrows sit this far apart along the path on screen, and never closer to each other. */
const ALONG_PIXELS = 80;
const APART_PIXELS = 44;
/** The closest spacing on the floor; wider ones double it, so zooming keeps arrows in place. */
const STEP_METERS = 0.3;
/** Half the stretch an arrow takes its direction from, so a small correction doesn't turn it. */
const REACH_METERS = 0.2;
/** The robot, or the replay's dot, covers the path this near the end. */
const CLEAR_METERS = 0.35;
const CLEAR_PIXELS = 16;

/** Where a path of these points is after `length` metres; `at` is the link to start looking from. */
const pointAt = (path: readonly TrailPoint[], lengths: readonly number[], length: number, at: number): TrailPoint => {
  let index = at;
  while (index > 1 && lengths[index - 1]! > length) index -= 1;
  while (index < path.length - 1 && lengths[index]! < length) index += 1;
  const [from, to] = [path[index - 1]!, path[index]!];
  const span = lengths[index]! - lengths[index - 1]!;
  const fraction = span ? Math.min(1, Math.max(0, (length - lengths[index - 1]!) / span)) : 0;
  return [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
};

/** Arrows every `step` metres along each segment `shown` of a trail, oldest first, leaving out tight turns. */
export const trailArrows = (trail: RunTrail, shown: RunTrail, step: number): Arrow[] => {
  const progress = trailProgress(trail);
  const arrows: Arrow[] = [];
  shown.segments.forEach((path, segment) => {
    const lengths = [0];
    for (let index = 1; index < path.length; index += 1) {
      lengths.push(lengths[index - 1]! + Math.hypot(path[index]![0] - path[index - 1]![0], path[index]![1] - path[index - 1]![1]));
    }
    const total = lengths.at(-1)!;
    let link = 1;
    for (let length = step; length + REACH_METERS <= total; length += step) {
      while (lengths[link]! < length) link += 1;
      const from = pointAt(path, lengths, length - REACH_METERS, link);
      const to = pointAt(path, lengths, length + REACH_METERS, link);
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) >= REACH_METERS * 1.9) {
        arrows.push({ from, to, progress: progress[segment]![link]! });
      }
    }
  });
  return arrows;
};

let kept: { readonly trail: RunTrail; readonly point: TrailPoint | null | undefined; readonly step: number; readonly shown: RunTrail; readonly arrows: readonly Arrow[] } | null = null;

/**
 * Arrowheads along the trail for the way the robot went. Where they would
 * crowd the older stays, so none disappears as the trail grows.
 */
export function drawTrailArrows(context: CanvasRenderingContext2D, state: WorkspaceState, palette: CanvasPalette,
  view: { readonly width: number; readonly height: number }, project: Project): void {
  if (!trailVisible(state)) return;
  const trail = state.trail!;
  const point = state.trailPoint;
  const shown = kept?.trail === trail && kept.point === point ? kept.shown : trailUpTo(trail, point);
  const end = shown.segments.at(-1)?.at(-1);
  const centre = end && project(end[0], end[1]);
  const [right, down] = end ? [project(end[0] + 1, end[1]), project(end[0], end[1] + 1)] : [];
  if (!end || !centre || !right || !down) return;
  const scale = Math.max(Math.hypot(right.x - centre.x, right.y - centre.y), Math.hypot(down.x - centre.x, down.y - centre.y));
  const step = STEP_METERS * 2 ** Math.max(0, Math.ceil(Math.log2(ALONG_PIXELS / scale / STEP_METERS)));
  if (kept?.shown !== shown || kept.step !== step) kept = { trail, point, step, shown, arrows: trailArrows(trail, shown, step) };
  const placed: MapPoint[] = [];
  context.save();
  context.lineJoin = "round";
  context.lineWidth = 2;
  for (const { from, to, progress } of kept.arrows) {
    const [tail, head] = [project(from[0], from[1]), project(to[0], to[1])];
    if (!tail || !head) continue;
    const [x, y] = [(tail.x + head.x) / 2, (tail.y + head.y) / 2];
    if (x < 0 || y < 0 || x > view.width || y > view.height
      || placed.some((other) => Math.hypot(x - other.x, y - other.y) < APART_PIXELS)) continue;
    placed.push({ x, y });
    if (Math.hypot(x - centre.x, y - centre.y) < Math.max(CLEAR_PIXELS, CLEAR_METERS * scale)) continue;
    const size = 2.5 + TRAIL_WIDTH * trailScale(scale) / 2;
    context.save();
    context.translate(x, y);
    context.rotate(Math.atan2(head.y - tail.y, head.x - tail.x));
    context.beginPath();
    context.moveTo(size * 1.4, 0);
    context.lineTo(-size, -size);
    context.lineTo(-size, size);
    context.closePath();
    context.strokeStyle = rgba(palette.forced ? palette.plate : TRAIL_EDGE, 1);
    context.stroke();
    context.fillStyle = rgba(palette.forced ? palette.text : trailColour(progress), 1);
    context.fill();
    context.restore();
  }
  context.restore();
}
