import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { drawViewpoints } from "./photo-marks";
import { drawHazards } from "./floor-hazards";
import { drawInspectMarker, replayTap } from "./map-inspect";
import type { RendererCamera } from "./renderer-camera";
import type { AreaCircle, SceneRoom } from "./backend-contracts";
import type { CanvasPalette } from "./theme-probe";
import { rgba } from "./theme-probe";
import { clamp } from "./shared-primitives";
import { canShowExactPose } from "./state";
import { replaying, visibleZones } from "./renderer-overlays";
import { drawTrailArrows } from "./trail-arrows";
import { watchControls, type Box, type ControlBounds } from "./control-bounds";
import { selectedRoomNames } from "./renderer-hit-test";
import { areaPlates, areaTap, drawAreas } from "./area-map";

export { OverlayGeometry } from "./overlay-geometry";
export { mapLegends, readsWifi, showReading } from "./map-layers";
export { inspectAt, inspectMarker, inspectPanel, inspectRoom, stillInspectable } from "./map-inspect";
export { replayPose } from "./trail-path";

export interface MapPoint {
  readonly x: number;
  readonly y: number;
}

let positionFormat: { readonly locale: string; readonly format: Intl.NumberFormat } | null = null;

type ProjectMeters = (
  x: number,
  y: number,
  height?: number,
  clipToViewport?: boolean,
) => MapPoint | null;

interface RoomLabelBounds {
  readonly width: number;
  readonly height: number;
}

interface RoomLabelResult {
  readonly offsets: Map<string, readonly [x: number, y: number]>;
  readonly retryWithoutHistory: boolean;
  /** Rooms that wanted a name and found no place on this pass. */
  readonly unplaced: ReadonlySet<string>;
}

type ProjectCell = (x: number, y: number, height?: number, clipToViewport?: boolean) => MapPoint | null;

/** Placement history and DOM observers live only while names are visible. */
export class RoomLabels {
  readonly #context: CanvasRenderingContext2D;
  readonly #camera: RendererCamera;
  readonly #controls: ControlBounds;
  #previous: readonly Box[] = [];
  #offsets = new Map<string, readonly [number, number]>();
  #unplaced: ReadonlySet<string> = new Set();

  constructor(context: CanvasRenderingContext2D, camera: RendererCamera, redraw: () => void) {
    this.#context = context;
    this.#camera = camera;
    this.#controls = watchControls(context.canvas, redraw);
  }

  draw(rooms: readonly SceneRoom[], palette: CanvasPalette, state: WorkspaceState, circles: readonly AreaCircle[], projectMeters: ProjectMeters): void {
    const controls = this.#controls.boxes;
    // A panel that closed gives its space back to the names it moved.
    if (controls !== this.#previous) {
      if (this.#previous.some(([left, top, right, bottom]) =>
        !controls.some((box) => box[0] <= left && box[1] <= top && box[2] >= right && box[3] >= bottom))) this.#offsets.clear();
      this.#previous = controls;
    }
    const selected = selectedRoomNames(state);
    const layout = () => drawRoomNames(this.#context, rooms, palette, this.#camera.viewport, state, selected, this.#offsets,
      (x, y, height, clip) => this.#camera.projectCell(x, y, height, clip), circles, projectMeters, this.#unplaced, controls);
    let result = layout();
    if (result.retryWithoutHistory) {
      this.#offsets.clear();
      result = layout();
    }
    if (!this.#offsets.size) this.#unplaced = result.unplaced;
    this.#offsets = result.offsets;
  }

  dispose(): void { this.#controls.dispose(); }
}

/** Lay out and paint room-name plates after the controller has painted room fills. */
export function drawRoomNames(
  context: CanvasRenderingContext2D,
  rooms: readonly SceneRoom[],
  palette: CanvasPalette,
  bounds: RoomLabelBounds,
  state: WorkspaceState,
  selectedNames: ReadonlySet<string>,
  previousOffsets: ReadonlyMap<string, readonly [x: number, y: number]>,
  project: ProjectCell,
  circles: readonly AreaCircle[],
  projectMeters: ProjectMeters,
  // Rooms a pass without history already left unplaced; repacking cannot help them.
  unplacedFresh: ReadonlySet<string>,
  controls: readonly Box[],
): RoomLabelResult {
  const labelOffsets = new Map<string, readonly [x: number, y: number]>();
  const unplaced = new Set<string>();
  const blocked = keepClear(context, bounds, state, circles, projectMeters, controls);
  context.lineWidth = 1.5;
  context.font = "600 12px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  const occupied: (readonly [number, number, number])[] = [];
  // Keep the centered robot visible even at the room label anchor.
  if (state.followMode !== "off" && state.map.exactPose) {
    for (const dy of [-20, 0]) occupied.push([bounds.width / 2 - 20, bounds.height / 2 + dy, 40]);
  }
  // Defer the leader lines too, so a failed packing pass has not painted
  // anything. A retry only lays out names, leaving the other layers intact.
  const lines: (() => void)[] = [];
  const labels: (() => void)[] = [];
  // Labels draw after all fills. Place selected/current rooms first so a
  // crowded viewport keeps the names that explain the user's current work.
  const currentName = state.currentArea?.toLocaleLowerCase();
  let selectedPositions: ReadonlyMap<string, string> | null = null;
  if (state.workflow === "plan" && state.planDraft.runBehavior === "ordered") {
    if (positionFormat?.locale !== state.locale) {
      positionFormat = { locale: state.locale, format: new Intl.NumberFormat(state.locale) };
    }
    const { format } = positionFormat;
    selectedPositions = new Map(state.planDraft.rooms.map((room, index) => [room.roomId, format.format(index + 1)]));
  }
  const priority = (room: SceneRoom): number => {
    const name = room.name.toLocaleLowerCase();
    return +selectedNames.has(name) * 2 + +(name === currentName);
  };
  // A shallow map, such as the strip above a full sheet or a phone in
  // landscape, cannot usefully show distant callouts for every room. Keep
  // names near their rooms and favor the active choice.
  const compact = bounds.height < 160 || (bounds.height < 360 && rooms.length >= 8);
  // Selected rooms and the robot's room always get a name. On dense picker
  // maps and shallow maps the others are named only when the name fits inside
  // the room, and on a shallow map with rooms chosen not at all, so plates
  // never cover the map. Zooming in reveals more names.
  const inside = compact || (state.workflow === "rooms" && rooms.length >= 8);
  const ranked = selectedNames.size || currentName;
  const ordered = ranked ? [...rooms].sort((a, b) => priority(b) - priority(a)) : rooms;
  for (const room of ordered) {
    const center = project(room.center[0], room.center[1], 1);
    if (!center) continue;
    const position = selectedPositions?.get(room.id);
    const badgeWidth = position ? Math.max(16, context.measureText(position).width + 10) : 0;
    const badgeSpace = position ? badgeWidth + 4 : 0;
    // A chosen room's check mark sits beside its name, like an order number.
    const rank = ranked ? priority(room) : 0;
    const checked = !position && rank >= 2;
    const markSpace = checked ? 20 : badgeSpace;
    // Search nearby slots in both axes, keeping each complete plate on screen.
    // Never paint a colliding fallback when the viewport is full.
    const named = markSpace + roomWidth(context, room) + 12;
    // On a shallow map a name may pass its room's walls by a little, as long as
    // it stays centred on the room.
    const needed = compact ? named * .65 : named;
    if (inside && !rank && (compact && selectedNames.size
      || room.boundary.length && roomSpan(room, needed, project) < needed)) continue;
    const maxDisplacement = compact ? (rank ? 36 : 24) : Infinity;
    // A shallow map has too little room to move a chosen name off the robot.
    // `plates` false asks whether only the robot, controls or a drawn area block it.
    const place = (width: number, robotToo = !(compact && rank), plates = true) => {
      // Keep plates clear of the canvas edge, even if the anchor just left it.
      const inset = 4;
      const right = bounds.width - width - inset;
      const bottom = bounds.height - 20 - inset;
      if (right < inset || bottom < inset) return null;
      const fits = (x: number, y: number, gapX = 8, gapY = 4) => !blocked(x, y, width, robotToo) && !(plates && occupied.some(([left, top, otherWidth]) => x < left + otherWidth + gapX
        && x + width + gapX > left && y < top + 20 + gapY && y + 20 + gapY > top));
      const previous = previousOffsets.get(room.id);
      if (previous) {
        const x = clamp(center.x + previous[0] - width / 2, inset, right);
        const y = clamp(center.y + previous[1] - 10, inset, bottom);
        // Cached plates may use their physical gap as hysteresis to avoid row swaps.
        const cachedFits = !compact ? fits(x, y, 0, 0) : fits(x, y);
        if (Math.hypot(x + width / 2 - center.x, y + 10 - center.y) <= maxDisplacement + 8
          && cachedFits) return { at: [x, y] as const, previous };
        // At a viewport edge, a one-pixel adjustment can preserve spacing.
        if (compact) for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < inset || nextY < inset || nextX > right || nextY > bottom) continue;
          if (Math.hypot(nextX + width / 2 - center.x, nextY + 10 - center.y) > maxDisplacement + 8 || !fits(nextX, nextY)) continue;
          return { at: [nextX, nextY] as const, previous: undefined };
        }
      }
      let nearest = Infinity;
      let placement: readonly [number, number] | null = null;
      for (let row = -4; row <= 4; row++) for (let column = -2; column <= 2; column++) {
        const x = clamp(center.x - width / 2 + column * (width + 8), inset, right);
        const y = clamp((Math.round((center.y - 10) / 24) + row) * 24, inset, bottom);
        const distance = Math.hypot(x + width / 2 - center.x, y + 10 - center.y);
        if (distance > maxDisplacement || distance >= nearest || !fits(x, y)) continue;
        placement = [x, y];
        nearest = distance;
      }
      return placement && { at: placement, previous: undefined };
    };
    // A chosen room whose name would sit on its neighbours keeps its number or
    // check mark; the panel lists the names.
    let width = named;
    let found = place(width);
    if (!found && compact && (position || checked)) found = place(width = (position ? badgeWidth : 16) + 8);
    if (!found && rank) found = place(width = named, false);
    if (!found) {
      // Repack a roomy viewport when retained offsets fragment it. A shallow
      // map deliberately omits crowded labels instead of making them jump,
      // a name that the robot, a control or a drawn area blocks stays unplaced
      // without a repack, which would not free it, and so does one a repack
      // already left unplaced.
      if (!compact && previousOffsets.size && !unplacedFresh.has(room.id) && place(named, undefined, false)) {
        return { offsets: new Map(), retryWithoutHistory: true, unplaced };
      }
      unplaced.add(room.id);
      continue;
    }
    const { at: placement, previous } = found;
    const [left, top] = placement;
    labelOffsets.set(room.id, previous ?? [left + width / 2 - center.x, top + 10 - center.y]);
    occupied.push([left, top, width]);
    const edgeX = clamp(center.x, left, left + width);
    const edgeY = clamp(center.y, top, top + 20);
    if (edgeX !== center.x || edgeY !== center.y) lines.push(() => {
      context.beginPath();
      context.moveTo(center.x, center.y);
      context.lineTo(edgeX, edgeY);
      context.lineWidth = 1;
      context.strokeStyle = rgba(palette.text, .7);
      context.stroke();
    });
    labels.push(() => {
      const y = top + 10;
      context.fillStyle = rgba(palette.plate, .88);
      context.fillRect(left, top, width, 20);
      if (position || checked) {
        const badgeX = left + (width === named ? 6 : 4) + (checked ? 8 : badgeWidth / 2);
        context.beginPath();
        context.roundRect(badgeX - (checked ? 8 : badgeWidth / 2), y - 8, checked ? 16 : badgeWidth, 16, 8);
        context.fillStyle = rgba(palette.accent, 1);
        context.fill();
        context.fillStyle = context.strokeStyle = rgba(palette.onAccent, 1);
        if (position) context.fillText(position, badgeX, y);
        else {
          context.beginPath();
          context.moveTo(badgeX - 4, y);
          context.lineTo(badgeX - 1, y + 3);
          context.lineTo(badgeX + 4, y - 3);
          context.lineWidth = 2;
          context.stroke();
        }
      }
      if (width !== named) return;
      context.fillStyle = rgba(palette.text, 1);
      context.fillText(room.name, left + width / 2 + markSpace / 2, y);
    });
  }
  for (const paint of lines) paint();
  for (const paint of labels) paint();
  return { offsets: labelOffsets, retryWithoutHistory: false, unplaced };
}

/** How wide a room reads on screen, measured until it reaches `enough`. */
const roomSpan = (room: SceneRoom, enough: number, project: ProjectCell): number => {
  let left = Infinity, right = -Infinity;
  for (const [x, y] of room.boundary) {
    const point = project(x, y, 1, false);
    if (!point) continue;
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    if (right - left >= enough) break;
  }
  return right - left;
};

// Plates keep clear of the robot, of the controls and cards floating over the
// map, of the listed custom areas' names and of the area being drawn or reviewed. A brush stroke can hold
// hundreds of circles, so those block the 16 px cells under them: one pass,
// and each plate checks only the cells under it.
const CELL = 16;
// A room's name uses the same fixed canvas font at every zoom. The scene
// owns its rooms, so evicting a scene also releases these widths.
const widths = new WeakMap<SceneRoom, number>();
const roomWidth = (context: CanvasRenderingContext2D, room: SceneRoom): number => {
  let width = widths.get(room);
  if (width === undefined) {
    width = context.measureText(room.name).width;
    widths.set(room, width);
  }
  return width;
};
const keepClear = (context: CanvasRenderingContext2D, bounds: RoomLabelBounds, state: WorkspaceState,
  circles: readonly AreaCircle[], project: ProjectMeters, controls: readonly Box[]) => {
  const boxes: Box[] = [];
  const pose = state.resources.pose.value;
  // A replay sweeps the whole floor in seconds; names that dodged it would never rest.
  const robot = canShowExactPose(state) && !replaying(state) && pose?.position ? project(pose.position[0], pose.position[1], 3, false) : null;
  if (robot) boxes.push([robot.x - 9, robot.y - 9, robot.x + 9, robot.y + 9]);
  boxes.push(...areaPlates(context, state, project));
  // The spots of the photo trip being built.
  for (const stop of state.workflow === "photos" ? state.photoMarks?.route?.stops ?? [] : []) {
    const at = project(stop.x, stop.y, 2, false);
    if (at) boxes.push([at.x - 13, at.y - 13, at.x + 13, at.y + 13]);
  }
  boxes.push(...controls);
  const cells = new Set<number>();
  const columns = Math.floor(bounds.width / CELL), rows = Math.floor(bounds.height / CELL);
  if (state.workflow === "draw" || state.workflow === "areaReview") {
    for (const circle of circles) {
      const center = project(circle.x, circle.y, 0, false);
      const edge = project(circle.x + circle.radius, circle.y, 0, false);
      if (!center || !edge) continue;
      const radius = Math.hypot(edge.x - center.x, edge.y - center.y);
      // Only cells on the canvas, where a plate can sit.
      const firstColumn = Math.max(0, Math.floor((center.x - radius) / CELL));
      const lastColumn = Math.min(columns, Math.floor((center.x + radius) / CELL));
      const firstRow = Math.max(0, Math.floor((center.y - radius) / CELL));
      const lastRow = Math.min(rows, Math.floor((center.y + radius) / CELL));
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        for (let row = firstRow; row <= lastRow; row += 1) {
          cells.add(row * 4096 + column);
        }
      }
    }
  }
  // The robot is the first box. A name moves only once the robot reaches it,
  // and then keeps its new place; a selected room's name may sit over the
  // robot when nothing else fits.
  return (x: number, y: number, width: number, robotToo: boolean): boolean => {
    for (let i = robot && !robotToo ? 1 : 0; i < boxes.length; i++) {
      const [left, top, right, bottom] = boxes[i]!;
      if (x < right && x + width > left && y < bottom && y + 20 > top) return true;
    }
    if (!cells.size) return false;
    for (let column = Math.floor(x / CELL); column <= Math.floor((x + width) / CELL); column += 1) {
      for (let row = Math.floor(y / CELL); row <= Math.floor((y + 20) / CELL); row += 1) {
        if (cells.has(row * 4096 + column)) return true;
      }
    }
    return false;
  };
};

/**
 * What a map tap does before it inspects the spot: it places a photo spot, moves
 * a past clean's replay to the trail under it, or opens the listed custom area
 * there. The layers that draw them are loaded by then.
 */
export const tapIntent = (state: WorkspaceState, point: MapPoint, toScreen: (point: MapPoint) => MapPoint | null): WorkspaceIntent | null =>
  state.workflow === "photos" && state.photoMarks?.route ? { type: "photo-tap", tap: point }
    : replaying(state) ? replayTap(state, point, toScreen) : areaTap(state, point);

export { mapHandles } from "./map-handles";

/** Paint the listed custom areas and the map-space markers in their overlay order. */
export function drawMapMarkers(
  context: CanvasRenderingContext2D, state: WorkspaceState, palette: CanvasPalette,
  camera: RendererCamera, inspected: MapPoint | null, lastSeenLabel: string,
): void {
  const project: ProjectMeters = (x, y, height, clip) => camera.projectMeters(x, y, height, clip);
  drawTrailArrows(context, state, palette, camera.viewport, camera.viewport.height / camera.visibleMeters, (x, y) => project(x, y, 0, false));
  if (state.workflow === "areas") drawAreas(context, state, palette, project);
  drawStairMarks(context, state, project);
  drawHazards(context, state, (x, y) => project(x, y, 0, true));
  drawViewpoints(context, state, palette, project);
  if (inspected) drawInspectMarker(context, inspected, palette, (x, y) => project(x, y, 0, false));
  if (state.seen) drawLastSeenDuringRun(context, state, palette, project, lastSeenLabel, camera.viewport.width);
}

/**
 * A stairs sign at each stair zone, as the Matic app labels stairs: dark
 * steps on a light disc. Its place is the zone's area centroid.
 */
function drawStairMarks(context: CanvasRenderingContext2D, state: WorkspaceState, project: ProjectMeters): void {
  for (const zone of visibleZones(state) ?? []) {
    if (zone.kind !== "stairs") continue;
    const centre = ringCentroid(zone.outline);
    const mark = centre && project(centre[0], centre[1], 0, true);
    if (!mark) continue;
    context.save();
    context.translate(mark.x, mark.y);
    context.beginPath();
    context.arc(0, 0, 11, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
    context.lineWidth = 1;
    context.strokeStyle = "rgb(31 32 34 / .35)";
    context.stroke();
    context.beginPath();
    context.moveTo(-6, 5);
    for (const [x, y] of [[-2, 5], [-2, 1], [2, 1], [2, -3], [6, -3]] as const) context.lineTo(x, y);
    context.lineWidth = 1.75;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.strokeStyle = "#1f2022";
    context.stroke();
    context.restore();
  }
}

/** The area centroid of a closed ring, or null for one with no area. */
const ringCentroid = (ring: readonly (readonly [number, number])[]): readonly [number, number] | null => {
  let twiceArea = 0;
  let x = 0;
  let y = 0;
  ring.forEach(([x0, y0], index) => {
    const [x1, y1] = ring[(index + 1) % ring.length]!;
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    x += (x0 + x1) * cross;
    y += (y0 + y1) * cross;
  });
  return Math.abs(twiceArea) < 1e-9 ? null : [x / (3 * twiceArea), y / (3 * twiceArea)];
};

export function drawLastSeenDuringRun(
  context: CanvasRenderingContext2D,
  state: WorkspaceState,
  palette: CanvasPalette,
  project: ProjectMeters,
  label: string,
  viewportWidth: number,
): void {
  if (!canShowLastSeenDuringRun(state) || !state.seen) return;
  const marker = project(state.seen.position[0], state.seen.position[1], 3, false);
  if (!marker || marker.x < 0 || marker.x > viewportWidth) return;
  context.save();
  context.beginPath();
  context.moveTo(marker.x, marker.y - 10);
  context.lineTo(marker.x + 10, marker.y);
  context.lineTo(marker.x, marker.y + 10);
  context.lineTo(marker.x - 10, marker.y);
  context.closePath();
  context.setLineDash([3, 2]);
  context.strokeStyle = rgba(palette.text, .95);
  context.lineWidth = 2;
  context.stroke();
  context.setLineDash([]);
  // Its words sit on a plate like a room's name, on the side with room for them.
  context.font = "600 12px system-ui, sans-serif";
  context.textAlign = "left";
  context.textBaseline = "middle";
  const width = context.measureText(label).width + 12;
  const right = marker.x + 14;
  const left = right + width <= viewportWidth - 4 ? right : Math.max(4, marker.x - 14 - width);
  context.fillStyle = rgba(palette.plate, .88);
  context.fillRect(left, marker.y - 10, width, 20);
  context.fillStyle = rgba(palette.text, 1);
  context.fillText(label, left + 6, marker.y);
  context.restore();
}

/** Historical marker eligibility is kept with its lazy drawing code. */
export const canShowLastSeenDuringRun = (state: WorkspaceState): boolean => {
  const marker = state.seen;
  const entry = state.resources.entry;
  return !!marker && state.pageActive && state.dataMode === "live" && state.map.available
    && state.selection.floorId === "current" && !state.floor.readOnly
    && !state.managedLock && state.activity === "docked" && !canShowExactPose(state)
    && marker.entryId === state.selection.entryId && marker.entryId === entry?.entryId
    && !!entry?.mapFloorCoherent && !!entry.mapSessionVerified
    && marker.mapSessionKey === entry.mapSessionKey
    && marker.mapSessionKey === state.resources.pose.value?.mapSessionKey;
};
