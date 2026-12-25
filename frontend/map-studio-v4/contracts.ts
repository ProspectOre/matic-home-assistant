import type { RouteMarks } from "./photo-route-marks";
import type { AreaOutline } from "./area-outline";
import type { MaticBackend } from "./backend";
import type { EditableZoneKind } from "./backend-schema";
import type { ManualRoomSequencePreview, QueueSnapshot } from "./backend-contracts";
import type { Destination, RobotAlerts } from "./robot-report";
import type { RunHistory, RunTrail } from "./run-history-data";
import type { Space } from "./spaces";
export const MAP_ZOOM_MIN = 100;
export const MAP_ZOOM_MAX = 1000;
export const MAX_ROOM_SEQUENCE_SIZE = 100;
export const MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE = 256;
export const DRAW_BRUSH_MIN_METERS = 0.2;
export const DRAW_BRUSH_MAX_METERS = 2.5;

type CoherenceState =
  | "booting"
  | "verifying"
  | "current"
  | "degraded"
  | "blocked"
  | "unavailable";

/** The panel's colour scheme from Home Assistant's theme; "" lets the device decide. */
export type ColorScheme = "light" | "dark" | "";
type DataMode = "live" | "history";
export type MapView = "three" | "top";
type FollowMode = "off" | "follow" | "ride";
export type MapQuality = "auto" | "efficient" | "balanced" | "maximum";
export type MapAppearance = "photo" | "rooms";
export type Localize = (key: string, placeholders?: Record<string, unknown>) => string;

export interface RobotChoice {
  readonly entryId: string;
  readonly label: string;
}

/** The switchable map layers one robot shows, as its user last left them. */
export interface LayerChoice {
  /** The trail of the run in progress. */
  readonly trail: boolean;
  readonly wifi: boolean;
  readonly floorTypes: boolean;
  readonly zones: boolean;
  readonly labels: boolean;
}

export interface CameraPreference {
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
  readonly targetX: number;
  readonly targetZ: number;
}

export type RobotActivity =
  | "idle"
  | "docked"
  | "starting"
  | "cleaning"
  | "paused"
  | "returning"
  | "recharging"
  | "heading_to_sink"
  | "waiting_for_refill"
  | "stopping"
  | "problem"
  | "unknown";

export type Workflow =
  | "none"
  | "rooms"
  | "draw"
  | "plan"
  | "plans"
  | "areas"
  | "areaReview"
  | "history"
  | "runs"
  | "photos"
  | "robot";

export type CommandState = "idle" | "pending" | "starting" | "settling" | "failed";
export type DrawTool = "paint" | "erase" | "pan" | "outline";
export type CoordinateEditTool = Extract<DrawTool, "paint" | "erase" | "outline">;

/** Captures the authority generation, tool, and immutable draft baseline that
 * admitted one coordinate edit, so stale commits are rejected before overwrite. */
export interface CoordinateEditCapture {
  readonly generation: number;
  readonly tool: CoordinateEditTool;
  readonly floorToken: string;
  readonly baselineCircles: readonly AreaCircle[];
  readonly baselineOutline: AreaOutline | null;
}

export type DialogKind =
  | "discardDraft"
  | "confirmDeletePlan"
  | "confirmDeleteArea"
  | "confirmDeleteSchedule"
  | "confirmResetCadence";

/** "both" resets a shared schedule whose counting Home Assistant can't confirm. */
export type CadenceResetMode = "mop" | "coverage" | "both";

export interface ResetCadenceAction {
  readonly id: "reset-room-cadence";
  readonly planId: string;
  readonly roomId: string;
  readonly mode: CadenceResetMode;
}

export interface DeleteSharedCadenceAction {
  readonly id: "delete-schedule";
  readonly planId: string;
  readonly roomId: string;
  readonly expectedToken: string;
}

/** A change to a room or custom area in the running clean (docs/queue-changes.md). */
export interface QueueChangeAction {
  readonly id: "change-queue";
  readonly change: "skip_room" | "clean_room_next" | "clean_room_again";
  readonly kind: "room" | "area";
  readonly targetId: string;
  /** The room's or area's name, for the result notice. */
  readonly name: string;
  readonly cleaningMode?: CleaningMode;
  readonly coverageSetting?: CoverageSetting;
  /** In-memory owner/catalog fence captured by the rendered queue control. */
  readonly scope: {
    readonly ownerUserKey: string | null;
    readonly ownerEntryKey: string | null;
    readonly entryId: string | null;
    readonly floorId: string;
    readonly generation: number;
    readonly catalog: object;
    readonly revision: number;
  };
}

/** The robot and native mission named when the user pressed Repeat. */
export interface RepeatCleanAction {
  readonly id: "repeat-clean";
  readonly token: string;
  readonly entryId: string;
}

export interface AcknowledgeQueueUncertainAction {
  readonly id: "acknowledge-queue-uncertain";
  /** Opaque operation token prevents a stale recovery button clearing newer work. */
  readonly token: string;
  readonly scope: QueueChangeAction["scope"];
}

/** A robot setting Home Assistant exposes as an entity, named by its `matic_setting` attribute. */
export type RobotSettingKey = "cleaning_mode" | "coverage_setting" | "deep_mop" | "water_flow" | "pet_waste_avoidance" | "child_lock" | "tiptoe" | "tiptoe_start" | "tiptoe_end";

/** Set one robot setting through its entity: on or off, a "HH:MM" time, or a select's option. */
export interface RobotSettingAction {
  readonly id: "set-robot-setting";
  readonly setting: RobotSettingKey;
  readonly value: boolean | string;
}

/** Told once whether this save was acknowledged, so Discard changes? settles on its own save. */
export type SaveSettled = (saved: boolean) => void;

export type WorkspaceAction = { readonly id: string; readonly settled?: SaveSettled } | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction | RepeatCleanAction | RobotSettingAction;

export interface ResourceStamp {
  readonly entryKey: string;
  readonly generation: number;
  readonly floorKey: string;
  readonly missionKey: string;
  readonly revision: number;
}

export interface FloorPresentation {
  readonly classifiedCount: number;
  readonly displayName: string;
  readonly readOnly: boolean;
}

export interface MapSafetyState {
  readonly available: boolean;
  readonly complete: boolean;
  readonly floorCoherent: boolean;
  readonly sessionVerified: boolean;
  readonly exactPose: boolean;
}

interface HostState {
  readonly connected: boolean;
  readonly administrator: boolean;
  readonly robotConnected: boolean;
  readonly robotCount: number;
}

interface DrawState {
  readonly outline?: AreaOutline | null;
  readonly outlineUndo?: readonly (AreaOutline | null)[];
  readonly outlineRedo?: readonly (AreaOutline | null)[];
  readonly zoomPercent: number;
  readonly zoomOriginX: number;
  readonly zoomOriginY: number;
  readonly brushMeters: number;
  readonly tool: DrawTool;
  readonly dirty: boolean;
  readonly strokeCount: number;
  readonly circles: readonly AreaCircle[];
  readonly undo: readonly (readonly AreaCircle[])[];
  readonly redo: readonly (readonly AreaCircle[])[];
}

export interface ResourceState<T> {
  readonly status: LoadStatus;
  readonly value: T | null;
  readonly problem: string | null;
}

export interface WorkspaceResources {
  readonly catalog: ResourceState<readonly MapEntry[]>;
  readonly entry: MapEntry | null;
  readonly scene: ResourceState<SceneModel>;
  readonly pose: ResourceState<PoseModel>;
  readonly history: ResourceState<HistoryCatalog>;
  readonly plans: ResourceState<PlansCatalog>;
  readonly queue: ResourceState<QueueSnapshot>;
  readonly areas: ResourceState<AreasCatalog>;
  readonly runs: ResourceState<RunHistory>;
}

/** A historical trail endpoint only; never a live pose or movement authority. */
export interface LastSeenDuringRun {
  readonly entryId: string;
  readonly mapSessionKey: string;
  readonly position: readonly [number, number];
}

export interface AdmittedManualRoomPreview {
  readonly key: string;
  readonly generation: number;
  readonly floorKey: string;
  readonly missionKey: string;
  readonly preview: ManualRoomSequencePreview;
}

export type PlanView = "run" | "edit";
/** One surveyed map cell: its centre in metres, mean signal in dBm, reading count and newest reading in epoch seconds. */
export interface WifiSignalCell {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly dbm: number;
  readonly samples: number;
  readonly updatedAt: number;
}

/** The survey's summary of one room, weakest first in the layer. */
export interface WifiRoomSignal {
  readonly name: string;
  readonly dbm: number;
  readonly weakest: number;
  readonly samples: number;
}

export interface WifiSignalLayer {
  readonly status: "loading" | "ready" | "failed";
  readonly surveying: boolean;
  readonly cells: readonly WifiSignalCell[];
  readonly rooms: readonly WifiRoomSignal[];
}

/** A closed outline in map metres; outlines inside another of the same layer are holes. */
export type FloorTypeOutline = readonly (readonly [x: number, y: number])[];

export interface FloorTypesLayer {
  readonly status: "loading" | "ready" | "failed";
  readonly carpet: readonly FloorTypeOutline[];
  readonly vent: readonly FloorTypeOutline[];
}

type PendingAction = "run-plan" | "save-plan" | `setting:${RobotSettingKey}`;

export interface PlanDraft {
  readonly id: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly runBehavior: "intelligent" | "ordered";
  readonly rooms: readonly import("./backend-contracts").PlanRoom[];
  readonly returnToBase: boolean;
  readonly occupancyAware: boolean;
  /** Per-room sensor overrides set by action; Matic Map keeps them as saved. */
  readonly occupancySensors: Readonly<Record<string, string>>;
  readonly dirty: boolean;
  /** Rooms unticked in Edit keep their settings and schedule here until Save; never sent. */
  readonly parkedRooms: readonly import("./backend-contracts").PlanRoom[];
  /**
   * The plan's custom areas in run order. Each runs after its `slot` rooms,
   * so the draft's run order is its rooms with every area in its place.
   */
  readonly areas: readonly PlanDraftArea[];
  /** Areas unticked in Edit keep their settings here until Save; never sent. */
  readonly parkedAreas?: readonly PlanDraftArea[];
}

/** A saved custom area in a plan draft. An area runs every time, so it has no room schedule. */
export interface PlanDraftArea {
  readonly areaId: string;
  /** The name the plans list sent, shown when the areas list no longer holds the area. */
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly smartStop: boolean;
  /** How many of the draft's rooms run before it; an area keeps this place as rooms rotate. */
  readonly slot: number;
}

/** A zone being drawn on the map `mapKey` names, in place of a custom area. */
export interface ZoneTask {
  readonly kind: EditableZoneKind;
  readonly mapKey: string;
  readonly busy?: boolean;
  /** Why the robot didn't get this drawing: a translation key and its English text. */
  readonly refused?: { readonly reason: readonly [string, string]; readonly circles: readonly AreaCircle[] };
}

interface AreaDraft {
  readonly id: string | null;
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly smartStop: boolean;
  readonly status: "new" | "current" | "review" | "stale" | "unknown";
  readonly canRebind: boolean;
  readonly dirty: boolean;
  readonly zone?: ZoneTask;
}

export interface WorkspaceSelection {
  readonly entryId: string | null;
  readonly entrySource: "host" | "user";
  readonly floorId: string;
  readonly historyId: string | null;
  readonly roomIds: readonly string[];
  readonly roomSettings: readonly import("./backend-contracts").PlanRoom[];
  readonly useRoomSchedule: boolean;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly planId: string | null;
  readonly areaId: string | null;
  /** The run Activity opens on. */
  readonly runId: string | null;
}

export type NoticeTone = "info" | "success" | "warning" | "error";
/** A timestamp a view formats as it renders, so a language change reaches it. */
interface NoticeDate { readonly date: string }
export type NoticePlaceholders = Readonly<Record<string, string | number | NoticeDate>>;

/**
 * A workspace notice names its copy; views translate it at render time with
 * `translate(localize, key, fallback, placeholders, dates)`.
 */
export interface WorkspaceNotice {
  readonly tone: NoticeTone;
  readonly key: string;
  readonly fallback: string;
  readonly placeholders?: NoticePlaceholders;
  /** The room or area of a refused change to the running clean; its row in the list shows the reason. */
  readonly target?: Pick<QueueChangeAction, "kind"> & { readonly id: string };
}

export const notice = (
  tone: NoticeTone,
  key: string,
  fallback: string,
  placeholders?: NoticePlaceholders,
): WorkspaceNotice => placeholders ? { tone, key, fallback, placeholders } : { tone, key, fallback };

const NOTICE_TONES: ReadonlySet<unknown> = new Set<NoticeTone>(["info", "success", "warning", "error"]);
const NOTICE_KEY = /^v4_[a-z0-9_]+$/u;
const NOTICE_PLACEHOLDER = /^[a-z][a-z0-9_]*$/u;
const NOTICE_FALLBACK_MAX = 400;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

// Own data values only: an accessor has no `value` and is rejected.
const ownValue = (value: object, name: string): unknown => Object.getOwnPropertyDescriptor(value, name)?.value;

// Exactly `{ date }`, holding a timestamp `Date.parse` accepts.
const readNoticeDate = (value: unknown): NoticeDate | null => {
  if (!isPlainObject(value)) return null;
  const names = Reflect.ownKeys(value);
  const date = ownValue(value, "date");
  return names.length === 1 && typeof date === "string" && Number.isFinite(Date.parse(date))
    ? Object.freeze({ date })
    : null;
};

const readNoticePlaceholders = (value: unknown): NoticePlaceholders | null => {
  if (!isPlainObject(value)) return null;
  const values: Record<string, string | number | NoticeDate> = {};
  for (const name of Reflect.ownKeys(value)) {
    if (typeof name !== "string" || !NOTICE_PLACEHOLDER.test(name)) return null;
    const entry = ownValue(value, name);
    const read = typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry))
      ? entry
      : readNoticeDate(entry);
    if (read === null) return null;
    values[name] = read;
  }
  return Object.freeze(values);
};

/**
 * Reads each field of an untrusted notice once and returns a frozen copy built
 * from those reads, or null when any of them is invalid.
 */
export function readWorkspaceNotice(value: unknown): WorkspaceNotice | null {
  if (!isPlainObject(value)) return null;
  const { tone, key, fallback, placeholders, target } = value;
  if (!NOTICE_TONES.has(tone) || typeof key !== "string" || !NOTICE_KEY.test(key)
    || typeof fallback !== "string" || fallback.length === 0 || fallback.length > NOTICE_FALLBACK_MAX) return null;
  const values = placeholders === undefined ? undefined : readNoticePlaceholders(placeholders);
  if (values === null) return null;
  const read = notice(tone as NoticeTone, key, fallback, values);
  // Without a usable target the reason shows as a plain notice.
  const { kind, id } = isPlainObject(target) ? target : {};
  return Object.freeze(typeof id === "string" && (kind === "room" || kind === "area") ? { ...read, target: Object.freeze({ kind, id }) } : read);
}

/** What effects report: the robot, its maps and catalogs, and the command in flight. */
/** A saved viewpoint: where the robot stands, in map metres, and the way its camera faces. */
export interface ViewpointMark {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Radians, counter-clockwise from the map's +x axis. */
  readonly heading: number;
}

/** A viewpoint being placed: the spot once the map is tapped, and the way the camera faces. */
export interface ViewpointDraft {
  readonly spot: { readonly x: number; readonly y: number } | null;
  readonly heading: number;
}

export interface PhotoMarks {
  /** The map the viewpoints belong to; they are drawn only while it is shown. */
  readonly mapSessionKey: string;
  readonly viewpoints: readonly ViewpointMark[];
  /** A viewpoint being placed on this map; while it is set, a map tap places or aims it. */
  readonly draft: ViewpointDraft | null;
  /** The photo check being built on this map; while it is set, a map tap adds or aims a stop. */
  readonly route: RouteMarks | null;
  /** Where the map was last tapped for `route`, until Photos has used it. */
  readonly tap: { readonly x: number; readonly y: number } | null;
}

export interface ReportedState extends RobotAlerts {
  readonly robotSettings: RobotSettings;
  readonly robotDetails: RobotDetails;
  readonly roomsLastCleaned: Readonly<Record<string, string>>;
  readonly lastRun: ManagedRunSummary | null;
  /** The plan run the robot paused in, kept while it stays paused so an ending run shows (`pausedRunEnded`). */
  readonly heldRunId: string | null;
  readonly nextSchedule: ScheduledRun | null;
  readonly smartStop: SmartStopStatus | null;
  /** The robot trail drawn on the map: the run in progress (`live`) or one from Cleaning history. */
  readonly trail: RunTrail | null;
  /** Saved viewpoints Photos read last; drawn only while Photos is open, on the map they were read for. */
  readonly photoMarks: PhotoMarks | null;
  readonly seen?: LastSeenDuringRun | undefined;
  /** Object URLs of robot map pictures by history id. */
  readonly runThumbnails: Readonly<Record<string, string>>;
  readonly pageActive: boolean;
  /** Optional workflow chunks may load after the map opportunity or bounded fallback. */
  readonly optionalUiReady: boolean;
  /** Queue action code is admitted only after optional UI/map admission. */
  readonly queueControllerStatus: "idle" | "loading" | "ready" | "error";
  /** Monotonic invalidation for queue buttons retained across scope roundtrips. */
  readonly queueScopeRevision: number;
  readonly owner: { readonly userKey: string; readonly entryKey: string | null } | null;
  readonly draftFloorOrdinal: number | null;
  readonly draftMapSessionKey: string | null;
  readonly generation: number;
  readonly coherence: CoherenceState;
  readonly dataMode: DataMode;
  readonly activity: RobotActivity;
  readonly command: CommandState;
  readonly unconfirmedStart?: boolean;
  /** An unknown plan write stays fenced through its late reply and a fresh read. */
  readonly planWriteBlock: "pending" | "refresh" | null;
  /** True while a recheck the user asked for ("Try again") reads the catalog. */
  readonly rechecking: boolean;
  /** A queue change Home Assistant is still confirming with the robot. */
  readonly queuePending: boolean;
  readonly pendingChange?: Pick<QueueChangeAction, "change" | "name"> | undefined;
  /** Opaque token for the active owner's unconfirmed queue change, if any. */
  readonly queueUncertainToken: string | null;
  /** The Wi-Fi signal layer; null while hidden. */
  readonly wifiSignal: WifiSignalLayer | null;
  /** The carpet and vent layer; null while hidden. */
  readonly floorTypes: FloorTypesLayer | null;
  readonly coverageHidden?: boolean;
  readonly liveCoverage?: Record<"vacuum" | "mop" | "both", readonly FloorTypeOutline[]> | null | undefined;
  readonly comparisonActive: boolean;
  readonly historyCameras: Readonly<Partial<Record<MapView, CameraPreference>>>;
  readonly managedLock: boolean;
  readonly batteryPercent: number | null;
  /** The Current room sensor: the room phrase the robot reports, if any. */
  readonly currentArea: string | null;
  readonly goingTo: Destination | null;
  readonly robotRun: RobotRunStatus | null;
  readonly floor: FloorPresentation;
  readonly map: MapSafetyState;
  readonly host: HostState;
  readonly resources: WorkspaceResources;
  readonly manualRoomPreview: ResourceState<AdmittedManualRoomPreview>;
  /** The plan service write Home Assistant is handling while `command` is pending. */
  readonly pendingAction: PendingAction | null;
  /** This user's home shortcuts for the open robot, in their chosen order (HA frontend user data). */
  readonly homePins: HomePins;
  readonly notice: WorkspaceNotice | null;
  readonly robotLabel: string;
  readonly robots: readonly RobotChoice[];
  readonly locale: string;
  /** Home Assistant's unit system measures length in miles and feet. */
  readonly imperial: boolean;
}

/** What the user has open: the workflow, its drafts and selection, and the cameras. */
export interface ViewState {
  readonly workflow: Workflow;
  readonly floorOrigin?: Workflow;
  readonly photoFromActivity?: boolean;
  /** The last workflow open in each space; a space opens where it was left. */
  readonly places: Readonly<Record<Space, Workflow>>;
  /** The space robot settings were opened from, and return to. */
  readonly robotReturn: Space;
  readonly fullMap: boolean;
  readonly precisionOpen: boolean;
  readonly dialog: DialogKind | null;
  readonly cadenceResetRequest: { readonly planId: string; readonly roomId: string; readonly mode: CadenceResetMode } | null;
  readonly scheduleDeleteRequest: {
    readonly planId: string;
    readonly roomId: string;
    readonly roomName: string;
    readonly expectedToken: string;
    readonly planNames: readonly string[];
  } | null;
  readonly narrowHint: boolean;
  readonly view: MapView;
  readonly appearance: MapAppearance;
  readonly labelsVisible: boolean;
  /** The live robot's configured zones are shown unless the user hides this layer. */
  readonly zonesVisible: boolean;
  readonly followMode: FollowMode;
  readonly followOrigin?: Pick<WorkspaceState, "view" | "appearance"> | undefined;
  /** The view that returns after a task that looks straight down. */
  readonly homeView: MapView | null;
  readonly roomCandidates: readonly string[];
  readonly quality: MapQuality;
  readonly cameras: Readonly<Partial<Record<MapView, CameraPreference>>>;
  /** Only preferences belonging to the verified live map can be restored. */
  readonly cameraKey: string | null;
  /** Saved layer choices by robot entry id (layer-choices.ts). */
  readonly layerChoices: Readonly<Record<string, LayerChoice>>;
  readonly taskCameras: Readonly<Partial<Record<MapView, CameraPreference>>>;
  readonly taskCameraKey: string | null;
  readonly draw: DrawState;
  readonly manualRoomPreviewRetry: number;
  readonly selection: WorkspaceSelection;
  readonly planDraft: PlanDraft;
  /** Inside the plan workflow: the saved plan's Run view or the draft's Edit view. */
  readonly planView: PlanView;
  readonly directPlanEdit?: boolean;
  /** Where the open plan was opened from; Back and Escape from Run return there. */
  readonly planOrigin: PlanOrigin;
  /** The Edit row whose settings are open; one at a time. */
  readonly expandedRoom: string | null;
  /** Custom areas: the row in focus or under the pointer, its area highlighted on the map. */
  readonly areaFocus?: string | null;
  readonly areaDraft: AreaDraft;
  readonly areaDraftFloorToken: string | null;
  /** Where a new custom area was opened, so Cancel and Back return there. */
  readonly areaOrigin: "home" | "plans";
  /** The custom area list opened the drawing or the area shown. */
  readonly areaFromList: boolean;
}

export interface WorkspaceState extends ReportedState, ViewState {}

export type WorkspaceIntent =
  | { readonly type: "clean-inspected-room"; readonly roomId: string }
  | { readonly type: "send-to-inspected-room"; readonly service: "go_to_room" | "go_to_spot" | "clean_stain"; readonly roomId: string; readonly data?: Readonly<Record<string, unknown>> }
  | { readonly type: "set-host"; readonly host: HostState }
  | {
      readonly type: "set-operational-state";
      readonly coherence: CoherenceState;
      readonly activity: RobotActivity;
      readonly command?: CommandState;
    }
  | { readonly type: "set-narrow-hint"; readonly value: boolean }
  | { readonly type: "set-view"; readonly view: MapView }
  | { readonly type: "set-appearance"; readonly appearance: MapAppearance }
  | { readonly type: "set-quality"; readonly quality: MapQuality }
  | {
      readonly type: "set-camera";
      readonly view: MapView;
      readonly camera: CameraPreference;
    }
  | { readonly type: "toggle-labels" }
  | { readonly type: "toggle-zones" }
  | { readonly type: "toggle-wifi-signal" }
  | { readonly type: "toggle-coverage" }
  | { readonly type: "toggle-floor-types" }
  | { readonly type: "set-follow-mode"; readonly mode: FollowMode; readonly manual?: boolean }
  | { readonly type: "show-room-candidates"; readonly roomIds: readonly string[] }
  | { readonly type: "set-room-daily-limit"; readonly roomId: string; readonly limit: number | null }
  | { readonly type: "open-workflow"; readonly workflow: Workflow }
  | { readonly type: "open-space"; readonly space: Space }
  | { readonly type: "open-robot-settings" }
  | { readonly type: "open-run"; readonly runId: string }
  | { readonly type: "enter-full-map" }
  | { readonly type: "exit-full-map" }
  | { readonly type: "set-precision-open"; readonly value: boolean }
  | { readonly type: "set-zoom"; readonly value: number; readonly originX?: number; readonly originY?: number }
  | { readonly type: "step-zoom"; readonly factor: number }
  | { readonly type: "fit-map" }
  | { readonly type: "set-brush"; readonly value: number }
  | { readonly type: "set-draw-tool"; readonly tool: DrawTool }
  | { readonly type: "mark-draft"; readonly strokeDelta: number }
  | { readonly type: "undo-draft" }
  | { readonly type: "clear-draft" }
  | { readonly type: "discard-draft" }
  | {
      readonly type: "set-draft-circles";
      readonly outline?: AreaOutline | null;
      readonly circles: readonly AreaCircle[];
      readonly coordinateEdit: CoordinateEditCapture;
    }
  | { readonly type: "redo-draft" }
  | { readonly type: "toggle-room"; readonly roomId: string }
  /** Moves a plan room a map edit removed to the room now on the map with its name. */
  | { readonly type: "relink-room"; readonly roomId: string; readonly toRoomId: string }
  | { readonly type: "select-all-rooms" }
  | { readonly type: "clear-selection" }
  | {
      readonly type: "patch-room-settings";
      readonly roomId: string;
      readonly cleaningMode?: CleaningMode;
      readonly coverageSetting?: CoverageSetting;
      readonly smartStop?: boolean;
      readonly smartStopThreshold?: number;
    }
  | { readonly type: "set-use-room-schedule"; readonly value: boolean }
  | {
    /** The whole-clean setting: the default for later rooms, written to every selected room. */
    readonly type: "set-clean-settings";
    readonly cleaningMode?: CleaningMode;
    readonly coverageSetting?: CoverageSetting;
  }
  | { readonly type: "retry-room-preview" }
  | { readonly type: "request-room-cadence-reset"; readonly planId: string; readonly roomId: string; readonly mode: CadenceResetMode }
  | {
      readonly type: "request-schedule-delete";
      readonly planId: string;
      readonly roomId: string;
      readonly expectedToken: string;
    }
  | { readonly type: "set-floor"; readonly floorId: string }
  | { readonly type: "select-entry"; readonly entryId: string }
  | { readonly type: "set-history"; readonly historyId: string | null }
  | { readonly type: "refresh-history"; readonly historyId?: string }
  | { readonly type: "invalidate-history"; readonly historyIds: readonly string[] }
  | { readonly type: "archive-access-denied" }
  | { readonly type: "set-comparison-active"; readonly value: boolean }
  | { readonly type: "select-plan"; readonly planId: string | null; readonly origin?: "home" | "rooms"; readonly edit?: boolean }
  | { readonly type: "select-area"; readonly areaId: string | null; readonly workflow?: "areaReview" }
  | { readonly type: "focus-area"; readonly areaId: string | null }
  | { readonly type: "set-plan-view"; readonly view: PlanView; readonly roomId?: string | null }
  /** Opens one room's or custom area's settings over plan Edit or Choose rooms; null closes them. */
  | { readonly type: "open-room"; readonly roomId: string | null }
  | { readonly type: "set-plan-enabled"; readonly enabled: boolean }
  | { readonly type: "patch-plan-draft"; readonly patch: Partial<PlanDraft> }
  | { readonly type: "patch-area-draft"; readonly patch: Partial<AreaDraft> }
  | { readonly type: "set-notice"; readonly notice: WorkspaceNotice | null }
  | { readonly type: "open-dialog"; readonly dialog: DialogKind }
  | { readonly type: "dismiss-top-layer" }
  | { readonly type: "set-home-pin"; readonly pin: HomePin; readonly pinned: boolean }
  | { readonly type: "move-home-pin"; readonly pin: HomePin; readonly direction: number }
  | { readonly type: "reload-plans" }
  | { readonly type: "reload-home-pins" }
  /** Draws a trail on the map, `live` for the run in progress; null hides it. */
  | { readonly type: "show-trail"; readonly trail: string | null; readonly snapshotId?: string }
  /** Selects a point in the currently shown run trail from Activity's scrubber. */
  | { readonly type: "inspect-trail-point"; readonly position: number }
  /** Photos' saved viewpoints for the map, or null while a read is under way. */
  | { readonly type: "show-photo-marks"; readonly marks: PhotoMarks | null }
  /** Starts, turns or ends placing a viewpoint on the map Photos shows. */
  | { readonly type: "edit-viewpoint"; readonly draft: ViewpointDraft | null }
  /** A map tap while a viewpoint is placed: the first sets its spot, later ones aim it. */
  | { readonly type: "place-viewpoint"; readonly point: { readonly x: number; readonly y: number } }
  | { readonly type: "load-run-thumbnail"; readonly id: string };

/** A saved plan or custom area shown on home as a one-tap shortcut. */
export interface HomePin {
  readonly kind: "plan" | "area";
  readonly id: string;
}

/** `unavailable`: no Home Assistant connection to read user data with, so home shows none and says nothing. */
interface HomePins {
  readonly status: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly pins: readonly HomePin[];
}

type PrimaryActionKind = "primary" | "neutral" | "link";

export type PlanOrigin = "home" | "plans" | "rooms";

export interface PrimaryAction {
  readonly id: string;
  readonly label: string;
  readonly kind: PrimaryActionKind;
  /** Kind `link` only: the page the action opens; the view renders an anchor and never dispatches it. */
  readonly href?: string;
  readonly enabled: boolean;
  readonly reason?: string;
  /** Translation key for `label`; the view resolves `t(labelKey, label)`. */
  readonly labelKey?: string;
  /** Values for the `{name}` placeholders in `label`; passed to `t(labelKey, label, labelPlaceholders)`. */
  readonly labelPlaceholders?: Readonly<Record<string, string | number>>;
  /** Translation key for `reason`; the view resolves `t(reasonKey, reason)`. */
  readonly reasonKey?: string;
  /** Values for `{name}` placeholders in `reason`. */
  readonly reasonPlaceholders?: Readonly<Record<string, string | number>>;
  /** Does the action itself, for one no other page can ask for. */
  readonly run?: (host: { readonly state: WorkspaceState; readonly backend: MaticBackend | null; readonly localize?: Localize }, intent: (intent: WorkspaceIntent) => void) => void;
  /** A link under the reason that opens the room the reason names. */
  readonly jump?: {
    readonly label: string;
    readonly labelKey: string;
    readonly labelPlaceholders: Readonly<Record<string, string>>;
    readonly roomId: string;
  };
}

/**
 * A branch with no button: the policy holds, the view renders
 * nothing (the strip, canvas and sheet say the state), so it carries no copy.
 */
export interface NoButtonAction {
  readonly id: string;
  readonly enabled: false;
}

export interface HassEntityLike {
  readonly last_updated?: string;
  readonly last_reported?: string;
  readonly state: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface HassLike {
  readonly connection?: import("./workspace-transport").WorkspaceConnection;
  readonly connected?: boolean;
  readonly language?: string;
  readonly selectedLanguage?: string;
  readonly dockedSidebar?: string;
  readonly kioskMode?: boolean;
  /** The user's number and date formatting; `time_zone: "server"` means config.time_zone. */
  readonly locale?: { readonly language?: string; readonly time_zone?: string };
  readonly config?: { readonly time_zone?: string; readonly unit_system?: { readonly length?: string } };
  /** Home Assistant's theme state; `darkMode` is the mode its frontend shows. */
  readonly themes?: { readonly darkMode?: boolean };
  readonly states?: Readonly<Record<string, HassEntityLike>>;
  /** Home Assistant's entity, device and area registries, as its frontend holds them. */
  readonly entities?: Readonly<Record<string, {
    readonly device_id?: string | null; readonly area_id?: string | null;
    readonly platform?: string; readonly translation_key?: string | null;
  }>>;
  readonly devices?: Readonly<Record<string,
    Partial<Readonly<Record<"name" | "name_by_user" | "area_id", string | null>>>>>;
  readonly areas?: Readonly<Record<string, { readonly name?: string }>>;
  readonly user?: {
    readonly id?: string;
    readonly is_admin?: boolean;
  };
  readonly auth?: {
    readonly external?: { readonly config?: { readonly hasSidebar?: boolean } };
    readonly accessToken?: string;
    readonly data?: { readonly access_token?: string };
  };
  readonly fetchWithAuth?: (path: string, init?: RequestInit) => Promise<Response>;
  readonly hassUrl?: (path: string) => string;
  readonly callService?: (
    domain: string,
    service: string,
    data?: Readonly<Record<string, unknown>>,
    target?: Readonly<Record<string, unknown>>,
    notifyOnError?: boolean,
    returnResponse?: boolean,
  ) => Promise<unknown>;
  readonly localize?: (key: string, placeholders?: Record<string, unknown>) => string;
  readonly loadBackendTranslation?: (
    category: string,
    integration?: string | readonly string[],
    configFlow?: boolean,
  ) => Promise<unknown>;
}

/**
 * Home Assistant's date language, and its time zone when the user picked the
 * server's (undefined is the browser's). Every timestamp the panel shows uses it.
 */
export interface DateFormat {
  readonly language: string;
  readonly timeZone: string | undefined;
}

export type CleaningPhase = "interior" | "edges" | "toekicks";

/** The robot's own report on the clean under way, from the vacuum's attributes. */
export interface RobotRunStatus {
  readonly phase: CleaningPhase | null;
  readonly percent: number | null;
  readonly remainingSeconds: number | null;
}

export interface HassProjection extends RobotAlerts {
  readonly robotSettings: RobotSettings;
  readonly robotDetails: RobotDetails;
  readonly host: HostState;
  readonly activity: RobotActivity;
  readonly batteryPercent: number | null;
  /** The Current room sensor: the room phrase the robot reports, if any. */
  readonly currentArea: string | null;
  readonly goingTo: Destination | null;
  readonly robotRun: RobotRunStatus | null;
  readonly language: string;
  readonly imperial: boolean;
  readonly dates: DateFormat;
  readonly userKey: string;
  readonly vacuumReportedAt?: number;
  readonly areaReportedAt?: number;
  readonly vacuumEntityId: string | null;
  readonly entryKey: string | null;
  readonly robotLabel: string;
  readonly robots: readonly RobotChoice[];
  readonly roomsLastCleaned: Readonly<Record<string, string>>;
  readonly lastRun: ManagedRunSummary | null;
  readonly smartStop?: SmartStopStatus | null;
  readonly nextSchedule?: ScheduledRun | null;
}

/** The next run of a schedule set in the Matic app, from the robot schedules calendar. */
export interface ScheduledRun {
  readonly name: string;
  /** ISO 8601 with an offset, so the browser's own time zone cannot shift it. */
  readonly startsAt: string;
  /** The calendar's description: cleaning mode and rooms, one per line. */
  readonly detail: string | null;
}

/** An accepted finish-current-entry request, bound to the active managed run. */
interface SmartStopStatus {
  readonly runId: string;
  readonly target: string | null;
  readonly kind: "room" | "area";
  readonly phase: "finishing_room" | "finishing_area" | "verifying_completion" | "returning_to_dock";
}

interface ManagedRunSummary {
  readonly runId: string;
  readonly outcome: "running" | "partial" | "unverified";
  readonly completedRoomCount: number;
  readonly roomCount: number;
  readonly target?: { readonly kind: "room" | "area"; readonly id: string; readonly name: string | null };
  readonly smartStopEnabled?: boolean;
  readonly estimate?: { readonly roomId: string; readonly room: string; readonly percent: number };
}


/**
 * The selected robot's setting entities by their `matic_setting` attribute,
 * as Home Assistant reports them; a value two entities share is left out.
 * The views that show or change them read their values (robot-setting-values.ts).
 */
/**
 * What Robot settings shows about the robot, from entities Home Assistant
 * already has, by their `matic_detail` attribute: the Firmware update entity,
 * the Firmware check status sensor while it is turned on, and the Matic app
 * schedules calendar.
 */
export type RobotDetails = Readonly<Partial<Record<"firmware" | "firmware_check" | "schedules", readonly [entityId: string, entity: HassEntityLike]>>>;

export type RobotSettings = Readonly<Partial<Record<RobotSettingKey, readonly [entityId: string, entity: HassEntityLike]>>>;

export interface PanelLike {
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface RouteLike {
  readonly path?: string;
  readonly prefix?: string;
}

const workspaceIntentTypes: Readonly<Record<WorkspaceIntent["type"], true>> = {
  "clean-inspected-room": true,
  "send-to-inspected-room": true,
  "set-host": true,
  "set-operational-state": true,
  "set-narrow-hint": true,
  "set-view": true,
  "set-appearance": true,
  "set-quality": true,
  "set-camera": true,
  "toggle-labels": true,
  "toggle-zones": true,
  "toggle-wifi-signal": true,
  "toggle-coverage": true,
  "toggle-floor-types": true,
  "set-follow-mode": true,
  "show-room-candidates": true,
  "set-room-daily-limit": true,
  "open-workflow": true,
  "open-space": true,
  "open-robot-settings": true,
  "open-run": true,
  "enter-full-map": true,
  "exit-full-map": true,
  "set-precision-open": true,
  "set-zoom": true,
  "step-zoom": true,
  "fit-map": true,
  "set-brush": true,
  "set-draw-tool": true,
  "mark-draft": true,
  "undo-draft": true,
  "clear-draft": true,
  "discard-draft": true,
  "set-draft-circles": true,
  "redo-draft": true,
  "toggle-room": true,
  "relink-room": true,
  "select-all-rooms": true,
  "clear-selection": true,
  "patch-room-settings": true,
  "set-use-room-schedule": true,
  "set-clean-settings": true,
  "retry-room-preview": true,
  "request-room-cadence-reset": true,
  "request-schedule-delete": true,
  "set-floor": true,
  "select-entry": true,
  "set-history": true,
  "refresh-history": true,
  "invalidate-history": true,
  "archive-access-denied": true,
  "set-comparison-active": true,
  "select-plan": true,
  "select-area": true,
  "focus-area": true,
  "set-plan-view": true,
  "open-room": true,
  "set-plan-enabled": true,
  "patch-plan-draft": true,
  "patch-area-draft": true,
  "set-notice": true,
  "open-dialog": true,
  "dismiss-top-layer": true,
  "set-home-pin": true,
  "move-home-pin": true,
  "reload-plans": true,
  "reload-home-pins": true,
  "show-trail": true,
  "inspect-trail-point": true,
  "show-photo-marks": true,
  "edit-viewpoint": true,
  "place-viewpoint": true,
  "load-run-thumbnail": true,
};

export const isWorkspaceIntent = (value: unknown): value is WorkspaceIntent => {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && Object.hasOwn(workspaceIntentTypes, type);
};
import type {
  AreaCircle,
  AreasCatalog,
  CleaningMode,
  CoverageSetting,
  HistoryCatalog,
  LoadStatus,
  MapEntry,
  PlansCatalog,
  PoseModel,
  SceneModel,
} from "./backend-contracts";
