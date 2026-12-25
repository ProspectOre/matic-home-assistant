import type { TrailPoint } from "./run-history-data";
import type { Channel } from "./theme-probe";

/** The trail's width where the robot was last, and once that stretch has settled. */
export const TRAIL_WIDTH = 6;
export const TRAIL_SETTLED_WIDTH = 2;
export const TRAIL_EDGE = [17, 24, 39] as const;
/** How long a stretch takes to settle, by the robot's clock. */
export const TRAIL_SETTLE_SECONDS = 120;
/** The distance that stands for that time on a trail without usable times. */
const SETTLE_METERS = 24;

/**
 * A stretch cools from amber, where the robot was last, to violet, where it
 * stays: settled travel first, newest last. Lightness rises at every step, so
 * new reads from old without colour vision, and every step keeps at least 3:1
 * against the dark edge drawn around it.
 */
export const TRAIL_COLOURS: readonly Channel[] = [
  [130, 92, 214],
  [190, 78, 190],
  [240, 100, 110],
  [255, 176, 40],
];

/** The colour of a stretch by its age: 0 where the robot was last, 1 and over once settled. */
export const trailColour = (age: number): Channel => {
  const at = (1 - Math.min(1, age)) * (TRAIL_COLOURS.length - 1);
  const step = Math.min(TRAIL_COLOURS.length - 2, Math.floor(at));
  const mix = (channel: 0 | 1 | 2): number =>
    Math.round(TRAIL_COLOURS[step]![channel] + (TRAIL_COLOURS[step + 1]![channel] - TRAIL_COLOURS[step]![channel]) * (at - step));
  return [mix(0), mix(1), mix(2)];
};

/** The width of a stretch by its age, as trailColour. */
export const trailWidth = (age: number): number =>
  TRAIL_WIDTH + (TRAIL_SETTLED_WIDTH - TRAIL_WIDTH) * Math.min(1, age);

/** Narrows the trail when zoomed out, so neighbouring passes keep floor between them. */
export const trailScale = (pixelsPerMeter: number): number => Math.min(1, Math.max(.5, pixelsPerMeter / 55));

type Segments = readonly (readonly TrailPoint[])[];

const distance = ([x, y]: TrailPoint, [nextX, nextY]: TrailPoint): number =>
  Math.hypot(nextX - x, nextY - y);

/**
 * How long before the trail's end the robot was at each point, 0 at the end
 * and 1 when a stretch has settled. A trail holding a point without a time,
 * or times that run backwards or don't move, is measured by distance instead.
 */
export const trailAges = (segments: Segments): number[][] => {
  const points = segments.flat();
  const times = points.map((point) => point[2]);
  const timed = times.length > 1 && times.every((at, index) =>
    typeof at === "number" && (index === 0 || at >= (times[index - 1] as number)));
  const end = timed ? times.at(-1) as number : 0;
  if (timed && end > (times[0] as number)) {
    return segments.map((segment) => segment.map((point) => (end - (point[2] as number)) / TRAIL_SETTLE_SECONDS));
  }
  let travelled = 0;
  const along = segments.map((segment) => segment.map((point, index) =>
    index ? travelled += distance(segment[index - 1]!, point) : travelled));
  return along.map((segment) => segment.map((value) => (travelled - value) / SETTLE_METERS));
};

/** The steps the 2D painter splits a cooling stretch into; the GPU blends them. */
const STEPS = 12;

/**
 * The trail in runs of one age, oldest first, for a painter that strokes one
 * colour and width at a time. Never joins two recorded segments.
 */
export const trailAgeRuns = (segments: Segments): { readonly age: number; readonly runs: TrailPoint[][] }[] => {
  const bands = Array.from({ length: STEPS + 1 }, (_, band) => ({ age: 1 - band / STEPS, runs: [] as TrailPoint[][] }));
  const ages = trailAges(segments);
  const bandOf = (age: number): number => age > 1 ? 0 : Math.min(STEPS, 1 + Math.floor((1 - age) * STEPS));
  for (const [segmentIndex, segment] of segments.entries()) {
    if (!segment.length) continue;
    const marks = ages[segmentIndex]!;
    let band = bandOf(marks[0]!);
    let run = [segment[0]!];
    for (let index = 1; index < segment.length; index += 1) {
      const [from, to] = [segment[index - 1]!, segment[index]!];
      const [start, end] = [marks[index - 1]!, marks[index]!];
      // The next band starts where the age falls to 1 - band / STEPS.
      while (band < bandOf(end)) {
        const fraction = start > end ? (start - (1 - band / STEPS)) / (start - end) : 0;
        const split: TrailPoint = [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
        run.push(split);
        bands[band++]!.runs.push(run);
        run = [split];
      }
      const previous = run.at(-1)!;
      if (previous[0] !== to[0] || previous[1] !== to[1]) run.push(to);
    }
    bands[band]!.runs.push(run);
  }
  return bands.filter(({ runs }) => runs.length);
};
