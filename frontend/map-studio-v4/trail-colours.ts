import type { TrailPoint } from "./run-history-data";
import type { Channel } from "./theme-probe";

export const TRAIL_WIDTH = 6;
export const TRAIL_EDGE = [17, 24, 39] as const;
export const TRAIL_ARROW_SPACING = 1.2;

/**
 * One hue, pale for earlier travel and deep for later, so the order reads
 * by lightness alone, with no colour vision needed. Every band keeps at
 * least 3:1 against the dark edge and chevrons drawn over it.
 */
export const TRAIL_COLOURS: readonly Channel[] = [
  [178, 222, 236],
  [140, 204, 226],
  [102, 184, 214],
  [66, 162, 201],
  [34, 139, 186],
  [11, 118, 168],
];

const distance = ([x, y]: TrailPoint, [nextX, nextY]: TrailPoint): number =>
  Math.hypot(nextX - x, nextY - y);

export const trailDistance = (segments: readonly (readonly TrailPoint[])[]): number =>
  segments.reduce((sum, segment) => sum + segment.reduce((length, point, index) =>
    index ? length + distance(segment[index - 1]!, point) : length, 0), 0);

/** Split at equal intervals of observed travel. Never join two recorded segments. */
export const trailColourRuns = (segments: readonly (readonly TrailPoint[])[]): TrailPoint[][][] => {
  const bands: TrailPoint[][][] = TRAIL_COLOURS.map(() => []);
  const total = trailDistance(segments);
  const last = bands.length - 1;
  const span = total / bands.length;
  let band = total ? 0 : last;
  let travelled = 0;
  for (const segment of segments) {
    if (!segment.length) continue;
    let run = [segment[0]!];
    for (let index = 1; index < segment.length; index += 1) {
      const from = segment[index - 1]!;
      const to = segment[index]!;
      const length = distance(from, to);
      const end = travelled + length;
      while (length && band < last && (band + 1) * span <= end) {
        const fraction = ((band + 1) * span - travelled) / length;
        const split: TrailPoint = [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
        run.push(split);
        bands[band++]!.push(run);
        run = [split];
      }
      const previous = run.at(-1)!;
      if (previous[0] !== to[0] || previous[1] !== to[1]) run.push(to);
      travelled = end;
    }
    bands[band]!.push(run);
  }
  return bands;
};
