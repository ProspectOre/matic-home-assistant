import type { TrailPoint } from "./run-history-data";
import type { Channel } from "./theme-probe";

export const TRAIL_WIDTH = 6;
export const TRAIL_EDGE = [17, 24, 39] as const;

/**
 * Travel time from violet, dim, to yellow, bright: the brightest stretch is
 * where the robot was last. Lightness rises at every step, so the order
 * reads without colour vision, and every band keeps at least 3:1 against
 * the dark edge drawn around it.
 */
export const TRAIL_COLOURS: readonly Channel[] = [
  [124, 77, 201],
  [168, 72, 196],
  [206, 70, 170],
  [232, 82, 132],
  [246, 110, 92],
  [252, 146, 60],
  [253, 186, 48],
  [248, 228, 92],
];

type Segments = readonly (readonly TrailPoint[])[];

const distance = ([x, y]: TrailPoint, [nextX, nextY]: TrailPoint): number =>
  Math.hypot(nextX - x, nextY - y);

/**
 * How far through the trail each point is, from 0 to 1, by the time the robot
 * was there. A trail holding a point without a time, or times that run
 * backwards or don't move, is measured by distance travelled instead.
 */
export const trailProgress = (segments: Segments): number[][] => {
  const points = segments.flat();
  const times = points.map((point) => point[2]);
  const timed = times.length > 1 && times.every((at, index) =>
    typeof at === "number" && (index === 0 || at >= (times[index - 1] as number)));
  const first = timed ? times[0] as number : 0;
  const span = timed ? (times.at(-1) as number) - first : 0;
  if (span > 0) return segments.map((segment) => segment.map((point) => ((point[2] as number) - first) / span));
  let travelled = 0;
  const along = segments.map((segment) => segment.map((point, index) =>
    index ? travelled += distance(segment[index - 1]!, point) : travelled));
  return along.map((segment) => segment.map((value) => travelled ? value / travelled : 1));
};

/** Split into the colour bands by progress. Never join two recorded segments. */
export const trailColourRuns = (segments: Segments): TrailPoint[][][] => {
  const bands: TrailPoint[][][] = TRAIL_COLOURS.map(() => []);
  const progress = trailProgress(segments);
  const last = bands.length - 1;
  const bandOf = (value: number): number => Math.min(last, Math.floor(value * bands.length));
  for (const [segmentIndex, segment] of segments.entries()) {
    if (!segment.length) continue;
    const marks = progress[segmentIndex]!;
    let band = bandOf(marks[0]!);
    let run = [segment[0]!];
    for (let index = 1; index < segment.length; index += 1) {
      const from = segment[index - 1]!;
      const to = segment[index]!;
      const [start, end] = [marks[index - 1]!, marks[index]!];
      while (band < last && (band + 1) / bands.length <= end) {
        const fraction = end > start ? ((band + 1) / bands.length - start) / (end - start) : 0;
        const split: TrailPoint = [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
        run.push(split);
        bands[band++]!.push(run);
        run = [split];
      }
      const previous = run.at(-1)!;
      if (previous[0] !== to[0] || previous[1] !== to[1]) run.push(to);
    }
    bands[band]!.push(run);
  }
  return bands;
};
