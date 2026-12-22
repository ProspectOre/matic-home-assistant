import type { WorkspaceState } from "./contracts";
import type { RoomOutline, RouteMarks } from "./photo-route-marks";
import type { MapPoint } from "./renderer-layers";
import { rgba, type CanvasPalette } from "./theme-probe";

/** Half the camera's horizontal field of view (about 70°). */
const HALF_VIEW = (35 * Math.PI) / 180;
/** How far the drawn view reaches, in metres; a hint of direction, not the camera's range. */
const VIEW_REACH = 1.2;
/** Radius of a stop's number, in pixels. */
const BADGE = 12;

type ProjectMeters = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

interface Mark {
  readonly x: number;
  readonly y: number;
  readonly heading: number;
  /** Saved viewpoints are labelled; the one being placed is dashed and unnamed. */
  readonly name: string | null;
}

/** Saved viewpoints, one being placed and the check being built are drawn while Photos is open, on the live map they were read for. */
export const photoMarksVisible = (state: WorkspaceState): boolean => {
  const marks = state.photoMarks;
  return state.workflow === "photos" && state.dataMode === "live" && !!marks
    && (marks.viewpoints.length > 0 || !!marks.draft?.spot || !!marks.route)
    && marks.mapSessionKey === state.resources.entry?.mapSessionKey;
};

/**
 * Each viewpoint as a pin with a wedge for the camera's view and its name.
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
  const { viewpoints, draft, route } = state.photoMarks!;
  context.save();
  context.font = "600 12px system-ui, sans-serif";
  // Room names leave the shared context centred; names sit to the pin's right.
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  if (route) drawRooms(context, palette, project, route);
  for (const viewpoint of viewpoints) drawMark(context, palette, project, viewpoint);
  if (draft?.spot) drawMark(context, palette, project, { ...draft.spot, heading: draft.heading, name: null });
  if (route) drawStops(context, palette, project, route);
  context.restore();
}

function drawMark(context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters, mark: Mark): void {
  const pin = project(mark.x, mark.y, 2, false);
  if (!pin) return;
  const placing = mark.name === null;
  drawView(context, palette, project, mark, placing);
  context.beginPath();
  context.arc(pin.x, pin.y, placing ? 8 : 6, 0, Math.PI * 2);
  context.fillStyle = rgba(placing ? palette.plate : palette.accent, 1);
  context.fill();
  context.lineWidth = placing ? 3 : 2.5;
  context.strokeStyle = rgba(placing ? palette.accent : palette.plate, 1);
  context.stroke();
  if (placing) return;
  context.lineWidth = 4;
  context.strokeStyle = rgba(palette.plate, 0.95);
  context.strokeText(mark.name!, pin.x + 10, pin.y);
  context.fillStyle = rgba(palette.text, 1);
  context.fillText(mark.name!, pin.x + 10, pin.y);
}

/** The camera's view from a spot, dashed while the spot is still being chosen. */
function drawView(
  context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters,
  { x, y, heading }: Pick<Mark, "x" | "y" | "heading">, placing: boolean,
): void {
  const pin = project(x, y, 2, false);
  const arc = [-HALF_VIEW, -HALF_VIEW / 2, 0, HALF_VIEW / 2, HALF_VIEW].map((offset) =>
    project(x + VIEW_REACH * Math.cos(heading + offset), y + VIEW_REACH * Math.sin(heading + offset), 2, false));
  if (!pin || !arc.every(Boolean)) return;
  context.setLineDash(placing ? [5, 4] : []);
  context.beginPath();
  context.moveTo(pin.x, pin.y);
  for (const point of arc) context.lineTo(point!.x, point!.y);
  context.closePath();
  context.fillStyle = rgba(palette.accent, placing ? 0.32 : 0.22);
  context.fill();
  context.lineWidth = placing ? 2 : 1.5;
  context.strokeStyle = rgba(palette.accent, 0.9);
  context.stroke();
  context.setLineDash([]);
}

/** Tint the check's rooms in the accent and shade the rooms where photos are off. */
function drawRooms(context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters, route: RouteMarks): void {
  const trace = (outline: RoomOutline): boolean => {
    const points = outline.map(([x, y]) => project(x, y, 0, false));
    if (points.length < 3 || !points.every(Boolean)) return false;
    context.beginPath();
    points.forEach((point, index) => index ? context.lineTo(point!.x, point!.y) : context.moveTo(point!.x, point!.y));
    context.closePath();
    return true;
  };
  for (const outline of route.closed) {
    if (!trace(outline)) continue;
    context.fillStyle = "rgb(20 22 24 / .42)";
    context.fill();
  }
  for (const outline of new Set(route.stops.map((stop) => stop.outline))) {
    if (!trace(outline)) continue;
    context.fillStyle = rgba(palette.accent, 0.14);
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = rgba(palette.accent, 0.9);
    context.stroke();
  }
}

/** The stops in visiting order: a line through them, each with its number and camera view. */
function drawStops(context: CanvasRenderingContext2D, palette: CanvasPalette, project: ProjectMeters, route: RouteMarks): void {
  const placed = route.stops.map((stop, index) => {
    const pin = project(stop.x, stop.y, 2, false);
    // The same room again: put the next number beside the first.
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
    context.fillStyle = rgba(palette.onAccent, 1);
    context.fillText(String(number), x, y + 0.5);
  }
}
