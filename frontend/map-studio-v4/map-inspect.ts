import { html, nothing, type TemplateResult } from "lit";
import type { FloorHazard, MapZoneOverlay, SceneModel } from "./backend-contracts";
import type { DateFormat, Localize, NoticePlaceholders, WorkspaceIntent, WorkspaceNotice, WorkspaceState } from "./contracts";
import { hazardEmoji, hazardLabel, visibleHazards } from "./floor-hazards";
import { icon, iconClose } from "./icons";
import { formatList } from "./localize";
import { formatDuration, formatRelativeDate } from "./time-formats";
import type { MapPoint } from "./renderer-camera";
import { pointInPolygon } from "./renderer-math";
import { replaying, trailVisible } from "./renderer-overlays";
import { visibleZones } from "./overlay-selection";
import type { RunTrail, TrailPoint } from "./run-history-data";
import { backingLinks, trailUpTo } from "./trail-path";
import { resolveSceneRoom } from "./spatial-identity";
import { statusCopy } from "./shell-presentation";
import { canFollowRobot, canSelectRooms, canShowExactPose, canStartMotion, heldReasonKey, roomKey } from "./state";
import { keepInView } from "./spot-reveal";
import { rgba, type CanvasPalette } from "./theme-probe";
import { motionBlockReason } from "./workflow-actions";
import { isFloorZone, zoneLabel, zoneNote, ZONE_FILL_ALPHA } from "./zone-style";
import type { MaticBackend } from "./backend";
import type { CircleDraft } from "./circle-form";
import type { StainDraft } from "./stain-form";
import type { RoomDraft } from "./room-editor";
import type { ZoneEdit } from "./zone-editor";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
type Polygon = readonly (readonly [number, number])[];

/** What a tap on the live map picked; the panel reads its details from the state each render. */
export type Inspected =
  | { readonly kind: "robot" }
  /** `spot` is the map key a tapped point belongs to; a room opened by a link has none. */
  | { readonly kind: "room"; readonly roomId: string; readonly at: MapPoint; readonly spot?: string; readonly stain?: StainDraft; readonly edit?: RoomDraft }
  | { readonly kind: "zone"; readonly zone: MapZoneOverlay; readonly at: MapPoint; readonly removal?: { readonly busy?: boolean; readonly problem?: string } }
  | { readonly kind: "hazard"; readonly hazard: FloorHazard }
  | { readonly kind: "trail"; readonly point: TrailPoint };

/** Taps inspect the live map on home and in Cleaning history; the other workflows use them to pick. */
const canInspect = (state: WorkspaceState): boolean =>
  state.dataMode === "live" && state.selection.floorId === "current" && !state.floor.readOnly
  && state.map.available && !state.comparisonActive && (state.workflow === "none" || state.workflow === "runs");

// How far from a tap, in CSS pixels, the robot or a trail point still counts as hit.
export const REACH_PIXELS = 22;

const insideZone = (zone: MapZoneOverlay, { x, y }: MapPoint): boolean =>
  pointInPolygon(x, y, zone.outline) && !zone.holes.some((hole) => pointInPolygon(x, y, hole));

const nearestPoint = (trail: RunTrail, pixels: (x: number, y: number) => number): TrailPoint | null => {
  let nearest: TrailPoint | null = null;
  let best = REACH_PIXELS;
  for (const point of trail.segments.flat()) {
    const distance = pixels(point[0], point[1]);
    if (distance < best) [nearest, best] = [point, distance];
  }
  return nearest;
};

/** Screen distance from a tapped map point; one that does not project, as behind the camera, is out of reach. */
const pixelsFrom = (at: MapPoint, toScreen: (point: MapPoint) => MapPoint | null) => {
  const here = toScreen(at);
  return (x: number, y: number): number => {
    const there = here && toScreen({ x, y });
    return here && there ? Math.hypot(there.x - here.x, there.y - here.y) : Infinity;
  };
};

/** A tap on the part of a past trail the map shows moves the replay there. */
export const replayTap = (state: WorkspaceState, at: MapPoint, toScreen: (point: MapPoint) => MapPoint | null): WorkspaceIntent | null => {
  const point = nearestPoint(trailUpTo(state.trail!, state.trailPoint), pixelsFrom(at, toScreen));
  return point && { type: "inspect-trail-point", point };
};

/**
 * The topmost thing under a map point: the robot, then an item on the floor,
 * a trail point, a robot zone and a room. `toScreen` projects a map point to CSS pixels.
 */
export const inspectAt = (
  state: WorkspaceState,
  scene: SceneModel,
  at: MapPoint,
  toScreen: (point: MapPoint) => MapPoint | null,
): Inspected | null => {
  if (!canInspect(state)) return null;
  // Measured on screen, since a tilted view squeezes the far side of the map.
  const pixels = pixelsFrom(at, toScreen);
  const position = canShowExactPose(state) && !replaying(state) ? state.resources.pose.value?.position : null;
  if (position && pixels(position[0], position[1]) < REACH_PIXELS) return { kind: "robot" };
  const hazard = visibleHazards(state).map((item) => ({ item, distance: pixels(item.x, item.y) }))
    .filter(({ distance }) => distance < REACH_PIXELS).sort((one, other) => one.distance - other.distance)[0];
  if (hazard) return { kind: "hazard", hazard: hazard.item };
  // A past clean's trail moves its replay instead (replayTap).
  const nearest = trailVisible(state) && !replaying(state) ? nearestPoint(state.trail!, pixels) : null;
  if (nearest) return { kind: "trail", point: nearest };
  // A carpet or hard-floor zone can fill a room, whose card then leads to it.
  const zones = visibleZones(state)?.filter((candidate) => insideZone(candidate, at)) ?? [];
  const zone = zones.find(({ kind }) => !isFloorZone(kind));
  if (zone) return { kind: "zone", zone, at };
  const { metersPerCell, origin } = scene.metadata;
  const cellX = at.x / metersPerCell - origin[0];
  const cellY = at.y / metersPerCell - origin[1];
  const rooms = scene.metadata.rooms.filter((room) => pointInPolygon(cellX, cellY, room.boundary));
  if (rooms.length !== 1) return zones[0] ? { kind: "zone", zone: zones[0], at } : null;
  const roomId = rooms[0]!.id;
  // Only a current map is known to be the one the key names.
  const spot = state.coherence === "current" && state.resources.entry?.mapSessionKey;
  return spot ? { kind: "room", roomId, at, spot } : { kind: "room", roomId, at };
};

/** A room as a tap at its centre picks it (a link, space-link.ts); null when it isn't on this map or the map can't be inspected. */
export const inspectRoom = (state: WorkspaceState, scene: SceneModel, roomId: string): Inspected | null => {
  const room = scene.metadata.rooms.find(({ id }) => id === roomId);
  if (!room || !canInspect(state)) return null;
  const { metersPerCell, origin } = scene.metadata;
  return { kind: "room", roomId, at: { x: (room.center[0] + origin[0]) * metersPerCell, y: (room.center[1] + origin[1]) * metersPerCell } };
};

/**
 * Where the inspected point sits along the trail, or null once the trail no
 * longer holds it. A point keeps its identity while the live trail grows and
 * thins; a reloaded trail closes the card.
 */
const trailPlace = (state: WorkspaceState, inspected: Inspected) => {
  if (inspected.kind !== "trail" || !state.trail || !trailVisible(state)) return null;
  const trail = state.trail;
  const points = trail.segments.flat();
  const position = points.indexOf(inspected.point);
  return position < 0 ? null : { points, position, trail };
};

/** Whether the room card offers its actions here; the live robot's state decides if they are enabled. */
const canActOnRoom = (state: WorkspaceState): boolean => state.workflow === "none" && state.dataMode === "live"
  && !state.floor.readOnly && state.host.connected && state.host.administrator && state.host.robotConnected
  && state.map.available && state.coherence === "current" && state.activity !== "problem";

/** Whether the robot can be sent to the tapped point: its coordinates mean nothing on a map that replaced the one tapped. */
const canGoToSpot = (state: WorkspaceState, { spot }: Extract<Inspected, { kind: "room" }>): boolean =>
  !!spot && spot === state.resources.entry?.mapSessionKey && canActOnRoom(state);

// The overlay repaints when its marker is another object, so a trail point keeps one.
const trailMarks = new WeakMap<TrailPoint, MapPoint>();

/** Where a room would be cut in two; `x` and `y` are its middle. */
export interface CutLine extends MapPoint {
  readonly start: MapPoint;
  readonly end: MapPoint;
}

/** The map point the inspect marker rings: a trail point, or the spot the robot can be sent to or clean. A cut shows its line instead. */
export const inspectMarker = (state: WorkspaceState, inspected: Inspected | null): MapPoint | CircleDraft | CutLine | null => {
  if (inspected?.kind === "room") {
    return canGoToSpot(state, inspected) ? inspected.stain ?? (inspected.edit?.kind === "split" ? inspected.edit.line : null) ?? inspected.at : null;
  }
  if (inspected?.kind !== "trail" || !trailPlace(state, inspected)) return null;
  const { point } = inspected;
  if (!trailMarks.has(point)) trailMarks.set(point, { x: point[0], y: point[1] });
  return trailMarks.get(point)!;
};

/** False once what was inspected left the map, so the panel closes. */
export const stillInspectable = (state: WorkspaceState, inspected: Inspected): boolean => {
  if (inspected.kind === "trail") {
    return state.map.available && !state.comparisonActive && trailPlace(state, inspected) !== null;
  }
  if (!canInspect(state)) return false;
  switch (inspected.kind) {
    case "robot": return canShowExactPose(state) && !!state.resources.pose.value?.position;
    case "room": return !!state.resources.scene.value?.metadata.rooms.some((room) => room.id === inspected.roomId);
    case "hazard": return visibleHazards(state).some(({ id }) => id === inspected.hazard.id);
    case "zone": return !!visibleZones(state)?.some((zone) => zone === inspected.zone
      || (!!zone.region && zone.region === inspected.zone.region));
  }
};

/** The floor a stain's circle would take. */
const drawDraft = (
  context: CanvasRenderingContext2D, { x, y, radius }: CircleDraft, palette: CanvasPalette,
  project: (x: number, y: number) => MapPoint | null,
): void => {
  context.beginPath();
  for (let step = 0; step < 48; step += 1) {
    const at = project(x + radius * Math.cos(step * Math.PI / 24), y + radius * Math.sin(step * Math.PI / 24));
    if (at) context.lineTo(at.x, at.y);
  }
  context.closePath();
  context.fillStyle = rgba(palette.accent, ZONE_FILL_ALPHA);
  context.fill();
  context.lineWidth = 5;
  context.strokeStyle = rgba(palette.onAccent, 1);
  context.stroke();
  context.lineWidth = 2.5;
  context.strokeStyle = rgba(palette.text, 1);
  context.stroke();
};

/** The line a room would be cut along. */
const drawCut = (
  context: CanvasRenderingContext2D, { start, end }: CutLine, palette: CanvasPalette,
  project: (x: number, y: number) => MapPoint | null,
): void => {
  const from = project(start.x, start.y);
  const to = project(end.x, end.y);
  if (!from || !to) return;
  context.beginPath();
  context.moveTo(from.x, from.y);
  context.lineTo(to.x, to.y);
  context.lineWidth = 7;
  context.strokeStyle = rgba(palette.onAccent, 1);
  context.stroke();
  context.lineWidth = 3;
  context.strokeStyle = rgba(palette.text, 1);
  context.stroke();
};

/** A ring around the inspected point, a stain's edge or a cut, on the 2D overlay above the trail. */
export const drawInspectMarker = (
  context: CanvasRenderingContext2D,
  point: MapPoint | CircleDraft | CutLine,
  palette: CanvasPalette,
  project: (x: number, y: number) => MapPoint | null,
): void => {
  if ("start" in point) return drawCut(context, point, palette, project);
  if ("radius" in point) return drawDraft(context, point, palette, project);
  const at = project(point.x, point.y);
  if (!at) return;
  context.beginPath();
  context.arc(at.x, at.y, 9, 0, Math.PI * 2);
  context.lineWidth = 5;
  context.strokeStyle = rgba(palette.onAccent, 1);
  context.stroke();
  context.lineWidth = 2.5;
  context.strokeStyle = rgba(palette.text, 1);
  context.stroke();
};

/** Shoelace area of a ring, in the square of its units. */
const ringArea = (ring: Polygon): number =>
  Math.abs(ring.reduce((sum, [x, y], index) => {
    const [nextX, nextY] = ring[(index + 1) % ring.length]!;
    return sum + x * nextY - nextX * y;
  }, 0)) / 2;

export interface InspectContext {
  readonly state: WorkspaceState;
  readonly scene: SceneModel;
  readonly inspected: Inspected;
  readonly t: Translate;
  readonly localize: Localize | undefined;
  readonly dates: DateFormat | undefined;
  readonly backend: MaticBackend | null | undefined;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly inspect: (inspected: Inspected) => void;
  /** What the card shows now, or null once it is closed. */
  readonly current: () => Inspected | null;
  readonly close: () => void;
}

interface Details {
  readonly emoji?: string;
  readonly title: string;
  readonly rows: readonly (readonly [string, string])[];
  readonly note?: string;
  readonly actionReason?: string;
  readonly actions: readonly TemplateResult[];
  /** The stain form or a zone question, in place of the actions. */
  readonly edit?: TemplateResult;
}

// Each form loads the first time someone opens it.
let editor: typeof import("./zone-editor") | undefined;
let stains: typeof import("./stain-form") | undefined;
let rooms: typeof import("./room-editor") | undefined;
const openForm = async ({ inspected, inspect, current, intent }: InspectContext, load: () => Promise<Inspected>): Promise<void> => {
  try {
    const next = await load();
    // The card may have closed or changed while the form loaded.
    if (current() === inspected) inspect(next);
  } catch {
    intent({ type: "set-notice", notice: { tone: "error", key: "v4_zone_form_failed", fallback: "The form couldn't load. Check your connection and try again." } });
  }
};
const openEditor = (context: InspectContext, next: (module: typeof import("./zone-editor")) => Inspected): Promise<void> =>
  openForm(context, async () => next(editor = await import("./zone-editor")));

// An edit can end after its card was closed or replaced. It then leaves the view
// alone, and a refusal becomes a notice.
const whileBusy = async (
  { inspect, current, close, intent, t }: InspectContext, busy: Inspected, edit: Promise<ZoneEdit>, refused: (problem: string) => Inspected,
  late = (reason: string): WorkspaceNotice => (
    { tone: "error", key: "v4_zone_refused", fallback: "Your last zone edit didn't go through. {reason}", placeholders: { reason } }),
): Promise<void> => {
  inspect(busy);
  const outcome = await edit;
  if ("notice" in outcome) intent({ type: "set-notice", notice: outcome.notice });
  const problem = "refused" in outcome ? t(...outcome.refused) : null;
  if (current() !== busy) {
    if (problem) intent({ type: "set-notice", notice: late(problem) });
  } else if (problem) inspect(refused(problem));
  else close();
};

const button = (label: string, onClick: () => void, disabled = false, describedBy?: string, kind = "ms-btn--sm") =>
  html`<button class="ms-btn ${kind}" type="button" ?disabled=${disabled} aria-describedby=${describedBy ?? nothing} @click=${onClick}>${label}</button>`;

const size = ({ state, t }: InspectContext, squareMetres: number): readonly [string, string] =>
  [t("v4_inspect_size", "Size"), t("v4_inspect_square_metres", "{area} m²", {
    area: new Intl.NumberFormat(state.locale, { maximumFractionDigits: squareMetres < 10 ? 1 : 0 }).format(squareMetres),
  })];

const roomDetails = (context: InspectContext, inspected: Extract<Inspected, { kind: "room" }>): Details | null => {
  const { state, scene, t, intent, inspect } = context;
  const room = scene.metadata.rooms.find(({ id }) => id === inspected.roomId);
  if (!room) return null;
  // One line under the name and size, so the card leaves the map in view.
  const facts: string[] = [];
  const catalog = state.resources.plans.status === "ready" ? state.resources.plans.value?.rooms ?? [] : [];
  const identity = resolveSceneRoom(room, catalog);
  const roomId = identity.status === "resolved" ? identity.roomId : null;
  const completed = roomId === null ? null : state.roomsLastCleaned[roomId];
  const roomSettings = catalog.find((item) => item.roomId === roomId);
  const floorTypes = state.floorTypes?.status === "ready" ? state.floorTypes : null;
  const on = (outlines: readonly Polygon[] | undefined) => outlines?.some((ring) => pointInPolygon(inspected.at.x, inspected.at.y, ring));
  const floor = on(floorTypes?.vent) ? t("v4_key_vent", "Floor vent") : on(floorTypes?.carpet) ? t("v4_key_carpet", "Carpet") : null;
  if (floor) facts.push(t("v4_inspect_here", "{floor} where you tapped", { floor }));
  if (state.currentArea && roomKey(state.currentArea) === roomKey(room.name)) {
    facts.push(t("v4_inspect_robot_here", "Robot is here"));
  }
  // While a clean is out, the card says where this room stands in it; its own starts would only wait.
  const busy = ["cleaning", "paused", "recharging", "heading_to_sink", "waiting_for_refill"].includes(state.activity);
  const queue = busy && state.resources.queue.value?.entryId === state.selection.entryId ? state.resources.queue.value : null;
  if (queue?.steps.length && roomId) {
    const inQueue = (item: { kind: string; id: string }) => item.kind === "room" && item.id === roomId;
    const step = queue.steps.find(inQueue);
    facts.push(step ? step.position === "current" ? t("v4_queue_current", "Cleaning now") : t("v4_inspect_queue_next", "Coming up in this clean")
      : queue.past.some(inQueue) ? t("v4_inspect_queue_done", "Done in this clean") : t("v4_inspect_queue_absent", "Not in this clean"));
  }
  if (typeof completed === "string") facts.push(t("v4_room_cleaned_when", "Cleaned {when}", { when: formatRelativeDate(completed, context.dates) }));
  if (roomSettings?.sharedCadenceProgress?.mopDue) facts.push(t("v4_room_mop_due", "Mop due"));
  const floorZones = visibleZones(state)?.filter((zone) => isFloorZone(zone.kind) && insideZone(zone, inspected.at)) ?? [];
  const canAct = canActOnRoom(state);
  const { stain, spot } = inspected;
  const unedited: Inspected = { kind: "room", roomId: inspected.roomId, at: inspected.at, ...spot ? { spot } : {} };
  const enabled = canStartMotion(state) && canSelectRooms(state);
  const blocked = canAct && roomId && !busy && !enabled ? heldReasonKey(state) ?? motionBlockReason(state) : null;
  const actionReason = blocked ? t(blocked.reasonKey, blocked.reason) : undefined;
  const replaced = spot === state.resources.entry?.mapSessionKey ? null
    : t("v4_zone_map_changed", "The map changed, so nothing was sent. Close this and tap the spot again.");
  if (stain && stains && roomId) {
    return { title: t("v4_stain_title", "Clean a stain"), rows: [], actions: [], edit: stains.stainForm(state, t, stain,
      replaced ?? (canAct && enabled ? null : actionReason ?? t("v4_stain_not_ready", "The robot can't start a clean right now.")), {
        change: (next) => inspect({ ...inspected, stain: next }),
        cancel: () => inspect(unedited),
        add: () => {
          const { x, y, radius } = stain;
          intent({ type: "send-to-inspected-room", service: "clean_stain", roomId, data: { x, y, radius, stain: stain.kind, map_session_key: spot! } });
          inspect(unedited);
        },
      }) };
  }
  if (inspected.edit && rooms && roomId) {
    const edit = inspected.edit;
    const show = (next: RoomDraft): Inspected => ({ ...inspected, edit: next });
    return { title: t("v4_room_edit", "Edit room"), rows: [], actions: [], edit: rooms.roomForm({ state, scene, t, room, at: inspected.at, draft: edit,
      blocked: replaced ?? (canAct && enabled ? null : actionReason ?? t("v4_room_edit_busy", "Can't edit rooms until the robot is connected and ready.")),
      change: (next) => inspect(show(next)),
      cancel: () => inspect(unedited),
      send: (body, done) => void whileBusy(context, show({ ...edit, busy: true }), rooms!.sendRoomEdit(context, { ...body, map_session_key: spot! }, done),
        (problem) => show({ ...edit, busy: false, problem }), (reason) => ({ tone: "error", key: "v4_room_edit_refused", fallback: "Your last room edit didn't go through. {reason}", placeholders: { reason } })),
    }) };
  }
  const reasonId = actionReason ? "inspect-action-reason" : undefined;
  return {
    title: room.name,
    rows: [size(context, ringArea(room.boundary) * scene.metadata.metersPerCell ** 2)],
    note: facts.join(" · "),
    ...(actionReason ? { actionReason } : {}),
    actions: [...canAct && roomId && !busy ? [
      button(t("v4_inspect_clean_room", "Clean"), () => intent({ type: "clean-inspected-room", roomId }), !enabled, reasonId, "ms-btn--primary"),
      // A link, or a map replaced since the tap, leaves only the room to go to.
      canGoToSpot(state, inspected)
        ? button(t("v4_action_go_to_spot", "Go to this spot"), () => intent({ type: "send-to-inspected-room", service: "go_to_spot", roomId, data: { ...inspected.at, map_session_key: spot! } }), !enabled, reasonId, "ms-btn--secondary")
        : button(t("v4_action_go_to_room", "Go to room"), () => intent({ type: "send-to-inspected-room", service: "go_to_room", roomId }), !enabled, reasonId, "ms-btn--secondary"),
      ...canGoToSpot(state, inspected) ? [button(t("v4_stain_title", "Clean a stain"),
        () => void openForm(context, async () => ({ ...unedited, stain: (stains = await import("./stain-form")).newStain(inspected.at) })), !enabled, reasonId, "ms-btn--secondary"),
      button(t("v4_zone_add", "Add a zone"),
        () => void openForm(context, async () => {
          // The drawing screen's chunk, so it opens whole.
          const [{ drawZone }] = await Promise.all([import("./zone-draw"), import("./plans-space")]);
          if (context.current() === inspected) {
            context.close();
            drawZone(intent, spot!);
          }
          return inspected;
        }), !enabled, reasonId, "ms-btn--secondary"),
      button(t("v4_room_edit", "Edit room"),
        () => void openForm(context, async () => {
          rooms = await import("./room-editor");
          return { ...unedited, edit: { kind: "choose" } };
        }), !enabled, reasonId, "ms-btn--secondary"),
      button(t("v4_map_from_here", "Map from here"),
        () => intent({ type: "send-to-inspected-room", service: "start_mapping", roomId, data: { ...inspected.at, map_session_key: spot! } }), !enabled, reasonId, "ms-btn--secondary")] : [],
    ] : [], ...canAct && state.resources.plans.status === "error"
      ? [button(t("v4_retry", "Try again"), () => intent({ type: "reload-plans" }), false, undefined, "ms-btn--secondary")] : [],
    ...floorZones.map((zone) => button(zoneLabel(zone.kind, t), () => inspect({ kind: "zone", zone, at: inspected.at }), false, undefined, "ms-btn--secondary"))],
  };
};

const zoneDetails = (context: InspectContext, inspected: Extract<Inspected, { kind: "zone" }>): Details => {
  const { state, t, inspect } = context;
  const { zone, at, removal } = inspected;
  const removable = !!zone.region && canActOnRoom(state);
  const names = new Map([...state.resources.plans.value?.rooms ?? [], ...state.resources.areas.value?.rooms ?? []]
    .map((room) => [room.roomId, room.name]));
  const rooms = [...new Set(zone.roomIds.flatMap((id) => names.get(id) ?? []))];
  const area = ringArea(zone.outline) - zone.holes.reduce((sum, hole) => sum + ringArea(hole), 0);
  return {
    title: zoneLabel(zone.kind, t),
    rows: [[t("v4_inspect_zone_effect", "What it does"), zoneNote(zone.kind, t)] as const, size(context, area), ...rooms.length
      ? [[t("v4_inspect_rooms", "Rooms"), formatList(state.locale, rooms)] as const] : []],
    // A zone Matic Map can remove, now or later, needs no pointer to the app.
    ...zone.region ? {} : { note: t("v4_zone_edit_elsewhere", "Edit this zone in the Matic app.") },
    actions: removable && !removal ? [button(t("v4_zone_remove", "Remove"),
      () => void openEditor(context, () => ({ kind: "zone", zone, at, removal: {} })), false, undefined, "ms-btn--secondary")] : [],
    ...removable && removal && editor ? { edit: editor.removalQuestion(t, zone.kind, removal, {
      cancel: () => inspect({ kind: "zone", zone, at }),
      remove: () => void whileBusy(context, { kind: "zone", zone, at, removal: { busy: true } },
        editor!.removeZone(context, zone), (problem) => ({ kind: "zone", zone, at, removal: { problem } })),
    }) } : {},
  };
};

const hazardDetails = ({ state, t, dates }: InspectContext, inspected: Extract<Inspected, { kind: "hazard" }>): Details => {
  // A later read can move it or name it differently while its card is open.
  const hazard = visibleHazards(state).find(({ id }) => id === inspected.hazard.id) ?? inspected.hazard;
  return {
    emoji: hazardEmoji(hazard.kind),
    title: hazardLabel(hazard.kind, t),
    rows: [...hazard.room ? [[t("v4_hazard_room", "Room"), hazard.room] as const] : [],
      [t("v4_hazard_found", "First seen"), formatRelativeDate(hazard.foundAt, dates)]],
    note: t("v4_hazard_note", "The robot marked this on its map. It goes away by itself once the robot sees a clear floor here."),
    actions: [],
  };
};

const trailDetails = (context: InspectContext, inspected: Extract<Inspected, { kind: "trail" }>): Details | null => {
  const { state, t, dates, inspect } = context;
  const place = trailPlace(state, inspected);
  if (!place) return null;
  const { points, position, trail } = place;
  const backing = backingLinks(trail)?.some((links, segmentIndex) => {
    const index = trail.segments[segmentIndex]!.indexOf(inspected.point);
    return index >= 0 && (links[index - 1] || links[index]);
  });
  const at = inspected.point[2];
  const first = points.find((candidate) => typeof candidate[2] === "number")?.[2];
  const time = typeof at !== "number" ? t("v4_inspect_time_unknown", "Not recorded")
    : new Intl.DateTimeFormat(dates?.language ?? state.locale, { dateStyle: "medium", timeStyle: "medium", timeZone: dates?.timeZone })
      .format(at * 1000);
  const step = (offset: number) => {
    const point = points[position + offset];
    if (point) inspect({ kind: "trail", point });
  };
  return {
    title: t("v4_inspect_trail_point", "Trail point"),
    rows: [
      [t("v4_inspect_time", "Robot here at"), time],
      ...typeof at === "number" && typeof first === "number" && at > first
        ? [[t("v4_inspect_into_clean", "Into the clean"), formatDuration(state.locale, at - first)] as const] : [],
      ...backing ? [[t("v4_inspect_movement", "Movement"), t("v4_key_backing", "Backing up")] as const] : [],
      [t("v4_inspect_point", "Point"), t("v4_inspect_point_of", "{number} of {count}", { number: position + 1, count: points.length })],
    ],
    note: t("v4_inspect_trail_note", "Times come from the robot. Arrows show the way it went."),
    actions: [
      button(t("v4_inspect_earlier", "Earlier point"), () => step(-1), position === 0),
      button(t("v4_inspect_later", "Later point"), () => step(1), position === points.length - 1),
    ],
  };
};

// Stop, Pause and Resume are the Now bar's; the card offers only Ride along.
const robotDetails = (context: InspectContext): Details => {
  const { state, t, localize, dates, intent } = context;
  const status = statusCopy(state, localize, dates);
  const actions: TemplateResult[] = [];
  if (state.followMode === "off" && canFollowRobot(state, "follow")) {
    actions.push(button(t("v4_ride_along_short", "Ride along"), () => intent({ type: "set-follow-mode", mode: "follow" })));
  }
  return {
    title: t("v4_inspect_robot", "Robot"),
    rows: [[t("v4_inspect_status", "Status"), status.title]],
    ...status.detail ? { note: status.detail } : {},
    actions,
  };
};

/** The details card for what was tapped, with the actions that fit the robot's state. */
export const inspectPanel = (context: InspectContext) => {
  const { inspected, t, close } = context;
  const details = inspected.kind === "robot" ? robotDetails(context)
    : inspected.kind === "room" ? roomDetails(context, inspected)
      : inspected.kind === "zone" ? zoneDetails(context, inspected)
        : inspected.kind === "hazard" ? hazardDetails(context, inspected)
        : trailDetails(context, inspected);
  if (!details) return nothing;
  // One fact reads beside the name, so the card covers less of the map.
  const fact = details.rows.length === 1 ? details.rows[0]! : null;
  return html`
    <style>
      .inspect { padding: var(--ms-space-2) var(--ms-space-3); font: var(--ms-t-meta); }
      .inspect:has(.zone-edit) { inline-size: 100%; }
      .inspect header { display: flex; align-items: center; justify-content: space-between; gap: var(--ms-space-2); }
      .inspect h2 { flex: 1; margin: 0; font: var(--ms-t-meta); font-weight: var(--ms-w-medium); overflow-wrap: anywhere; }
      .inspect dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0.125rem var(--ms-space-2); margin: var(--ms-space-1) 0 0; }
      .inspect dt { color: var(--ms-text-quiet); }
      .inspect dd { margin: 0; overflow-wrap: anywhere; }
      .inspect p { margin: var(--ms-space-1) 0 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
      .inspect-actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-1); margin-block-start: var(--ms-space-2); }
      .inspect-actions:empty { display: none; }
      .inspect-actions > :is(.ms-btn--primary, .ms-btn--secondary) { flex: 1 1 40%; }
    </style>
    <section ${keepInView(inspected, inspected.kind === "robot" ? null : inspected.kind === "zone" ? inspected.at : inspected.kind === "hazard" ? inspected.hazard : inspectMarker(context.state, inspected), !!details.edit)}
      class="inspect ms-surface ms-surface--floating" data-inspect=${inspected.kind} aria-labelledby="inspect-title">
      <header>
        <h2 id="inspect-title" aria-live="polite">${details.emoji ? html`<span aria-hidden="true">${details.emoji}</span> ` : nothing}${details.title}</h2>
        ${fact ? html`<span class="ms-meta" aria-live="polite"><span class="ms-sr-only">${fact[0]} </span>${fact[1]}</span>` : nothing}
        <button class="ms-btn ms-btn--icon" type="button" aria-label=${t("v4_inspect_close", "Close details")}
          title=${t("v4_inspect_close", "Close details")} @click=${close}>${icon(iconClose)}</button>
      </header>
      <dl aria-live="polite" ?hidden=${!!fact || !details.rows.length}>${(fact ? [] : details.rows).map(([term, detail]) => html`<dt>${term}</dt><dd>${detail}</dd>`)}</dl>
      ${details.note ? html`<p aria-live="polite">${details.note}</p>` : nothing}
      ${details.edit ?? html`<div class="inspect-actions">${details.actions}</div>`}
      ${details.actionReason ? html`<p id="inspect-action-reason">${details.actionReason}</p>` : nothing}
    </section>
  `;
};
