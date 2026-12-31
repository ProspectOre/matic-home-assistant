import { drawAreas } from "./area-map";
import type { AreaCircle } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { rgba, type CanvasPalette } from "./theme-probe";
import type { MapPoint } from "./renderer-controller";
import { ZONE_FILL_ALPHA, zoneStyle } from "./zone-style";

type ProjectMeters = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

/** Keep the draft's identity until the brush actually adds or removes a circle. */
export function brushStroke(circles: readonly AreaCircle[], start: MapPoint, point: MapPoint, radius: number, erase: boolean): readonly AreaCircle[] {
  let changed: AreaCircle[] | undefined;
  if (erase) {
    for (let i = 0; i < circles.length; i += 1) {
      const circle = circles[i]!;
      if (Math.hypot(circle.x - point.x, circle.y - point.y) <= circle.radius + radius) {
        changed ??= circles.slice(0, i);
      } else changed?.push(circle);
    }
    return changed ?? circles;
  }
  const spacing = Math.max(0.04, radius * 0.55);
  const minimum = Math.max(0.025, radius * 0.28);
  const path = Math.hypot(point.x - start.x, point.y - start.y);
  const steps = Math.ceil(path / spacing);
  for (let index = 0; index <= steps && (changed ?? circles).length < 512; index += 1) {
    const progress = steps ? index / steps : 0;
    const x = start.x + (point.x - start.x) * progress;
    const y = start.y + (point.y - start.y) * progress;
    if ((changed ?? circles).some((circle) => Math.hypot(circle.x - x, circle.y - y) < minimum)) continue;
    changed ??= [...circles];
    changed.push({
      x: Math.round(x * 10_000) / 10_000,
      y: Math.round(y * 10_000) / 10_000,
      radius: Math.round(radius * 100) / 100,
    });
  }
  return changed ?? circles;
}

export function drawTaskOverlays(
  context: CanvasRenderingContext2D,
  state: WorkspaceState,
  circles: readonly AreaCircle[],
  cursor: MapPoint | null,
  palette: CanvasPalette,
  project: ProjectMeters,
): void {
  // Saving an area waits for this module, so a review always shows its shape.
  if (state.workflow === "areaReview") drawAreas(context, state, palette, project);
  if (state.workflow !== "draw") return;
  const drawCircle = (circle: AreaCircle, paint = true): void => {
    const center = project(circle.x, circle.y);
    const edge = project(circle.x + circle.radius, circle.y);
    if (!center || !edge) return;
    const radius = Math.max(1, Math.hypot(edge.x - center.x, edge.y - center.y));
    if (paint) context.beginPath();
    context.moveTo(center.x + radius, center.y);
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    if (paint) { context.fill(); context.stroke(); }
  };
  // A zone is drawn in its own colour. Pass-through is white, which needs a dark edge.
  const { zone } = state.areaDraft;
  const colour = zone && zoneStyle(zone.kind).colour;
  const line = zone?.kind === "pass_through" ? palette.text : colour ?? palette.accent;
  if (circles.length) {
    context.fillStyle = colour ? rgba(colour, ZONE_FILL_ALPHA) : rgba(palette.accent, .22);
    context.strokeStyle = rgba(line, .92);
    context.lineWidth = 1.5;
    if (state.draw.outline?.closed) {
      context.beginPath();
      for (const circle of circles) drawCircle(circle, false);
      context.fill();
    } else {
      for (const circle of circles) drawCircle(circle);
    }
  }
  const outline = state.draw.outline;
  if (outline && state.draw.tool !== "outline") {
    context.beginPath();
    outline.points.forEach((point, i) => {
      const p = project(point.x, point.y, 0, false);
      if (p) { if (i === 0) context.moveTo(p.x, p.y); else context.lineTo(p.x, p.y); }
    });
    if (outline.closed) context.closePath();
    context.strokeStyle = rgba(line, 1);
    context.lineWidth = 2;
    context.stroke();
  }
  if (cursor && (state.draw.tool === "paint" || state.draw.tool === "erase")) {
    const center = project(cursor.x, cursor.y);
    const edge = project(cursor.x + state.draw.brushMeters / 2, cursor.y, 0, false);
    if (center && edge) {
      context.beginPath();
      context.arc(center.x, center.y, Math.max(2, Math.hypot(edge.x - center.x, edge.y - center.y)), 0, Math.PI * 2);
      context.strokeStyle = rgba(line, 1);
      context.lineWidth = 2;
      context.stroke();
    }
  }
}
