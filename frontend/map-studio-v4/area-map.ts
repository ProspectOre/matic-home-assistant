import { circleUnionArea } from "./area-review-metrics";
import type { SavedArea } from "./backend-contracts";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { heldReasonKey } from "./state";
import { rgba, type CanvasPalette } from "./theme-probe";
import type { MapPoint } from "./renderer-camera";

type ProjectMeters = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

/** A saved area's outline when it has a closed one, which its circles fill. */
const outlineOf = (area: SavedArea) =>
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

/**
 * Every listed custom area's shape with its name, so the list and the map
 * read together. The focused row's area is filled and drawn heavier; an area
 * that needs a check or a redraw is dashed.
 */
export function drawSavedAreas(
  context: CanvasRenderingContext2D,
  state: WorkspaceState,
  palette: CanvasPalette,
  project: ProjectMeters,
): void {
  const areas = listed(state);
  if (!areas.length) return;
  const labels: { name: string; at: MapPoint; focused: boolean }[] = [];
  for (const area of areas) {
    const focused = area.id === state.areaFocus;
    context.beginPath();
    const outline = outlineOf(area);
    const screen: MapPoint[] = [];
    if (outline) {
      outline.forEach((point, index) => {
        const p = project(point.x, point.y, 0, false);
        if (!p) return;
        screen.push(p);
        if (index === 0) context.moveTo(p.x, p.y); else context.lineTo(p.x, p.y);
      });
      context.closePath();
    } else {
      for (const circle of area.circles) {
        const center = project(circle.x, circle.y, 0, false);
        const edge = project(circle.x + circle.radius, circle.y, 0, false);
        if (!center || !edge) continue;
        const radius = Math.max(1, Math.hypot(edge.x - center.x, edge.y - center.y));
        context.moveTo(center.x + radius, center.y);
        context.arc(center.x, center.y, radius, 0, Math.PI * 2);
        screen.push({ x: center.x - radius, y: center.y - radius }, { x: center.x + radius, y: center.y + radius });
      }
    }
    if (!screen.length) continue;
    context.fillStyle = rgba(palette.accent, palette.forced ? 0 : focused ? .34 : .14);
    context.fill("nonzero");
    context.setLineDash(area.status === "current" ? [] : [6, 4]);
    context.strokeStyle = rgba(palette.accent, 1);
    context.lineWidth = focused ? 4 : 2;
    context.stroke();
    context.setLineDash([]);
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
