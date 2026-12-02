import type { AreaOutline } from "./area-outline";
import type * as wire from "./backend-schema";
import type { AreaCircle, CleaningMode, CoverageSetting } from "./backend-schema";

export type { AreaCircle, CleaningMode, CoverageSetting };
export const CATALOG_URL = "/api/matic_robot/slam_entries";
export const SCENE_HEADER_BYTES = 24;
export const SCENE_POINT_STRIDE = 8;
export const SCENE_MAX_POINTS = 1_500_000;
export const SCENE_MAX_BYTES = 16 * 1024 * 1024;
export const SCENE_DIRTY_BLOCK_BYTES = 65_536 as const;
/** The live scene is a manifest of pages (slam_scene.py, client/slam_scene.py). */
export const MANIFEST_HEADER_BYTES = 20;
export const MANIFEST_PAGE_BYTES = 28;
export const SCENE_MAX_PAGES = 4096;
export const MANIFEST_MAX_BYTES = MANIFEST_HEADER_BYTES + 1024 * 1024 + SCENE_MAX_PAGES * MANIFEST_PAGE_BYTES;
export const PAGE_POINT_BYTES = 6;
export const PAGES_PER_REQUEST = 256;

export type LoadStatus = "idle" | "loading" | "ready" | "empty" | "error";
type MapHealth = "ready" | "building" | "limited" | "problem" | "unknown";
type MapBlockReason = wire.MapBlockReason | null;
type MapBootstrapState = wire.MapBootstrapState;
/** The browser's reading of the binding status the areas view sends. */
export type AreaBindingStatus = "current" | "review" | "stale" | "unknown";

/**
 * A decoded JSON object read against a generated wire type: only the keys
 * the backend sends can be read, and every value still has to be validated.
 */
export type Unchecked<T> = { readonly [K in keyof T]?: unknown };

export interface MapEntry {
  readonly entryId: string;
  readonly sceneUrl: string;
  readonly historyUrl: string;
  readonly areasUrl: string;
  readonly plansUrl: string;
  readonly queueUrl: string | null;
  /** Absent on integrations without the Wi-Fi survey. */
  readonly wifiHeatmapUrl: string | null;
  /** Absent on integrations without the carpet and vent layer. */
  readonly floorTypesUrl: string | null;
  readonly mapRevision: number;
  /** The newest scene revision, ahead of `mapRevision` while it builds; absent before 0.6. */
  readonly sceneRevision: number | null;
  readonly mapSceneEpoch: string | null;
  readonly mapFloorCoherent: boolean;
  readonly mapSessionVerified: boolean;
  readonly mapSessionKey: string | null;
  readonly mapBlockReason: MapBlockReason;
  readonly runnerLocked: boolean;
  readonly stopSettlePending: boolean;
  readonly planRunning: boolean;
  readonly nativeReconciliationPending: boolean;
  readonly nativeSessionActive: boolean | null;
  readonly mapComplete: boolean;
  readonly mapTruncated: boolean;
  readonly selectedFloorOrdinal: number | null;
  readonly mapFloorOrdinal: number | null;
  readonly historyCount: number;
  readonly historyFloorCount: number;
  readonly health: MapHealth;
  readonly streamFailures: number;
  readonly bootstrapState: MapBootstrapState;
  readonly bootstrapPhotoSeen: boolean;
  readonly bootstrapStructureSeen: boolean;
  readonly bootstrapFailures: number;
}

export interface QueueSnapshot {
  readonly entryId: string;
  readonly runId: string | null;
  readonly source: "robot" | "executor" | "current_room" | "unavailable";
  readonly observedAt: number | null;
  readonly currentRoomId: string | null;
  readonly rooms: readonly {
    readonly roomId: string;
    readonly name: string;
    readonly position: "current" | "waiting";
    readonly cleaningMode: "vacuum" | "mop" | "vacuum_and_mop" | null;
    readonly coverageSetting: "quick" | "standard" | "heavy_duty" | null;
  }[];
}

// These private keys are shared by preview production and admission. Floor
// ordinals are positive, so zero represents an absent floor without collision.
export const entryFloorKey = (entry: MapEntry): string => [
  entry.selectedFloorOrdinal ?? 0,
  entry.mapFloorOrdinal ?? 0,
  entry.mapFloorCoherent,
].join(":");

export const entryMissionKey = (entry: MapEntry): string => [
  entry.mapFloorOrdinal ?? 0,
  entry.mapSessionVerified,
  entry.mapSessionKey ?? "",
].join(":");

export const entryCoherenceIdentity = (entry: MapEntry): string => [
  entry.entryId,
  entryFloorKey(entry),
  entryMissionKey(entry),
  entry.mapSceneEpoch ?? "",
].join("|");

export const entryManagedLock = (entry: MapEntry): boolean =>
  entry.runnerLocked
  || entry.stopSettlePending
  || entry.planRunning
  || entry.nativeReconciliationPending
  || entry.nativeSessionActive === true;

export const entryBoundaryKey = (entry: MapEntry): string => [
  entry.entryId,
  entry.selectedFloorOrdinal ?? 0,
  entry.mapFloorOrdinal ?? 0,
].join("|");

export const entryIdentity = (entry: MapEntry): string => [
  entryCoherenceIdentity(entry),
  entry.mapRevision,
].join("|");

export interface SceneRoom {
  readonly id: string;
  /** False when the wire scene did not carry a unique stable room ID. */
  readonly identityVerified: boolean;
  readonly name: string;
  readonly boundary: readonly (readonly [number, number])[];
  readonly center: readonly [number, number];
}

export interface SceneComparisonCoverage {
  readonly version: 1;
  readonly status: string;
  readonly encoding: string;
  readonly originCells: readonly [number, number];
  readonly metersPerCell: number;
  readonly spanCells: readonly [number, number];
  readonly observedCells: number;
  readonly maskSha256: string;
  readonly maskZlibBase64: string;
  readonly diffEligible: boolean;
}

export interface SceneMetadata {
  readonly metersPerCell: number;
  readonly origin: readonly [number, number];
  readonly span: readonly [number, number];
  readonly sampleStep: number;
  readonly rooms: readonly SceneRoom[];
  /** True when the scene declares every room and supplies complete closed boundaries. */
  readonly roomIdentityAvailable: boolean;
  readonly coverage?: SceneComparisonCoverage;
}

/** Bounded contiguous point ranges grouped by their 32-cell source tile. */
export interface SceneTileIndex {
  /** Five uint32 values per run: [first, end, tileX, tileY, maximumHeight]. */
  readonly runs: Uint32Array;
  /** Number of leading runs belonging to the floor point range. */
  readonly floorRuns: number;
}

export interface SceneModel {
  /** Exact retained source when a saved map is displayed, including Live fallback. */
  readonly historyRecordId?: string;
  readonly buffer: ArrayBuffer;
  readonly pointOffset: number;
  readonly floorCount: number;
  readonly surfaceCount: number;
  readonly total: number;
  readonly revision: number;
  readonly etag: string | null;
  readonly metadata: SceneMetadata;
  /** Optional spatial acceleration; absence never removes scene geometry. */
  readonly tileIndex?: SceneTileIndex;
  readonly source: "live" | "history";
  /** The manifest a live scene was assembled from; its pages seed the next one. */
  readonly manifest?: ArrayBuffer;
  readonly deltaHint?: SceneDeltaHint;
}

export interface SceneDeltaHint {
  readonly baseRevision: number;
  readonly blockBytes: 65_536;
  /** Point-data blocks relative to `pointOffset`, changed by this revision. */
  readonly dirtyBlocks: readonly number[];
}

/** The robot's position as the workspace subscription pushes it. */
export interface PoseModel {
  /** Null unless the robot reported a pose on this map in the last 5 s. */
  readonly position: readonly [number, number] | null;
  readonly source: string;
  readonly sceneRevision: number | null;
  readonly sceneEpoch: string | null;
  readonly floorCoherent: boolean;
  readonly mapSessionKey: string | null;
  /** How old the robot's observation was when Home Assistant sent it. */
  readonly ageSeconds: number | null;
  /** Map-frame yaw in radians when the pose carried a rotation. */
  readonly heading: number | null;
  /** The robot's own time of a placed pose, in epoch seconds. */
  readonly observedAt: number | null;
}

export interface HistorySnapshot {
  readonly id: string;
  readonly contentId?: string | null;
  readonly createdAt: string;
  readonly revision: number;
  readonly pointCount: number;
  readonly sceneUrl: string;
  readonly name?: string | null;
  readonly imported?: boolean;
  readonly comparisonGroup?: string | null;
  readonly frame?: HistoryComparisonFrame | null;
}

export interface HistoryComparisonFrame {
  readonly formatVersion: 1;
  readonly coordinateVersion: 1;
  readonly originCells: readonly [number, number];
  readonly metersPerCell: number;
  readonly spanCells: readonly [number, number];
  readonly coverage: {
    readonly status: string;
    readonly observedCells: number;
    readonly maskSha256: string | null;
    readonly diffEligible: boolean;
  };
  readonly diffEligible: boolean;
}

export interface HistoryFloor {
  readonly id: string;
  readonly active: boolean;
  readonly readOnly: boolean;
  readonly liveAvailable: boolean;
  readonly label: string | null;
  readonly ordinal: number | null;
  readonly snapshots: readonly HistorySnapshot[];
}

export interface HistoryCatalog {
  readonly entryId: string;
  readonly liveAvailable: boolean;
  readonly floors: readonly HistoryFloor[];
}

export interface MapRoom {
  readonly roomId: string;
  readonly name: string;
  readonly boundary: readonly (readonly [number, number])[];
}

export interface SavedArea {
  readonly outline?: AreaOutline | null;
  readonly id: string;
  readonly name: string;
  readonly circles: readonly AreaCircle[];
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly status: AreaBindingStatus;
  readonly canRebind: boolean;
}

/** A zone the robot keeps, in map metres, and what it overlaps. */
export interface MapZoneOverlay {
  readonly kind: "no_go" | "unknown";
  readonly outline: readonly (readonly [number, number])[];
  readonly holes: readonly (readonly (readonly [number, number])[])[];
  readonly roomIds: readonly string[];
  readonly areaIds: readonly string[];
}

export interface AreasCatalog {
  readonly sceneUrl: string;
  readonly rooms: readonly MapRoom[];
  readonly areas: readonly SavedArea[];
  /** Robot zones on this map; empty when the catalog omits them. */
  readonly zones: readonly MapZoneOverlay[];
  /**
   * The area the "Custom cleaning area" select and Clean custom area button
   * use (`selected_area`); null when none is selected or the catalog omits it.
   */
  readonly selectedArea: string | null;
}

export interface PlanRoom {
  readonly roomId: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly smartStop?: boolean;
  readonly smartStopThreshold?: number;
  readonly cadence?: RoomCadencePolicy;
  readonly cadenceProgress?: RoomCadenceProgress;
  readonly cadenceReasons?: readonly CadenceReason[];
  readonly dailyLimit?: DailyRoomLimit;
}

export interface PlanRoomEntry {
  readonly kind: "room";
  readonly roomId: string;
}

export interface PlanAreaEntry {
  readonly kind: "area";
  readonly areaId: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly smartStop: boolean;
}

export type SavedPlanEntry = PlanRoomEntry | PlanAreaEntry;

export interface DailyRoomLimit {
  readonly limit: number | null;
  readonly completedToday: number;
  readonly reached: boolean;
  readonly reason?: string;
}

export interface DailyLimitHeldRoom extends DailyRoomLimit {
  readonly roomId: string;
  readonly name: string;
}

export type CadenceReason = wire.CadenceReason;

export interface NextRunPreviewRoom {
  readonly roomId: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly cadenceReasons: readonly CadenceReason[];
  readonly dailyLimit?: DailyRoomLimit;
}

export type NextRunPreviewBlocker = wire.PlanBlocker;

/** A saved custom area in a preview; areas run every time, so it has no cadence reasons. */
interface NextRunPreviewArea extends Omit<NextRunPreviewRoom, "roomId"> {
  readonly areaId: string;
}

export type NextRunPreviewStep = NextRunPreviewRoom | NextRunPreviewArea;

/** A room an occupancy-aware plan leaves out of this run, and the sensor holding it. */
export interface NextRunHeldRoom {
  readonly roomId: string;
  readonly name: string;
  readonly sensor: string;
}

/**
 * A plan room a map edit removed; the run cleans the rest without it.
 * `name` is its last known name; `matchRoomId` is the one room now on the map with that name.
 */
export interface NextRunMissingRoom {
  readonly roomId: string;
  readonly name: string | null;
  readonly matchRoomId: string | null;
}

export interface NextRunPreview {
  readonly dailyLimitHeldRooms?: readonly DailyLimitHeldRoom[];
  readonly heldRooms?: readonly NextRunHeldRoom[];
  readonly missingRooms?: readonly NextRunMissingRoom[];
  /** Every step in run order, rooms and custom areas. */
  readonly steps: readonly NextRunPreviewStep[];
  /** Offsets into `steps`; only a custom area starts or ends a part. */
  readonly missionBoundaries: readonly number[];
  readonly blocker: NextRunPreviewBlocker | null;
  readonly previewToken?: string;
}

export interface ManualRoomSequencePreviewRoom extends NextRunPreviewRoom {
  readonly cadenceProgress?: RoomCadenceProgress;
}

export interface ManualRoomSequencePreview {
  readonly dailyLimitHeldRooms?: readonly DailyLimitHeldRoom[];
  readonly entryId: string;
  readonly floorToken: string;
  readonly previewToken: string;
  readonly rooms: readonly ManualRoomSequencePreviewRoom[];
  readonly entries: readonly NextRunPreviewStep[];
  readonly blocker: NextRunPreviewBlocker | null;
}

export type OneTimeSequenceEntry =
  | {
      readonly room: string;
      readonly cleaning_mode?: CleaningMode;
      readonly coverage_setting?: CoverageSetting;
      readonly smart_stop?: boolean;
      readonly smart_stop_threshold?: number;
    }
  | {
      readonly area: string;
      readonly cleaning_mode?: CleaningMode;
      readonly coverage_setting?: CoverageSetting;
      readonly smart_stop?: boolean;
    }
  | {
      readonly area_ref: string;
      readonly name: string;
      readonly cleaning_mode?: CleaningMode;
      readonly coverage_setting?: CoverageSetting;
      readonly smart_stop?: boolean;
    };

export interface RoomCadencePolicy {
  readonly scope: "plan" | "shared";
  readonly mopEveryN: number | null;
  readonly coverageEveryN: number | null;
  readonly periodicCoverageSetting: CoverageSetting | null;
  readonly doMopNext: boolean;
  readonly doCoverageNext: boolean;
}

export interface RoomCadenceProgress {
  readonly mopProgress: number;
  readonly coverageProgress: number;
  readonly mopDue: boolean;
  readonly coverageDue: boolean;
  readonly nextMopIn: number | null;
  readonly nextCoverageIn: number | null;
  readonly reasons: readonly CadenceReason[];
  readonly effectiveCleaningMode?: CleaningMode;
  readonly effectiveCoverageSetting?: CoverageSetting;
}

export interface SavedPlan {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly runBehavior: "intelligent" | "ordered";
  readonly rooms: readonly PlanRoom[];
  readonly roomOrder: readonly string[];
  readonly returnToBase: boolean;
  readonly finishCurrentRoom: boolean | undefined;
  readonly finishCurrentRoomThreshold: number;
  /** Hold occupied rooms: a run leaves out rooms whose occupancy sensor is on. */
  readonly occupancyAware: boolean;
  /** Room ID to the binary sensor that replaces its area's sensors; kept on save. */
  readonly occupancySensors: Readonly<Record<string, string>>;
  readonly nextRunPreview?: NextRunPreview;
  readonly nextRunEstimateSeconds: number | null;
  /**
   * The backend's ordered entries exactly as sent. The editor shows rooms
   * only, so a full-plan save reads its custom areas from here to keep them.
   */
  readonly entries?: readonly SavedPlanEntry[];
}

export interface PlansCatalog {
  readonly entryId?: string;
  readonly floorToken?: string;
  readonly cleaningDefaults: {
    readonly cleaningMode: CleaningMode;
    readonly coverageSetting: CoverageSetting;
  };
  readonly rooms: readonly (Pick<MapRoom, "roomId" | "name"> & {
    readonly sharedCadence?: RoomCadencePolicy;
    readonly sharedCadenceProgress?: RoomCadenceProgress;
    readonly sharedCadenceReasons?: readonly CadenceReason[];
    readonly sharedDeleteToken?: string;
    readonly dailyLimit?: DailyRoomLimit;
  })[];
  readonly plans: readonly SavedPlan[];
  readonly selectedPlan: string | null;
}

export class ContractError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ContractError";
    this.code = code;
  }
}

export const objectValue = (value: unknown, code: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ContractError(code);
  return value as Record<string, unknown>;
};

export const boundedString = (value: unknown, maximum: number, code: string, utf8Bytes = false): string => {
  if (typeof value !== "string") throw new ContractError(code);
  const text = value.trim();
  const length = utf8Bytes ? new TextEncoder().encode(text).length : Array.from(text).length;
  if (!text || length > maximum || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new ContractError(code);
  }
  return text;
};

// Nullable opaque identities; absent or null means none.
export const selectedId = (value: unknown, code: string): string | null =>
  value === null || value === undefined ? null : boundedString(value, 128, code);

export const optionalLabel = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  try {
    return boundedString(value, 128, "invalid-floor-label");
  } catch {
    return null;
  }
};

export const boundedNumber = (
  value: unknown,
  minimum: number,
  maximum: number,
  code: string,
): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new ContractError(code);
  }
  return value;
};

export const boundedInteger = (
  value: unknown,
  minimum: number,
  maximum: number,
  code: string,
): number => {
  const number = boundedNumber(value, minimum, maximum, code);
  if (!Number.isInteger(number)) throw new ContractError(code);
  return number;
};

export const nullableInteger = (value: unknown, maximum: number): number | null => {
  if (value === null || value === undefined) return null;
  return boundedInteger(value, 1, maximum, "invalid-floor-ordinal");
};

export const booleanValue = (value: unknown, code: string): boolean => {
  if (typeof value !== "boolean") throw new ContractError(code);
  return value;
};

const nullableBoolean = (value: unknown, code: string): boolean | null => {
  if (value === null) return null;
  return booleanValue(value, code);
};

const mapSessionKey = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const key = boundedString(value, 64, "invalid-map-session-key");
  if (!/^[0-9a-f]{64}$/u.test(key)) throw new ContractError("invalid-map-session-key");
  return key;
};

const blockReason = (value: unknown): MapBlockReason => {
  if (value === null || value === undefined) return null;
  if (
    value === "bootstrap_empty"
    || value === "map_session_unverified"
    || value === "floor_plan_unavailable"
    || value === "floor_plan_mismatch"
  ) return value;
  throw new ContractError("invalid-map-block-reason");
};

const bootstrapState = (value: unknown): MapBootstrapState => {
  if (value === undefined) return "not_started";
  if (
    value === "not_started"
    || value === "running"
    || value === "complete"
    || value === "partial"
    || value === "failed"
  ) return value;
  throw new ContractError("invalid-bootstrap-state");
};

export const privatePath = (value: unknown, code: string): string => {
  const path = boundedString(value, 512, code);
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new ContractError(code);
  }
  return path;
};

const healthValue = (entry: Unchecked<wire.CatalogRow>): MapHealth => {
  const state = typeof entry.map_health === "string" ? entry.map_health.toLowerCase() : "";
  const stream = typeof entry.stream_state === "string" ? entry.stream_state.toLowerCase() : "";
  const invalid = typeof entry.invalid_tiles === "number" ? entry.invalid_tiles : 0;
  if (state.includes("error") || state.includes("fail") || state.includes("degrad") || invalid > 0) {
    return "problem";
  }
  if (entry.map_truncated === true || state.includes("truncat") || state.includes("limit")) {
    return "limited";
  }
  if (entry.map_complete === true) return "ready";
  if (stream.includes("connect") || stream.includes("collect") || stream.includes("run")) {
    return "building";
  }
  return "unknown";
};

export const parseCatalog = (value: unknown): readonly MapEntry[] => {
  const root: Unchecked<wire.Catalog> = objectValue(value, "invalid-catalog");
  if (!Array.isArray(root.entries) || root.entries.length > 64) {
    throw new ContractError("invalid-catalog-entries");
  }
  return root.entries.map((candidate) => {
    const entry: Unchecked<wire.CatalogRow> = objectValue(candidate, "invalid-catalog-entry");
    const mapRevision = boundedInteger(entry.map_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-map-revision");
    return {
      entryId: boundedString(entry.entry_id, 128, "invalid-entry-id"),
      sceneUrl: privatePath(entry.scene_url, "invalid-scene-url"),
      historyUrl: privatePath(entry.history_url, "invalid-history-url"),
      areasUrl: privatePath(entry.areas_url, "invalid-areas-url"),
      plansUrl: privatePath(entry.plans_url, "invalid-plans-url"),
      queueUrl: entry.queue_url === undefined ? null : privatePath(entry.queue_url, "invalid-queue-url"),
      wifiHeatmapUrl: entry.wifi_heatmap_url === undefined || entry.wifi_heatmap_url === null
        ? null
        : privatePath(entry.wifi_heatmap_url, "invalid-wifi-heatmap-url"),
      floorTypesUrl: entry.floor_layers_url === undefined || entry.floor_layers_url === null
        ? null
        : privatePath(entry.floor_layers_url, "invalid-floor-layers-url"),
      mapRevision,
      sceneRevision: entry.scene_revision == null ? null
        : boundedInteger(entry.scene_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-scene-revision"),
      mapSceneEpoch: selectedId(entry.map_scene_epoch, "invalid-scene-epoch"),
      mapFloorCoherent: booleanValue(entry.map_floor_coherent, "invalid-floor-coherence"),
      mapSessionVerified: booleanValue(entry.map_session_verified, "invalid-session-state"),
      mapSessionKey: mapSessionKey(entry.map_session_key),
      mapBlockReason: blockReason(entry.map_block_reason),
      runnerLocked: booleanValue(entry.runner_locked, "invalid-runner-lock"),
      stopSettlePending: booleanValue(entry.stop_settle_pending, "invalid-stop-settle"),
      planRunning: booleanValue(entry.plan_running, "invalid-plan-running"),
      nativeReconciliationPending: booleanValue(
        entry.native_reconciliation_pending,
        "invalid-native-reconciliation",
      ),
      nativeSessionActive: nullableBoolean(
        entry.native_session_active,
        "invalid-native-session",
      ),
      mapComplete: booleanValue(entry.map_complete, "invalid-map-complete"),
      mapTruncated: booleanValue(entry.map_truncated, "invalid-map-truncated"),
      selectedFloorOrdinal: nullableInteger(entry.selected_floor_ordinal, 128),
      mapFloorOrdinal: nullableInteger(entry.map_floor_ordinal, 128),
      historyCount: boundedInteger(entry.history_count, 0, 12, "invalid-history-count"),
      historyFloorCount: boundedInteger(entry.history_floor_count, 0, 128, "invalid-floor-count"),
      health: healthValue(entry),
      streamFailures: boundedInteger(entry.stream_failures, 0, Number.MAX_SAFE_INTEGER, "invalid-stream-failures"),
      bootstrapState: bootstrapState(entry.bootstrap_state),
      bootstrapPhotoSeen: entry.bootstrap_photo_seen === undefined
        ? false
        : booleanValue(entry.bootstrap_photo_seen, "invalid-bootstrap-photo"),
      bootstrapStructureSeen: entry.bootstrap_structure_seen === undefined
        ? false
        : booleanValue(entry.bootstrap_structure_seen, "invalid-bootstrap-structure"),
      bootstrapFailures: entry.bootstrap_failures === undefined
        ? 0
        : boundedInteger(entry.bootstrap_failures, 0, 2, "invalid-bootstrap-failures"),
    } satisfies MapEntry;
  });
};

export const parseQueueSnapshot = (value: unknown): QueueSnapshot => {
  const root: Unchecked<wire.QueueSnapshot> = objectValue(value, "invalid-queue");
  if (!Array.isArray(root.rooms) || root.rooms.length > 256) {
    throw new ContractError("invalid-queue-rooms");
  }
  const source = root.source;
  if (source !== "robot" && source !== "executor" && source !== "current_room" && source !== "unavailable") {
    throw new ContractError("invalid-queue-source");
  }
  return {
    entryId: boundedString(root.entry_id, 128, "invalid-queue-entry"),
    runId: root.run_id === null ? null : boundedString(root.run_id, 128, "invalid-queue-run"),
    source,
    observedAt: root.observed_at === null ? null : boundedNumber(root.observed_at, 0, 9_999_999_999, "invalid-queue-time"),
    currentRoomId: root.current_room_id === null ? null : boundedString(root.current_room_id, 128, "invalid-queue-current-room"),
    rooms: root.rooms.map((candidate) => {
      const room: Unchecked<wire.QueueRoom> = objectValue(candidate, "invalid-queue-room");
      const mode = room.cleaning_mode;
      const setting = room.coverage_setting;
      if (mode !== null && mode !== "vacuum" && mode !== "mop" && mode !== "vacuum_and_mop") {
        throw new ContractError("invalid-queue-mode");
      }
      if (setting !== null && setting !== "quick" && setting !== "standard" && setting !== "heavy_duty") {
        throw new ContractError("invalid-queue-setting");
      }
      if (room.position !== "current" && room.position !== "waiting") {
        throw new ContractError("invalid-queue-position");
      }
      return {
        roomId: boundedString(room.room_id, 128, "invalid-queue-room-id"),
        name: boundedString(room.name, 128, "invalid-queue-room-name"),
        position: room.position,
        cleaningMode: mode,
        coverageSetting: setting,
      };
    }),
  };
};

const point = (value: unknown, code: string): readonly [number, number] => {
  if (!Array.isArray(value) || value.length !== 2) throw new ContractError(code);
  return [
    boundedNumber(value[0], -1_000_000, 1_000_000, code),
    boundedNumber(value[1], -1_000_000, 1_000_000, code),
  ];
};

export const parseSavedPlanId = (value: unknown): string => {
  const result = objectValue(value, "invalid-plan-save-response");
  const response = objectValue(result.response, "invalid-plan-save-response");
  const plan = objectValue(response.plan, "invalid-plan-save-response");
  return boundedString(plan.id, 128, "invalid-plan-save-response");
};

export const parsePose = (value: unknown): PoseModel => {
  const payload: Unchecked<wire.PoseUpdate> = objectValue(value, "invalid-pose");
  const rawPosition = payload.position;
  const position = rawPosition === null
    ? null
    : point(rawPosition, "invalid-pose-position");
  // The bounds reject NaN and infinities as well as ages outside the server's
  // freshness window (2 s ahead to 5 s behind).
  const age = payload.pose_age_seconds;
  return {
    position,
    source: boundedString(payload.source, 64, "invalid-pose-source"),
    sceneRevision: payload.scene_revision == null ? null
      : boundedInteger(payload.scene_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-pose-revision"),
    sceneEpoch: selectedId(payload.scene_epoch, "invalid-scene-epoch"),
    floorCoherent: booleanValue(payload.map_floor_coherent, "invalid-pose-floor"),
    mapSessionKey: mapSessionKey(payload.map_session_key),
    ageSeconds: typeof age === "number" && age >= -2 && age <= 5 ? age : null,
    // An unreadable heading falls back to the plain dot instead of dropping
    // an otherwise valid position.
    heading: position !== null && typeof payload.heading === "number"
      && Math.abs(payload.heading) <= Math.PI + 1e-3
      ? payload.heading
      : null,
    observedAt: position !== null && typeof payload.observed_at === "number"
      && payload.observed_at > 0 && payload.observed_at < 4_102_444_800 ? payload.observed_at : null,
  };
};

export const isPrivatePath = (value: unknown): value is string => {
  try {
    privatePath(value, "invalid-private-path");
    return true;
  } catch {
    return false;
  }
};
