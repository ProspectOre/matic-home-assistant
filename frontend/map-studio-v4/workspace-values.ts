import { clamp } from "./shared-primitives";
import { isMapTask } from "./task-presentation";
import { SPACE_ROOT } from "./spaces";
import { PLAN_SETTING_DEFAULTS as planDefaults } from "./backend-schema";
import {
  DRAW_BRUSH_MAX_METERS, DRAW_BRUSH_MIN_METERS, MAP_ZOOM_MAX, MAP_ZOOM_MIN, MAX_ROOM_SEQUENCE_SIZE,
  type AdmittedManualRoomPreview, type MapView, type WorkspaceState,
} from "./contracts";
import { entryFloorKey, entryMissionKey } from "./backend-contracts";

/** Task geometry stays top-down; the live overview keeps its own presentation. */
export const forcesTop = (state: WorkspaceState | null): boolean =>
  !!state && isMapTask(state.workflow);
export const topView = (state: WorkspaceState): MapView => forcesTop(state) ? "top" : state.view;

export const emptyResource = <T>(): { status: "idle"; value: T | null; problem: null } => ({
  status: "idle",
  value: null,
  problem: null,
});

/** Discard the temporary picker entries and their preview, keeping the whole-clean settings. */
export const clearManualRoomSelection = (state: WorkspaceState): WorkspaceState => {
  if (!state.selection.roomIds.length && !state.selection.roomSettings.length
    && state.manualRoomPreview.status === "idle") return state;
  return {
    ...state,
    selection: { ...state.selection, roomIds: [], roomSettings: [] },
    manualRoomPreview: emptyResource<AdmittedManualRoomPreview>(),
  };
};

export const isReadOnlyWorkspace = (state: WorkspaceState): boolean =>
  state.dataMode === "history" || state.floor.readOnly;

export const normalizeZoom = (value: number): number =>
  Math.round(clamp(Number.isFinite(value) ? value : MAP_ZOOM_MIN, MAP_ZOOM_MIN, MAP_ZOOM_MAX));

export const normalizeBrush = (value: number): number =>
  Math.round(
    clamp(
      Number.isFinite(value) ? value : DRAW_BRUSH_MIN_METERS,
      DRAW_BRUSH_MIN_METERS,
      DRAW_BRUSH_MAX_METERS,
    ) * 100,
  ) / 100;

export const initialWorkspaceState = (): WorkspaceState => ({
  roomsLastCleaned: {},
  lastRun: null,
  heldRunId: null,
  nextSchedule: null,
  smartStop: null,
  trail: null,
  photoMarks: null,
  runThumbnails: {},
  pageActive: true,
  optionalUiReady: false,
  queueControllerStatus: "idle",
  queueScopeRevision: 0,
  owner: null,
  draftFloorOrdinal: null,
  draftMapSessionKey: null,
  generation: 0,
  coherence: "verifying",
  dataMode: "live",
  activity: "unknown",
  workflow: "none",
  places: SPACE_ROOT,
  robotReturn: "home",
  command: "idle",
  planWriteBlock: null,
  rechecking: false,
  queuePending: false,
  queueUncertainToken: null,
  fullMap: false,
  precisionOpen: false,
  dialog: null,
  cadenceResetRequest: null,
  scheduleDeleteRequest: null,
  narrowHint: false,
  view: "three",
  appearance: "photo",
  labelsVisible: true,
  zonesVisible: true,
  wifiSignal: null,
  floorTypes: null,
  followMode: "off",
  comparisonActive: false,
  homePresentation: null,
  roomCandidates: [],
  quality: "auto",
  cameras: {},
  cameraKey: null,
  layerChoices: {},
  taskCameras: {},
  taskCameraKey: null,
  historyCameras: {},
  managedLock: false,
  batteryPercent: null,
  deepMop: null,
  currentArea: null,
  robotRun: null,
  floor: {
    classifiedCount: 1,
    displayName: "Current floor",
    readOnly: false,
  },
  map: {
    available: false,
    complete: false,
    floorCoherent: false,
    sessionVerified: false,
    exactPose: false,
  },
  host: {
    connected: true,
    administrator: true,
    robotConnected: false,
    robotCount: 0,
  },
  draw: {
    zoomPercent: MAP_ZOOM_MIN,
    zoomOriginX: 50,
    zoomOriginY: 50,
    brushMeters: 0.6,
    tool: "paint",
    dirty: false,
    strokeCount: 0,
    circles: [],
    undo: [],
    redo: [],
  },
  resources: {
    catalog: emptyResource(),
    entry: null,
    scene: emptyResource(),
    pose: emptyResource(),
    history: emptyResource(),
    plans: emptyResource(),
    queue: emptyResource(),
    areas: emptyResource(),
    runs: emptyResource(),
  },
  manualRoomPreview: emptyResource(),
  manualRoomPreviewRetry: 0,
  selection: {
    entryId: null,
    entrySource: "host",
    floorId: "current",
    historyId: null,
    roomIds: [],
    roomSettings: [],
    useRoomSchedule: true,
    cleaningMode: "vacuum",
    coverageSetting: "standard",
    planId: null,
    areaId: null,
    runId: null,
  },
  planDraft: {
    id: null,
    name: "",
    enabled: planDefaults.enabled,
    runBehavior: planDefaults.run_behavior,
    rooms: [],
    returnToBase: planDefaults.return_to_base,
    occupancyAware: planDefaults.occupancy_aware,
    occupancySensors: {},
    dirty: false,
    parkedRooms: [],
    areas: [],
  },
  planView: "run",
  planOrigin: "plans",
  pendingAction: null,
  expandedRoom: null,
  areaDraft: {
    id: null,
    name: "",
    cleaningMode: "vacuum",
    coverageSetting: "standard",
    smartStop: false,
    status: "new",
    canRebind: false,
    dirty: false,
  },
  homePins: { status: "idle", pins: [] },
  notice: null,
  robotLabel: "Robot",
  robots: [],
  locale: "en",
  imperial: false,
});

/** Stable input identity; map pixel revisions do not invalidate a room preview. */
export const manualRoomPreviewKey = (state: WorkspaceState): string | null => {
  const entry = state.resources.entry;
  const entryId = state.selection.entryId;
  if (!entry || !entryId || entry.entryId !== entryId || state.selection.roomIds.length === 0
    || state.selection.roomIds.length > MAX_ROOM_SEQUENCE_SIZE) return null;
  const rooms = state.selection.roomIds.map((roomId) => {
    const settings = state.selection.roomSettings.find((room) => room.roomId === roomId);
    if (!settings) return null;
    return [roomId, settings.cleaningMode, settings.coverageSetting, settings.smartStop === true, settings.smartStopThreshold ?? 50];
  });
  if (rooms.some((room) => room === null)) return null;
  return JSON.stringify([
    entryId,
    state.dataMode,
    state.selection.floorId,
    state.selection.historyId,
    state.draftFloorOrdinal,
    state.draftMapSessionKey,
    entry.selectedFloorOrdinal,
    entry.mapFloorOrdinal,
    entry.mapFloorCoherent,
    entry.mapSessionVerified,
    entry.mapSessionKey,
    state.selection.useRoomSchedule,
    rooms,
  ]);
};

/** The single admission check shared by motion, primary-action, and UI paths. */
export const admittedManualRoomPreview = (state: WorkspaceState): AdmittedManualRoomPreview | null => {
  const admitted = state.manualRoomPreview.status === "ready" ? state.manualRoomPreview.value : null;
  const entry = state.resources.entry;
  if (!admitted || !entry || admitted.key !== manualRoomPreviewKey(state)
    || admitted.generation !== state.generation
    || admitted.preview.entryId !== state.selection.entryId
    || admitted.floorKey !== entryFloorKey(entry)
    || admitted.missionKey !== entryMissionKey(entry)) return null;
  return admitted;
};

/**
 * What a delete dialog names and changes: the saved item, and,
 * when it is the default plan or the selected custom area, the one the backend
 * promotes in its place: the first remaining in saved order, or null for none
 * (plans.py:2623-2624, 2159-2160). Undefined while the catalog does not hold it.
 */
export interface DeleteSubject {
  readonly name: string;
  readonly successor?: string | null;
}

export const deleteSubject = (
  state: WorkspaceState,
  dialog: WorkspaceState["dialog"] = state.dialog,
): DeleteSubject | undefined => {
  const plans = state.resources.plans.value;
  const areas = state.resources.areas.value;
  const catalog = dialog === "confirmDeletePlan"
    ? { items: plans?.plans, id: state.planDraft.id, selected: plans?.selectedPlan }
    : dialog === "confirmDeleteArea"
      ? { items: areas?.areas, id: state.areaDraft.id, selected: areas?.selectedArea }
      : null;
  const items: readonly { readonly id: string; readonly name: string }[] = catalog?.items ?? [];
  const item = items.find((candidate) => candidate.id === catalog?.id);
  return item && (item.id === catalog?.selected
    ? { name: item.name, successor: items.find((candidate) => candidate !== item)?.name ?? null }
    : { name: item.name });
};

/** The server token binds the policy and complete consumer plans, including names. */
export const sharedCadenceDeleteRequestIsCurrent = (
  state: WorkspaceState,
  request: NonNullable<WorkspaceState["scheduleDeleteRequest"]>,
): boolean => {
  const catalog = state.resources.plans.value;
  const catalogRoom = catalog?.rooms.find((room) => room.roomId === request.roomId);
  const savedRoom = catalog?.plans.find((plan) => plan.id === request.planId)?.rooms.some((room) => room.roomId === request.roomId);
  return Boolean(
    state.workflow === "plan" && state.planView === "edit"
    && state.selection.planId === request.planId && state.planDraft.id === request.planId
    && !state.planDraft.dirty && state.dataMode === "live" && state.command === "idle"
    && !state.managedLock && (state.activity === "idle" || state.activity === "docked")
    && catalogRoom?.sharedDeleteToken === request.expectedToken && /^[0-9a-f]{64}$/u.test(request.expectedToken)
    && savedRoom && state.planDraft.rooms.some((room) => room.roomId === request.roomId)
    && request.roomName === catalogRoom.name
    && request.roomName.trim().length
  );
};

// Selecting a saved area loads its draft and saved geometry; null starts a
// fresh one. Pure, so the review gallery can play it without the effects.
export const areaSelection = (state: WorkspaceState, areaId: string | null): Pick<WorkspaceState, "selection" | "areaDraft" | "draw"> => {
  const area = state.resources.areas.value?.areas.find((candidate) => candidate.id === areaId);
  return {
    selection: { ...state.selection, areaId },
    areaDraft: area
      ? { id: area.id, name: area.name, cleaningMode: area.cleaningMode, coverageSetting: area.coverageSetting, smartStop: false, status: area.status, canRebind: area.canRebind, dirty: false }
      : initialWorkspaceState().areaDraft,
    draw: {
      ...state.draw,
      circles: area?.circles || [],
      outline: area?.outline ?? null,
      outlineUndo: [], outlineRedo: [],
      tool: !area || area.outline ? "outline" : "paint",
      undo: [],
      redo: [],
      dirty: false,
      strokeCount: 0,
    },
  };
};
