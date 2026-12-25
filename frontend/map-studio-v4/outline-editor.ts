import { css, html, nothing } from "lit";
import type { AreaOutline, AreaPoint } from "./area-outline";
import type { AreaCircle } from "./backend-contracts";
import type { CoordinateEditCapture, WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconNoticeError } from "./icons";
import { translate } from "./localize";
import type { MaticMapCanvasV4 } from "./map-canvas";
import type { RendererController } from "./renderer-controller";
import { captureCoordinateEdit, hasCoordinateEditAdmission } from "./state";

/**
 * Outline checks loaded alongside the editor and passed in by the shell.
 * The backend's deferred area decoder shares the same geometry module.
 */
type OutlineGeometry = Pick<typeof import("./area-outline"), "edgeDistance" | "validOutline">;

export const insideOutline = (p: AreaPoint, points: readonly AreaPoint[]): boolean => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!, b = points[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

/** Use only the already verified circle command. All preview circles are
 * inscribed; rounding may shrink them but must never expand past the outline.
 * Squares near an edge are split until they are small against the width there,
 * so a long, narrow or slanted part is filled in one piece. An outline too long
 * and narrow for the robot's 512 circles gets none. */
export const outlineCircles = (
  { edgeDistance, validOutline }: OutlineGeometry,
  outline: AreaOutline,
  contains: (point: AreaPoint) => boolean,
): AreaCircle[] => {
  if (!outline.closed || !validOutline(outline)) return [];
  const { points } = outline;
  const minX = Math.min(...points.map((p) => p.x)), maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y)), maxY = Math.max(...points.map((p) => p.y));
  const candidates: AreaCircle[] = [];
  const consider = (centerX: number, centerY: number, side: number): void => {
    const p = { x: Math.round(centerX * 10000) / 10000, y: Math.round(centerY * 10000) / 10000 };
    const edge = Math.min(...points.map((a, i) => edgeDistance(p, a, points[(i + 1) % points.length]!)));
    const clearance = insideOutline(p, points) ? edge : -edge;
    const corner = side * Math.SQRT1_2;
    if (clearance + corner < MIN_RADIUS) return;
    const radius = Math.floor(Math.min(2.5, clearance - .0001) * 10000) / 10000;
    if (radius >= MIN_RADIUS) candidates.push({ ...p, radius });
    // Half the circle here holds the whole square, so its neighbours meet it.
    if (corner * 2 <= Math.max(radius, MIN_RADIUS)) return;
    for (const dx of [-side / 4, side / 4]) for (const dy of [-side / 4, side / 4]) consider(centerX + dx, centerY + dy, side / 2);
  };
  const side = Math.max(maxX - minX, maxY - minY) / 32;
  for (let y = minY + side / 2; y < maxY + side / 2; y += side) {
    for (let x = minX + side / 2; x < maxX + side / 2; x += side) consider(x, y, side);
  }
  candidates.sort((a, b) => b.radius - a.radius);
  // A long shape gets its circles further apart, which leaves a rougher edge.
  return fill(candidates, contains, .5) ?? fill(candidates, contains, .2) ?? [];
};

const MIN_RADIUS = .05;
/** The largest circles first, each adding floor; null if they run out before the shape is filled. */
const fill = (candidates: readonly AreaCircle[], contains: (point: AreaPoint) => boolean, share: number): AreaCircle[] | null => {
  const circles: AreaCircle[] = [];
  for (const circle of candidates) {
    const { x, y, radius } = circle;
    if (circles.length < 512) {
      if (!circles.some((other) => Math.hypot(other.x - x, other.y - y) + radius * share <= other.radius) && contains(circle)) circles.push(circle);
    } else if (circles.every((other) => Math.hypot(other.x - x, other.y - y) > other.radius + .1) && contains(circle)) return null;
  }
  return circles;
};

/** Perimeter handles own only their pointer gesture. Map navigation, draft
 * history and persistence remain in the existing controllers. The shell builds
 * the editor; the canvas showing it attaches before it renders or forwards a
 * point. */
// The map canvas adopts drawing styles when the editor arrives.
const drawCanvasStyles = css`
    .map-root[data-workflow="draw"][data-draw-tool="paint"],
    .map-root[data-workflow="draw"][data-draw-tool="erase"] { cursor: crosshair; }
    .map-root[data-workflow="draw"][data-draw-tool="pan"] { cursor: grab; }
    .map-root[data-workflow="draw"][data-draw-tool="pan"].navigating { cursor: grabbing; }
    .map-scale { position: absolute; z-index: 4; }
    .map-scale {
      inset-inline-start: max(0.9rem, var(--ms-safe-start));
      inset-block-end: calc(4.45rem + max(0.75rem, var(--ms-safe-bottom)) + var(--map-sheet-offset, 0px));
      display: grid;
      justify-items: start;
      gap: 0.25rem;
      border: 0;
      background: transparent;
      box-shadow: none;
      color: var(--ms-text-quiet);
      font-size: calc(11rem/14);
      font-weight: var(--ms-w-medium);
    }

    .scale-line {
      inline-size: var(--scale-width);
      block-size: 0.42rem;
      border-inline: 2px solid currentColor;
      border-block-end: 2px solid currentColor;
    }

    .map-root[data-draw-tool="outline"] .map-scale { inset-block-end: auto; inset-block-start: 76px; }
    .keyboard-aim { display: none; position: absolute; z-index: 3; inset: 50% auto auto 50%; inline-size: 20px; block-size: 20px; translate: -50% -50%; border: 2px solid #fff; outline: 2px solid #111; border-radius: 50%; pointer-events: none; }
    .keyboard-aim::after { content: "+"; position: absolute; inset: 50% auto auto 50%; translate: -50% -50%; color: #111; font: 500 20px/1 sans-serif; text-shadow: 0 0 2px white; }
    .map-root:focus-visible .keyboard-aim { display: block; }
    .zone-overlay { position: absolute; inset: 0; z-index: 3; pointer-events: none; overflow: hidden; }
    .zone-overlay > svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .zone-overlay > svg path { stroke: var(--ms-resolved-indicator, var(--ms-accent)); stroke-width: 2; fill-opacity: .08; }
    .zone-overlay > svg path.invalid { stroke: var(--error-color, #b3261e); }
    .zone-point { position: absolute; translate: -50% -50%; width: 44px; height: 44px; border: 0; border-radius: 50%; background: transparent; color: var(--ms-accent); pointer-events: auto; touch-action: none; cursor: grab; font: 500 12px system-ui; isolation: isolate; }
    .zone-point::before { content: ""; position: absolute; inset: 10px; z-index: -1; border-radius: 50%; background: var(--ms-surface-card); border: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); box-shadow: 0 1px 4px #0008; }
    .zone-point[data-selected="true"] { color: var(--ms-on-accent); }
    .zone-point[data-selected="true"]::before { background: var(--ms-accent); border-color: var(--ms-surface-card); }
    .zone-point:focus-visible { outline: 3px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 0; }
    .zone-midpoint { font-size: 18px; }
    .zone-midpoint::before { inset: 13px; background: var(--ms-surface-card); }
    .zone-midpoint { color: var(--ms-accent); }
    .zone-help { position: absolute; inset-inline: var(--ms-safe-start) var(--ms-safe-end); bottom: calc(var(--ms-control) + 32px + max(12px, var(--ms-safe-bottom))); margin-inline: auto; width: max-content; max-width: calc(100% - 24px - var(--ms-safe-start) - var(--ms-safe-end)); display: grid; justify-items: center; gap: 6px; font-size: 12px; pointer-events: none; }
    .zone-point-actions { display: flex; align-items: center; gap: 4px; max-width: 100%; padding: 4px; border-radius: 14px; pointer-events: auto; }
    .zone-selection { padding-inline: 8px; color: var(--ms-text-quiet); white-space: nowrap; font-weight: var(--ms-w-medium); }
    .zone-point-actions .ms-btn { white-space: nowrap; padding-inline: 10px; border-radius: 10px; font-size: 12px; }
    .zone-point-actions .ms-btn + .ms-btn { border-inline-start: 1px solid var(--ms-line); }
    .zone-coordinates { display: grid; grid-template-columns: repeat(2, minmax(7rem, 1fr)); gap: 8px; max-width: min(100%, 24rem); padding: 8px; border-radius: 12px; pointer-events: auto; }
    .zone-coordinates label { display: grid; gap: 4px; min-width: 0; font-size: 12px; }
    .zone-coordinates input { min-width: 0; min-height: 44px; padding: 6px 8px; border: 1px solid var(--ms-line); border-radius: 8px; color: var(--ms-text); background: var(--ms-surface-card); font: inherit; }
    .zone-coordinates input:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 1px; }
    .zone-feedback { display: flex; gap: 8px; max-width: 100%; padding: 8px 12px; border-radius: 12px; color: var(--ms-text); font: var(--ms-t-meta); pointer-events: auto; }
    .zone-feedback .ms-icon { flex: none; inline-size: 1.125rem; block-size: 1.125rem; color: var(--ms-danger); }
    .zone-feedback[hidden] { display: none; }
    /* A phone's rail keeps "?" in its bottom row; the point actions sit above it. */
    .map-root[data-narrow="true"] .zone-help { bottom: calc(12px + 44px + 8px); }
`;

const SCALE_OPTIONS_METERS = [2, 1, 0.5, 0.25, 0.1, 0.05] as const;

export const mapScale = (
  pixelsPerMeter: number,
): { readonly meters: number; readonly pixels: number; readonly label: string } | null => {
  if (!Number.isFinite(pixelsPerMeter) || pixelsPerMeter <= 0) return null;
  const meters = SCALE_OPTIONS_METERS.reduce((best, candidate) => {
    const distance = Math.abs(candidate * pixelsPerMeter - 64);
    const bestDistance = Math.abs(best * pixelsPerMeter - 64);
    return distance < bestDistance ? candidate : best;
  });
  return {
    meters,
    pixels: meters * pixelsPerMeter,
    label: meters < 1 ? `${Math.round(meters * 100)} cm` : `${meters} m`,
  };
};

export class OutlineEditor {
  readonly styles = drawCanvasStyles;
  readonly #geometry: OutlineGeometry;
  #canvas!: MaticMapCanvasV4;
  #renderer!: () => RendererController | null;
  #intent!: (intent: WorkspaceIntent) => void;
  #drag: {
    index: number;
    pointer: number;
    baseline: AreaOutline;
    preview: AreaOutline;
    target: HTMLElement;
    capture: CoordinateEditCapture;
  } | null = null;
  #message = "";
  #selected: number | null = null;
  constructor(geometry: OutlineGeometry) {
    this.#geometry = geometry;
  }

  attach(
    canvas: MaticMapCanvasV4,
    renderer: () => RendererController | null,
    intent: (intent: WorkspaceIntent) => void,
  ): void {
    this.#canvas = canvas;
    this.#renderer = renderer;
    this.#intent = intent;
  }

  #t(key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string {
    return translate(this.#canvas.localize, key, fallback, placeholders);
  }

  renderScale() {
    const scale = mapScale(this.#renderer()?.diagnostics().topPixelsPerMeter ?? 0);
    if (!scale) return nothing;
    return html`<div class="map-scale" role="img" aria-label=${this.#t("v4_map_scale", "Scale {distance}", { distance: scale.label })}>
      <span class="scale-line" style=${`--scale-width:${scale.pixels}px`}></span>
      <span>${scale.label}</span>
    </div>`;
  }

  #focusPoint(index: number): void {
    void this.#canvas.updateComplete.then(() => {
      const root = this.#canvas.renderRoot;
      (root.querySelector<HTMLElement>(`[data-zone-index="${index}"]`) ?? root.querySelector<HTMLElement>(".map-root"))
        ?.focus({ preventScroll: true });
    });
  }

  #enabled(s = this.#canvas.state): boolean {
    return this.#canvas.drawingReady && captureCoordinateEdit(s, "outline") !== null;
  }

  #commit(outline: AreaOutline, capture?: CoordinateEditCapture): void {
    const admitted = capture ?? captureCoordinateEdit(this.#canvas.state, "outline");
    if (!this.#canvas.drawingReady || !hasCoordinateEditAdmission(this.#canvas.state, admitted)) return;
    if (!this.#geometry.validOutline(outline)) {
      this.#message = this.#t("v4_zone_invalid", "Keep the outline from crossing itself.");
      this.#canvas.requestUpdate();
      return;
    }
    const circles = outlineCircles(this.#geometry, outline, (p) => this.#renderer()?.containsMapPoint(p) ?? false);
    // Keep a small but valid outline editable so the next point can widen it.
    // Saving remains disabled until it contains verified cleaning coverage.
    this.#message = outline.closed && !circles.length
      ? this.#t("v4_zone_empty", "Make the outline wider and keep it on the mapped floor.") : "";
    this.#intent({ type: "set-draft-circles", circles, outline, coordinateEdit: admitted });
  }

  addPoint(point: AreaPoint, capture?: CoordinateEditCapture): void {
    const admitted = capture ?? captureCoordinateEdit(this.#canvas.state, "outline");
    if (!this.#canvas.drawingReady || !hasCoordinateEditAdmission(this.#canvas.state, admitted)
      || admitted.tool !== "outline") return;
    if (!this.#renderer()?.containsMapPoint(point)) {
      this.#message = this.#t("v4_zone_coordinate_outside", "Keep the point on the mapped floor.");
      this.#canvas.requestUpdate();
      return;
    }
    const outline = this.#canvas.state.draw.outline ?? { points: [], closed: false };
    if (outline.points.length >= 64) return;
    const points = [...outline.points, point];
    this.#commit({ points, closed: points.length >= 3 }, admitted);
  }

  #remove(index: number): void {
    const outline = this.#canvas.state.draw.outline;
    if (!outline) return;
    this.#selected = null;
    const points = outline.points.filter((_, i) => i !== index);
    this.#commit({ points, closed: outline.closed && points.length >= 3 });
    this.#focusPoint(Math.min(index, points.length - 1));
  }

  #insert(index: number): void {
    const outline = this.#canvas.state.draw.outline;
    if (!outline || outline.points.length >= 64) return;
    const a = outline.points[index], b = outline.points[(index + 1) % outline.points.length];
    if (!a || !b || (!outline.closed && index === outline.points.length - 1)) return;
    const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.#commit({ ...outline, points: [...outline.points.slice(0, index + 1), midpoint, ...outline.points.slice(index + 1)] });
    this.#focusPoint(index + 1);
  }

  #setCoordinate(index: number, axis: "x" | "y", value: number): void {
    const outline = this.#canvas.state.draw.outline;
    const admitted = captureCoordinateEdit(this.#canvas.state, "outline");
    const point = outline?.points[index];
    if (!this.#canvas.drawingReady || !outline || !point || !hasCoordinateEditAdmission(this.#canvas.state, admitted)) return;
    if (!Number.isFinite(value)) {
      this.#message = this.#t("v4_zone_coordinate_invalid", "Enter a map coordinate in meters.");
      this.#canvas.requestUpdate();
      return;
    }
    const next = { ...point, [axis]: value };
    if (!this.#renderer()?.containsMapPoint(next)) {
      this.#message = this.#t("v4_zone_coordinate_outside", "Keep the point on the mapped floor.");
      this.#canvas.requestUpdate();
      return;
    }
    this.#commit({ ...outline, points: outline.points.map((candidate, i) => i === index ? next : candidate) }, admitted);
  }

  #down(event: PointerEvent, index: number): void {
    if (!this.#canvas.drawingReady || event.button !== 0 || this.#drag || (event.pointerType === "touch" && !event.isPrimary)) return;
    const capture = captureCoordinateEdit(this.#canvas.state, "outline");
    if (!capture) return;
    this.#selected = index;
    this.#canvas.requestUpdate();
    const baseline = this.#canvas.state.draw.outline;
    if (!baseline) return;
    event.stopPropagation(); event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.focus({ preventScroll: true });
    target.setPointerCapture(event.pointerId);
    this.#drag = { index, pointer: event.pointerId, baseline, preview: baseline, target, capture };
  }

  observeState(state: WorkspaceState): void {
    if (this.#drag && !hasCoordinateEditAdmission(state, this.#drag.capture)) this.cancel();
  }

  #move(event: PointerEvent): void {
    const drag = this.#drag;
    if (!drag || drag.pointer !== event.pointerId) return;
    event.stopPropagation(); event.preventDefault();
    if (!this.#canvas.drawingReady || !hasCoordinateEditAdmission(this.#canvas.state, drag.capture)) { this.cancel(); return; }
    const point = this.#renderer()?.screenToMap(event.clientX, event.clientY);
    if (!point || !this.#renderer()?.containsMapPoint(point)) return;
    drag.preview = { ...drag.baseline, points: drag.baseline.points.map((p, i) => i === drag.index ? point : p) };
    this.#canvas.requestUpdate();
  }

  #up(event: PointerEvent): void {
    const drag = this.#drag;
    if (!drag || drag.pointer !== event.pointerId) return;
    event.stopPropagation(); event.preventDefault();
    this.#drag = null;
    drag.target.releasePointerCapture(event.pointerId);
    if (this.#canvas.drawingReady && drag.preview !== drag.baseline) this.#commit(drag.preview, drag.capture);
    this.#canvas.requestUpdate();
  }

  cancel(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    if (drag.target.hasPointerCapture(drag.pointer)) drag.target.releasePointerCapture(drag.pointer);
    this.#canvas.requestUpdate();
  }

  #key(event: KeyboardEvent, index: number): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Escape") { event.stopPropagation(); this.cancel(); return; }
    const outline = this.#canvas.state.draw.outline;
    if (!outline || !this.#enabled()) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault(); event.stopPropagation(); this.#remove(index); return;
    }
    const delta = event.shiftKey ? .1 : .02;
    const dx = event.key === "ArrowLeft" ? -delta : event.key === "ArrowRight" ? delta : 0;
    const dy = event.key === "ArrowUp" ? -delta : event.key === "ArrowDown" ? delta : 0;
    if (!dx && !dy) return;
    event.preventDefault(); event.stopPropagation();
    const p = outline.points[index]!;
    const point = this.#renderer()?.offsetMapPoint(p, dx, dy);
    if (point && this.#renderer()?.containsMapPoint(point)) this.#commit({ ...outline, points: outline.points.map((p, i) => i === index ? point : p) });
  }

  render() {
    if (!this.#enabled()) return nothing;
    const outline = this.#drag?.preview ?? this.#canvas.state.draw.outline;
    const points = outline?.points ?? [];
    const projected = points.map((p) => this.#renderer()?.mapToScreen(p));
    const path = projected.map((p, i) => p ? `${i ? "L" : "M"}${p.x},${p.y}` : "").join(" ");
    const valid = !outline || this.#geometry.validOutline(outline);
    const selected = this.#selected !== null && this.#selected < points.length ? this.#selected : null;
    return html`
      <div class="zone-overlay">
        <svg aria-hidden="true"><path d=${path + (outline?.closed ? " Z" : "")} class=${valid ? "" : "invalid"} fill=${outline?.closed ? "var(--ms-accent)" : "none"}></path></svg>
        ${projected.map((p, i) => p ? html`
          <button class="zone-point" type="button" data-zone-index=${i} data-selected=${String(this.#selected === i)} data-map-control style=${`left:${p.x}px;top:${p.y}px`}
            aria-label=${this.#t("v4_zone_point_number", "Point {number}", { number: i + 1 })} aria-describedby="zone-handle-help"
            title=${this.#t("v4_zone_point_help", "Drag or edit the X and Y fields to move. Arrow keys adjust; Delete removes.")}
            @pointerdown=${(e: PointerEvent) => this.#down(e, i)} @pointermove=${(e: PointerEvent) => this.#move(e)}
            @pointerup=${(e: PointerEvent) => this.#up(e)} @pointercancel=${() => this.cancel()}
            @lostpointercapture=${() => { if (this.#drag) this.cancel(); }}
            @focus=${() => { this.#selected = i; this.#canvas.requestUpdate(); }}
            @keydown=${(e: KeyboardEvent) => this.#key(e, i)}
          >${i + 1}</button>
        ` : nothing)}
        ${points.map((a, i) => {
          const b = points[(i + 1) % points.length];
          if (!b || (!outline?.closed && i === points.length - 1) || points.length >= 64) return nothing;
          const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const p = this.#renderer()?.mapToScreen(midpoint);
          const start = projected[i], end = projected[(i + 1) % projected.length];
          return p && start && end && Math.hypot(start.x - end.x, start.y - end.y) >= 100 ? html`<button class="zone-point zone-midpoint" type="button" data-map-control
            style=${`left:${p.x}px;top:${p.y}px`} aria-label=${this.#t("v4_zone_add_point_after", "Add point after {number}", { number: i + 1 })}
            @click=${() => this.#insert(i)}>+</button>` : nothing;
        })}
        <div class="zone-help" data-map-control>
          <span id="zone-handle-help" class="ms-sr-only">${this.#t("v4_zone_point_help", "Drag or edit the X and Y fields to move. Arrow keys adjust; Delete removes.")}</span>
          ${selected !== null ? html`
            <div class="zone-point-actions ms-surface" role="group" aria-label=${this.#t("v4_zone_point_number", "Point {number}", { number: selected + 1 })}>
              <span class="zone-selection">${this.#t("v4_zone_point_number", "Point {number}", { number: selected + 1 })}</span>
              <button class="ms-btn" type="button" ?disabled=${points.length >= 64 || (!outline?.closed && selected === points.length - 1)} @click=${() => this.#insert(selected)}>${this.#t("v4_zone_insert_point", "Insert point")}</button>
              <button class="ms-btn" type="button" aria-label=${this.#t("v4_zone_delete_point_number", "Delete point {number}", { number: selected + 1 })} @click=${() => this.#remove(selected)}>${this.#t("v4_zone_delete_point", "Delete point")}</button>
            </div>` : nothing}
          ${selected !== null && points[selected] ? html`
            <div class="zone-coordinates ms-surface" role="group" aria-label=${this.#t("v4_zone_coordinates_group", "Point coordinates in meters")}>
              <label>${this.#t("v4_zone_coordinate_x", "X coordinate (m)")}
                <input type="number" inputmode="decimal" step="0.01" .value=${String(points[selected]!.x)}
                  aria-label=${this.#t("v4_zone_coordinate_x_named", "X coordinate for point {number} in meters", { number: selected + 1 })}
                  @change=${(event: Event) => this.#setCoordinate(selected, "x", (event.currentTarget as HTMLInputElement).valueAsNumber)}>
              </label>
              <label>${this.#t("v4_zone_coordinate_y", "Y coordinate (m)")}
                <input type="number" inputmode="decimal" step="0.01" .value=${String(points[selected]!.y)}
                  aria-label=${this.#t("v4_zone_coordinate_y_named", "Y coordinate for point {number} in meters", { number: selected + 1 })}
                  @change=${(event: Event) => this.#setCoordinate(selected, "y", (event.currentTarget as HTMLInputElement).valueAsNumber)}>
              </label>
            </div>` : nothing}
          <span class="zone-feedback ms-surface" role="status" ?hidden=${!this.#message}>${icon(iconNoticeError)}${this.#message}</span>
        </div>
      </div>
    `;
  }
}
