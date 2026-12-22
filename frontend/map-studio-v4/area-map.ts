import { circleUnionArea, exposedArcs, type ExposedArc } from "./area-review-metrics";
import type { AreaCircle, SavedArea } from "./backend-contracts";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { heldReasonKey } from "./state";
import { rgba, type CanvasPalette } from "./theme-probe";
import type { MapPoint } from "./renderer-camera";

type ProjectMeters = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

/** What the map draws of an area, saved or not. */
type AreaShape = Pick<SavedArea, "id" | "name" | "circles" | "outline"> & { readonly settled: boolean };

/** An area's outline when it has a closed one, which its circles fill. */
const outlineOf = (area: Pick<SavedArea, "outline">) =>
  area.outline?.closed && area.outline.points.length >= 3 ? area.outline.points : null;

const inside = (points: readonly MapPoint[], at: MapPoint): boolean => {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!, b = points[j]!;
    if ((a.y > at.y) !== (b.y > at.y) && at.x < (b.x - a.x) * (at.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
};

/** An area's size in square map metres: its outline's, else its circles' union. */
const sizeOf = (area: SavedArea): number => {
  const outline = outlineOf(area);
  if (!outline) return circleUnionArea(area.circles);
  let twice = 0;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    twice += outline[j]!.x * outline[i]!.y - outline[i]!.x * outline[j]!.y;
  }
  return Math.abs(twice) / 2;
};

const contains = (area: SavedArea, at: MapPoint): boolean => {
  const outline = outlineOf(area);
  return outline ? inside(outline, at) : area.circles.some((circle) => Math.hypot(at.x - circle.x, at.y - circle.y) <= circle.radius);
};

/** The saved custom areas Custom areas lists, drawn on its map; none elsewhere. */
const listed = (state: WorkspaceState): readonly SavedArea[] =>
  state.workflow === "areas" && state.dataMode === "live" ? state.resources.areas.value?.areas ?? [] : [];

/** The areas on the map: every listed one, or the one being reviewed. */
const drawn = (state: WorkspaceState): readonly AreaShape[] => {
  const { areaDraft: draft, draw } = state;
  return state.workflow === "areaReview"
    ? [{ id: draft.id ?? "", name: draft.name.trim(), circles: draw.circles, outline: draw.outline ?? null,
      settled: draft.status === "new" || draft.status === "current" }]
    : listed(state).map((area) => ({ ...area, settled: area.status === "current" }));
};

/** The listed areas a tap can open: none while a command holds the list's rows. */
const openable = (state: WorkspaceState): readonly SavedArea[] => heldReasonKey(state) ? [] : listed(state);

/**
 * Opens the listed custom area under a map tap, in map metres; the smallest
 * when areas overlap, so a rug inside a room-sized area stays reachable. Null
 * when the tap is on none.
 */
export const areaTap = (state: WorkspaceState, at: MapPoint): WorkspaceIntent | null => {
  let best: { id: string; size: number } | null = null;
  for (const area of openable(state)) {
    if (!contains(area, at)) continue;
    const size = sizeOf(area);
    if (!best || size < best.size) best = { id: area.id, size };
  }
  return best && { type: "select-area", areaId: best.id, workflow: "areaReview" };
};

const STEP = Math.PI / 12;
const edges = new WeakMap<readonly AreaCircle[], readonly ExposedArc[]>();
const edgesOf = (circles: readonly AreaCircle[]): readonly ExposedArc[] => {
  let arcs = edges.get(circles);
  if (!arcs) edges.set(circles, arcs = exposedArcs(circles));
  return arcs;
};

/**
 * Every listed custom area's shape with its name, so the list and the map
 * read together, or the shape of the one being reviewed. That one, like the
 * focused row's, is filled and drawn heavier; an area that needs a check or a
 * redraw is dashed. Shapes lie on the floor, so they tilt with a 3D map.
 */
export function drawAreas(
  context: CanvasRenderingContext2D,
  state: WorkspaceState,
  palette: CanvasPalette,
  project: ProjectMeters,
): void {
  const labels: { name: string; at: MapPoint; focused: boolean }[] = [];
  const reviewing = state.workflow === "areaReview";
  for (const area of drawn(state)) {
    const focused = reviewing || area.id === state.areaFocus;
    const screen: MapPoint[] = [];
    let pen = false;
    const trace = (x: number, y: number): void => {
      const p = project(x, y, 0, false);
      if (!p) return;
      screen.push(p);
      if (pen) context.lineTo(p.x, p.y); else context.moveTo(p.x, p.y);
      pen = true;
    };
    const arc = ({ circle: { x, y, radius }, start, end }: ExposedArc): void => {
      pen = false;
      const steps = Math.max(1, Math.ceil((end - start) / STEP));
      for (let step = 0; step <= steps; step += 1) {
        const at = start + (end - start) * step / steps;
        trace(x + radius * Math.cos(at), y + radius * Math.sin(at));
      }
    };
    const outline = outlineOf(area);
    const edge = (): void => {
      context.beginPath();
      if (outline) {
        pen = false;
        for (const point of outline) trace(point.x, point.y);
        context.closePath();
        // Painted circles read as one shape: only their outer edge is drawn.
      } else edgesOf(area.circles).forEach(arc);
    };
    // A review fills the circles the robot will clean, which can stop short of
    // the outline; the list fills the shape as it was drawn.
    if (outline && !reviewing) edge();
    else {
      context.beginPath();
      for (const circle of area.circles) arc({ circle, start: 0, end: 2 * Math.PI });
    }
    context.fillStyle = rgba(palette.accent, palette.forced ? 0 : focused ? .34 : .14);
    context.fill("nonzero");
    edge();
    if (!screen.length) continue;
    context.setLineDash(area.settled ? [] : [6, 4]);
    context.strokeStyle = rgba(palette.accent, 1);
    context.lineWidth = focused ? 4 : 2;
    context.stroke();
    context.setLineDash([]);
    if (!area.name) continue;
    const xs = screen.map((point) => point.x), ys = screen.map((point) => point.y);
    labels.push({
      name: area.name, focused,
      // Above the shape, clear of the room name at the room's centre; below it at the top edge.
      at: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) > 24 ? Math.min(...ys) - 14 : Math.max(...ys) + 14 },
    });
  }
  // Names last, so no shape covers one; the focused name on top.
  context.font = "600 12px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (const { name, at, focused } of labels.sort((a, b) => Number(a.focused) - Number(b.focused))) {
    const width = context.measureText(name).width + 12;
    context.fillStyle = rgba(focused ? palette.accent : palette.plate, .96);
    context.strokeStyle = rgba(palette.accent, 1);
    context.lineWidth = 1;
    context.beginPath();
    context.roundRect(at.x - width / 2, at.y - 10, width, 20, 10);
    context.fill();
    context.stroke();
    context.fillStyle = rgba(focused ? palette.onAccent : palette.text, 1);
    context.fillText(name, at.x, at.y);
  }
}
