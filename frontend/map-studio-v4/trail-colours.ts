import type { RunTrail, TrailPoint } from "./run-history-data";
import type { Channel } from "./theme-probe";

export const TRAIL_WIDTH = 4;
export const TRAIL_EDGE = [17, 24, 39] as const;

/**
 * The whole clean from blue, where it started, to yellow, where the robot was
 * last. Lightness rises at every step, so the order reads without colour
 * vision, and every step keeps at least 3:1 against the dark edge around it.
 */
export const TRAIL_COLOURS: readonly Channel[] = [
  [52, 110, 235],
  [140, 92, 246],
  [217, 80, 200],
  [250, 112, 110],
  [255, 168, 50],
  [255, 230, 90],
];

/** The colour at a place in the clean, from 0 at its start to 1 at its end. */
export const trailColour = (progress: number): Channel => {
  const at = progress * (TRAIL_COLOURS.length - 1);
  const step = Math.min(TRAIL_COLOURS.length - 2, Math.floor(at));
  const mix = (channel: 0 | 1 | 2): number =>
    Math.round(TRAIL_COLOURS[step]![channel] + (TRAIL_COLOURS[step + 1]![channel] - TRAIL_COLOURS[step]![channel]) * (at - step));
  return [mix(0), mix(1), mix(2)];
};

/** Narrows the trail when zoomed out, so neighbouring passes keep floor between them. */
export const trailScale = (pixelsPerMeter: number): number => Math.min(1, Math.max(.5, pixelsPerMeter / 55));

const progressOf = new WeakMap<RunTrail, readonly (readonly number[])[]>();

/**
 * How far through the clean each point is, from 0 to 1, by distance travelled,
 * so a charge or a pause uses up no colours. A replay colours the part it
 * shows by the whole trail, so a stretch keeps its colour while the robot moves.
 */
export const trailProgress = (trail: RunTrail): readonly (readonly number[])[] => {
  const known = progressOf.get(trail);
  if (known) return known;
  let travelled = 0;
  const along = trail.segments.map((segment) => segment.map(([x, y], index) => {
    const previous = segment[index - 1];
    return previous ? travelled += Math.hypot(x - previous[0], y - previous[1]) : travelled;
  }));
  const progress = along.map((segment) => segment.map((value) => travelled ? value / travelled : 1));
  progressOf.set(trail, progress);
  return progress;
};

/** The steps the 2D painter splits the colours into; the GPU blends them. */
const STEPS = 24;

/**
 * Segments in runs of one colour, oldest first, for a painter that strokes
 * one colour at a time. Never joins two recorded segments.
 */
export const trailColourRuns = (segments: RunTrail["segments"], progress: readonly (readonly number[])[]):
{ readonly colour: Channel; readonly runs: TrailPoint[][] }[] => {
  const bands = Array.from({ length: STEPS }, (_, band) => ({ colour: trailColour(band / (STEPS - 1)), runs: [] as TrailPoint[][] }));
  const bandOf = (value: number): number => Math.min(STEPS - 1, Math.floor(value * STEPS));
  for (const [segmentIndex, segment] of segments.entries()) {
    if (!segment.length) continue;
    const marks = progress[segmentIndex]!;
    let band = bandOf(marks[0]!);
    let run = [segment[0]!];
    for (let index = 1; index < segment.length; index += 1) {
      const [from, to] = [segment[index - 1]!, segment[index]!];
      const [start, end] = [marks[index - 1]!, marks[index]!];
      while (band < bandOf(end)) {
        const fraction = ((band + 1) / STEPS - start) / (end - start);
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
