import type { WorkspaceState } from "./contracts";
import type { RouteMarks } from "./photo-route-marks";
import type { MapPoint } from "./renderer-layers";
import { rgba, type CanvasPalette } from "./theme-probe";

/** Half the camera's horizontal field of view (about 70°). */
const HALF_VIEW = (35 * Math.PI) / 180;
/** How far the drawn view reaches, in metres; a hint of direction, not the camera's range. */
export const VIEW_REACH = 1.2;
/** The view of the spot being adjusted reaches at least this many pixels, clear of its pin, however far out the map is. */
export const AIM_REACH = 64;
/** Radius of a stop's number, in pixels. */
const BADGE = 12;

type ProjectMeters = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

interface Mark {
  readonly x: number;
  readonly y: number;
  readonly heading: number;
  readonly name: string;
}

/** Saved spots and the trip being built are drawn while Photos is open, on the live map they were read for. */
export const photoMarksVisible = (state: WorkspaceState): boolean => {
  const marks = state.photoMarks;
  return state.workflow === "photos" && state.dataMode === "live" && !!marks
    && (marks.viewpoints.length > 0 || !!marks.route)
    && marks.mapSessionKey === state.resources.entry?.mapSessionKey;
};

/**
 * Each saved spot as a pin with its name and a wedge for the camera's view,
 * which gives way to the trip's own spots while one is being built.
 * Points are projected in metres, so the wedge follows the map's mirrored X
 * and any tilt without computing a screen angle.
 */
export function drawViewpoints(
  context: CanvasRenderingContext2D,
  state: WorkspaceState,
  palette: CanvasPalette,
  project: ProjectMeters,
): void {
  if (!photoMarksVisible(state)) return;
  const { viewpoints, route } = state.photoMarks!;
  context.save();
  context.font = "600 12px system-ui, sans-serif";
  // Room names leave the shared context centred; names sit to the pin's right.
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  if (route) drawClosed(context, project, route);
  for (const viewpoint of viewpoints) drawMark(context, palette, project, viewpoint, !route?.stops.length);
  if (route) drawStops(context, palette, project, route);
  context.restore();
}

function drawMark(context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters, mark: Mark, view: boolean): void {
  const pin = project(mark.x, mark.y, 2, false);
  if (!pin) return;
  if (view) drawView(context, palette, project, mark);
  context.beginPath();
  context.arc(pin.x, pin.y, 6, 0, Math.PI * 2);
  context.fillStyle = rgba(palette.accent, 1);
  context.fill();
  context.lineWidth = 2.5;
  context.strokeStyle = rgba(palette.plate, 1);
  context.stroke();
  context.lineWidth = 4;
  context.strokeStyle = rgba(palette.plate, 0.95);
  context.strokeText(mark.name, pin.x + 10, pin.y);
  context.fillStyle = rgba(palette.text, 1);
  context.fillText(mark.name, pin.x + 10, pin.y);
}

/** The camera's view from a spot, bolder for the one being adjusted. */
function drawView(
  context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters,
  { x, y, heading }: Pick<Mark, "x" | "y" | "heading">, active = false,
): void {
  const pin = project(x, y, 2, false);
  const ahead = project(x + VIEW_REACH * Math.cos(heading), y + VIEW_REACH * Math.sin(heading), 2, false);
  if (!pin || !ahead) return;
  const reach = active ? VIEW_REACH * Math.max(1, AIM_REACH / (Math.hypot(ahead.x - pin.x, ahead.y - pin.y) || AIM_REACH)) : VIEW_REACH;
  const arc = [-HALF_VIEW, -HALF_VIEW / 2, 0, HALF_VIEW / 2, HALF_VIEW].map((offset) =>
    project(x + reach * Math.cos(heading + offset), y + reach * Math.sin(heading + offset), 2, false));
  if (!arc.every(Boolean)) return;
  context.beginPath();
  context.moveTo(pin.x, pin.y);
  for (const point of arc) context.lineTo(point!.x, point!.y);
  context.closePath();
  context.fillStyle = rgba(palette.accent, active ? 0.36 : 0.22);
  context.fill();
  context.lineWidth = active ? 2 : 1.5;
  context.strokeStyle = rgba(palette.accent, 0.9);
  context.stroke();
}

/** Shade the rooms where photos are off. */
function drawClosed(context: CanvasRenderingContext2D, project: ProjectMeters, route: RouteMarks): void {
  for (const outline of route.closed) {
    const points = outline.map(([x, y]) => project(x, y, 0, false));
    if (points.length < 3 || !points.every(Boolean)) continue;
    context.beginPath();
    points.forEach((point, index) => index ? context.lineTo(point!.x, point!.y) : context.moveTo(point!.x, point!.y));
    context.closePath();
    context.fillStyle = "rgb(20 22 24 / .42)";
    context.fill();
  }
}

/** The spots in visiting order: a line through them, each with its camera view and, among several, its number. */
function drawStops(context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters, route: RouteMarks): void {
  const placed = route.stops.map((stop, index) => {
    const pin = project(stop.x, stop.y, 2, false);
    // The same spot again: put the next number beside the first.
    const repeat = route.stops.slice(0, index).filter((other) => other.x === stop.x && other.y === stop.y).length;
    return pin && { stop, number: index + 1, x: pin.x + repeat * BADGE * 2.2, y: pin.y };
  }).filter((mark) => mark !== null);
  for (const { stop } of placed) {
    if (stop.heading === null) continue;
    for (let turn = 0; turn < stop.count; turn += 1) {
      drawView(context, palette, project, { x: stop.x, y: stop.y, heading: stop.heading + (turn * 2 * Math.PI) / stop.count }, stop.active);
    }
  }
  for (const [width, color] of [[6, rgba(palette.plate, 0.9)], [3, rgba(palette.accent, 1)]] as const) {
    context.beginPath();
    placed.forEach((mark, index) => index ? context.lineTo(mark.x, mark.y) : context.moveTo(mark.x, mark.y));
    context.lineWidth = width;
    context.strokeStyle = color;
    context.stroke();
  }
  context.textAlign = "center";
  for (const { stop, number, x, y } of placed) {
    context.beginPath();
    context.arc(x, y, stop.active ? BADGE + 3 : BADGE, 0, Math.PI * 2);
    context.fillStyle = rgba(palette.accent, 1);
    context.fill();
    context.lineWidth = stop.active ? 3.5 : 2.5;
    context.strokeStyle = rgba(palette.plate, 1);
    context.stroke();
    if (placed.length < 2) continue;
    context.fillStyle = rgba(palette.onAccent, 1);
    context.fillText(String(number), x, y + 0.5);
  }
}
