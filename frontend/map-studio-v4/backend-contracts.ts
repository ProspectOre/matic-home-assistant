import type { AreaOutline } from "./area-outline";
import { validOutline } from "./area-outline";
import {
  MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE,
  MAX_ROOM_SEQUENCE_SIZE,
} from "./contracts";
export const CATALOG_URL = "/api/matic_robot/slam_entries";
export const SCENE_HEADER_BYTES = 24;
export const SCENE_POINT_STRIDE = 8;
export const SCENE_MAX_POINTS = 1_500_000;
export const SCENE_MAX_BYTES = 16 * 1024 * 1024;
export const DELTA_HEADER_BYTES = 36;
export const DELTA_MAX_BYTES = 16 * 1024 * 1024;
export const SCENE_DELTA_DIRTY_BLOCK_BYTES = 65_536 as const;

export type LoadStatus = "idle" | "loading" | "ready" | "empty" | "error";
export type MapHealth = "ready" | "building" | "limited" | "problem" | "unknown";
export type MapBlockReason = "bootstrap_empty" | "map_session_unverified"
  | "floor_plan_unavailable" | "floor_plan_mismatch" | null;
export type MapBootstrapState = "not_started" | "running" | "complete" | "partial" | "failed";
export type CleaningMode = "vacuum" | "mop" | "vacuum_and_mop";
export type CoverageSetting = "quick" | "standard" | "heavy_duty";
export type AreaBindingStatus = "current" | "review" | "stale" | "unknown";

export interface MapEntry {
  readonly entryId: string;
  readonly liveWorkspaceTransportEnabled: boolean;
  readonly sceneUrl: string;
  readonly deltaUrl: string | null;
  readonly poseUrl: string;
  readonly historyUrl: string;
  readonly areasUrl: string;
  readonly plansUrl: string;
  readonly mapRevision: number;
  readonly mapFloorCoherent: boolean;
  readonly mapSessionVerified: boolean;
  readonly mapSessionKey: string | null;
  readonly mapBlockReason: MapBlockReason;
  readonly runnerLocked: boolean;
  readonly stopSettlePending: boolean;
  readonly activePlan: boolean;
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

export interface SceneRoom {
  readonly id: string;
  readonly name: string;
  readonly boundary: readonly (readonly [number, number])[];
  readonly center: readonly [number, number];
}

export interface SceneMetadata {
  readonly metersPerCell: number;
  readonly origin: readonly [number, number];
  readonly span: readonly [number, number];
  readonly sampleStep: number;
  readonly rooms: readonly SceneRoom[];
}

export interface SceneModel {
  readonly buffer: ArrayBuffer;
  readonly pointOffset: number;
  readonly floorCount: number;
  readonly surfaceCount: number;
  readonly total: number;
  readonly revision: number;
  readonly etag: string | null;
  readonly metadata: SceneMetadata;
  readonly source: "live" | "history";
  readonly deltaHint?: SceneDeltaHint;
}

export interface SceneDeltaHint {
  readonly baseRevision: number;
  readonly blockBytes: 65_536;
  /** Point-data blocks relative to `pointOffset`, changed by this revision. */
  readonly dirtyBlocks: readonly number[];
}

export interface PoseModel {
  readonly position: readonly [number, number] | null;
  readonly source: string;
  readonly revision: number;
  readonly poseRevision: number;
  readonly floorCoherent: boolean;
  readonly mapSessionKey: string | null;
  readonly freshness: "live" | "coordinator_fallback" | "unavailable";
}

export interface HistorySnapshot {
  readonly id: string;
  readonly createdAt: string;
  readonly revision: number;
  readonly pointCount: number;
  readonly sceneUrl: string;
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

export interface AreaCircle {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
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

export interface AreasCatalog {
  readonly sceneUrl: string;
  readonly rooms: readonly MapRoom[];
  readonly areas: readonly SavedArea[];
  /**
   * The area the "Custom cleaning area" select and Clean custom area button
   * use (`selected_area`); null when none is selected or an older backend omits it.
   */
  readonly selectedArea: string | null;
}

export interface PlanRoom {
  readonly roomId: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly cadence?: RoomCadencePolicy;
  readonly cadenceProgress?: RoomCadenceProgress;
  readonly cadenceReasons?: readonly CadenceReason[];
}

export type CadenceReason =
  | "coverage_requires_vacuum"
  | "mop_due"
  | "coverage_due"
  | "room_not_on_current_map"
  | "identity_changed"
  | "shared_schedule_unavailable"
  | "mop_progress_unverified"
  | "coverage_progress_unverified"
  | "invalid_cadence_policy";

export interface NextRunPreviewRoom {
  readonly roomId: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
  readonly cadenceReasons: readonly CadenceReason[];
}

/** A custom area in a plan's next run; it runs every time, so it has no schedule. */
export interface NextRunPreviewArea {
  readonly areaId: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
}

export type NextRunPreviewBlocker =
  | "area_map_changed"
  | "area_missing"
  | "coverage_requires_vacuum"
  | "cadence_identity_unavailable"
  | "preview_unavailable"
  | "plan_disabled"
  | "plan_has_no_rooms"
  | "plan_room_limit"
  | "cadence_identity_changed"
  | "shared_schedule_unavailable"
  | "cadence_progress_unverified"
  | "invalid_cadence_policy"
  | "invalid_plan";

export interface NextRunPreview {
  readonly rooms: readonly NextRunPreviewRoom[];
  /** Rooms and custom areas in run order, sent for a plan that has a custom area. */
  readonly entries?: readonly (NextRunPreviewRoom | NextRunPreviewArea)[];
  /** Offsets into `entries` when sent, else `rooms`. */
  readonly missionBoundaries: readonly number[];
  readonly blocker: NextRunPreviewBlocker | null;
  readonly previewToken?: string;
}

export interface ManualRoomSequencePreviewRoom extends NextRunPreviewRoom {
  readonly cadenceProgress?: RoomCadenceProgress;
}

export interface ManualRoomSequencePreview {
  readonly entryId: string;
  readonly floorToken: string;
  readonly previewToken: string;
  readonly rooms: readonly ManualRoomSequencePreviewRoom[];
  readonly missionBoundaries: readonly number[];
  readonly blocker: NextRunPreviewBlocker | null;
}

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
  readonly finishCurrentRoom: boolean;
  readonly finishCurrentRoomThreshold: number;
  readonly nextRunPreview?: NextRunPreview;
  readonly nextRunEstimateSeconds: number | null;
}

export interface PlansCatalog {
  readonly rooms: readonly (Pick<MapRoom, "roomId" | "name"> & {
    readonly sharedCadence?: RoomCadencePolicy;
    readonly sharedCadenceProgress?: RoomCadenceProgress;
    readonly sharedCadenceReasons?: readonly CadenceReason[];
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

const objectValue = (value: unknown, code: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ContractError(code);
  return value as Record<string, unknown>;
};

const boundedString = (value: unknown, maximum: number, code: string): string => {
  if (typeof value !== "string") throw new ContractError(code);
  const text = value.trim();
  if (!text || Array.from(text).length > maximum || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new ContractError(code);
  }
  return text;
};

// The plan or area native entities use; absent or null means none.
const selectedId = (value: unknown, code: string): string | null =>
  value === null || value === undefined ? null : boundedString(value, 128, code);

const optionalLabel = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  try {
    return boundedString(value, 128, "invalid-floor-label");
  } catch {
    return null;
  }
};

const boundedNumber = (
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

const boundedInteger = (
  value: unknown,
  minimum: number,
  maximum: number,
  code: string,
): number => {
  const number = boundedNumber(value, minimum, maximum, code);
  if (!Number.isInteger(number)) throw new ContractError(code);
  return number;
};

const nullableInteger = (value: unknown, maximum: number): number | null => {
  if (value === null || value === undefined) return null;
  return boundedInteger(value, 1, maximum, "invalid-floor-ordinal");
};

const booleanValue = (value: unknown, code: string): boolean => {
  if (typeof value !== "boolean") throw new ContractError(code);
  return value;
};

const optionalBooleanDefaultFalse = (value: unknown, code: string): boolean =>
  value === undefined ? false : booleanValue(value, code);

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

const privatePath = (value: unknown, code: string): string => {
  const path = boundedString(value, 512, code);
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new ContractError(code);
  }
  return path;
};

const healthValue = (entry: Record<string, unknown>): MapHealth => {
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
  const root = objectValue(value, "invalid-catalog");
  if (!Array.isArray(root.entries) || root.entries.length > 64) {
    throw new ContractError("invalid-catalog-entries");
  }
  return root.entries.map((candidate) => {
    const entry = objectValue(candidate, "invalid-catalog-entry");
    const mapRevision = boundedInteger(entry.map_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-map-revision");
    return {
      entryId: boundedString(entry.entry_id, 128, "invalid-entry-id"),
      liveWorkspaceTransportEnabled: optionalBooleanDefaultFalse(
        entry.live_workspace_transport_enabled,
        "invalid-live-workspace-transport",
      ),
      sceneUrl: privatePath(entry.scene_url, "invalid-scene-url"),
      deltaUrl: entry.delta_url === undefined || entry.delta_url === null
        ? null
        : privatePath(entry.delta_url, "invalid-delta-url"),
      poseUrl: privatePath(entry.pose_url, "invalid-pose-url"),
      historyUrl: privatePath(entry.history_url, "invalid-history-url"),
      areasUrl: privatePath(entry.areas_url, "invalid-areas-url"),
      plansUrl: privatePath(entry.plans_url, "invalid-plans-url"),
      mapRevision,
      mapFloorCoherent: booleanValue(entry.map_floor_coherent, "invalid-floor-coherence"),
      mapSessionVerified: booleanValue(entry.map_session_verified, "invalid-session-state"),
      mapSessionKey: mapSessionKey(entry.map_session_key),
      mapBlockReason: blockReason(entry.map_block_reason),
      runnerLocked: booleanValue(entry.runner_locked, "invalid-runner-lock"),
      stopSettlePending: booleanValue(entry.stop_settle_pending, "invalid-stop-settle"),
      activePlan: booleanValue(entry.active_plan, "invalid-active-plan"),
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

const point = (value: unknown, code: string): readonly [number, number] => {
  if (!Array.isArray(value) || value.length !== 2) throw new ContractError(code);
  return [
    boundedNumber(value[0], -1_000_000, 1_000_000, code),
    boundedNumber(value[1], -1_000_000, 1_000_000, code),
  ];
};

const boundary = (value: unknown, code: string): readonly (readonly [number, number])[] => {
  if (!Array.isArray(value) || value.length < 3 || value.length > 8192) {
    throw new ContractError(code);
  }
  return value.map((candidate) => point(candidate, code));
};

const parseRooms = (value: unknown, includeBoundary: boolean): readonly MapRoom[] => {
  if (!Array.isArray(value) || value.length > 256) throw new ContractError("invalid-rooms");
  return value.map((candidate) => {
    const room = objectValue(candidate, "invalid-room");
    return {
      roomId: boundedString(room.room_id, 128, "invalid-room-id"),
      name: boundedString(room.name, 128, "invalid-room-name"),
      boundary: includeBoundary ? boundary(room.boundary, "invalid-room-boundary") : [],
    };
  });
};

const parseSnapshot = (value: unknown): HistorySnapshot => {
  const snapshot = objectValue(value, "invalid-history-snapshot");
  const createdAt = boundedString(snapshot.created_at, 64, "invalid-history-time");
  if (!Number.isFinite(Date.parse(createdAt))) throw new ContractError("invalid-history-time");
  return {
    id: boundedString(snapshot.id, 128, "invalid-history-id"),
    createdAt,
    revision: boundedInteger(snapshot.revision, 0, Number.MAX_SAFE_INTEGER, "invalid-history-revision"),
    pointCount: boundedInteger(snapshot.point_count, 1, SCENE_MAX_POINTS, "invalid-history-points"),
    sceneUrl: privatePath(snapshot.scene_url, "invalid-history-scene-url"),
  };
};

export const parseHistoryCatalog = (value: unknown): HistoryCatalog => {
  const payload = objectValue(value, "invalid-history");
  if (!Array.isArray(payload.floors) || payload.floors.length < 1 || payload.floors.length > 128) {
    throw new ContractError("invalid-history-floors");
  }
  return {
    entryId: boundedString(payload.entry_id, 128, "invalid-history-entry"),
    liveAvailable: booleanValue(payload.live_available, "invalid-history-live"),
    floors: payload.floors.map((candidate) => {
      const floor = objectValue(candidate, "invalid-history-floor");
      if (!Array.isArray(floor.snapshots) || floor.snapshots.length > 12) {
        throw new ContractError("invalid-history-snapshots");
      }
      return {
        id: boundedString(floor.id, 128, "invalid-history-floor-id"),
        active: booleanValue(floor.active, "invalid-history-floor-active"),
        readOnly: booleanValue(floor.read_only, "invalid-history-floor-read-only"),
        liveAvailable: floor.live_available === undefined
          ? false
          : booleanValue(floor.live_available, "invalid-history-floor-live"),
        label: optionalLabel(floor.label),
        ordinal: floor.ordinal === undefined ? null : nullableInteger(floor.ordinal, 128),
        snapshots: floor.snapshots.map(parseSnapshot),
      } satisfies HistoryFloor;
    }),
  };
};

const parseCleaningMode = (value: unknown): CleaningMode => {
  if (value === "vacuum" || value === "mop" || value === "vacuum_and_mop") return value;
  throw new ContractError("invalid-cleaning-mode");
};

const parseCoverage = (value: unknown): CoverageSetting => {
  if (value === "quick" || value === "standard" || value === "heavy_duty") return value;
  throw new ContractError("invalid-coverage-setting");
};

const nullableInterval = (value: unknown, code: string): number | null =>
  value === null || value === undefined
    ? null
    : boundedInteger(value, 1, 100, code);

const parseCadenceReasons = (value: unknown): readonly CadenceReason[] => {
  if (value === undefined || value === null) return [];
  const validReasons: readonly CadenceReason[] = [
    "coverage_requires_vacuum",
    "mop_due",
    "coverage_due",
    "room_not_on_current_map",
    "identity_changed",
    "shared_schedule_unavailable",
    "mop_progress_unverified",
    "coverage_progress_unverified",
    "invalid_cadence_policy",
  ];
  if (!Array.isArray(value) || value.length > validReasons.length
    || value.some((reason) => !validReasons.includes(reason as CadenceReason))) {
    throw new ContractError("invalid-cadence-reasons");
  }
  return [...new Set(value as CadenceReason[])];
};

const parseCadencePolicy = (value: unknown): RoomCadencePolicy | undefined => {
  if (value === undefined || value === null) return undefined;
  const policy = objectValue(value, "invalid-room-cadence");
  const scope = policy.scope === undefined ? "plan" : policy.scope;
  if (scope !== "plan" && scope !== "shared") throw new ContractError("invalid-room-cadence-scope");
  const rawPeriodicCoverage = policy.periodic_coverage_setting;
  return {
    scope,
    mopEveryN: nullableInterval(policy.mop_every_n, "invalid-mop-interval"),
    coverageEveryN: nullableInterval(policy.coverage_every_n, "invalid-coverage-interval"),
    periodicCoverageSetting: rawPeriodicCoverage === null || rawPeriodicCoverage === undefined
      ? null
      : parseCoverage(rawPeriodicCoverage),
    doMopNext: optionalBooleanDefaultFalse(policy.do_mop_next, "invalid-do-mop-next"),
    doCoverageNext: optionalBooleanDefaultFalse(policy.do_coverage_next, "invalid-do-coverage-next"),
  };
};

const parseCadenceProgress = (value: unknown, reasonsValue?: unknown): RoomCadenceProgress | undefined => {
  if (value === undefined || value === null) return undefined;
  const progress = objectValue(value, "invalid-room-cadence-progress");
  const effectiveMode = progress.effective_cleaning_mode;
  const effectiveCoverage = progress.effective_coverage_setting;
  const reasons = parseCadenceReasons(reasonsValue ?? progress.cadence_reasons);
  return {
    mopProgress: boundedInteger(progress.mop_progress ?? 0, 0, 100, "invalid-mop-progress"),
    coverageProgress: boundedInteger(progress.coverage_progress ?? 0, 0, 100, "invalid-coverage-progress"),
    mopDue: optionalBooleanDefaultFalse(progress.mop_due, "invalid-mop-due"),
    coverageDue: optionalBooleanDefaultFalse(progress.coverage_due, "invalid-coverage-due"),
    nextMopIn: nullableInterval(progress.next_mop_in, "invalid-next-mop"),
    nextCoverageIn: nullableInterval(progress.next_coverage_in, "invalid-next-coverage"),
    reasons,
    ...(effectiveMode === undefined ? {} : { effectiveCleaningMode: parseCleaningMode(effectiveMode) }),
    ...(effectiveCoverage === undefined ? {} : { effectiveCoverageSetting: parseCoverage(effectiveCoverage) }),
  };
};

const parsePlanRoom = (value: unknown): PlanRoom => {
  const room = objectValue(value, "invalid-plan-room");
  const cadence = parseCadencePolicy(room.cadence);
  const cadenceProgress = parseCadenceProgress(room.cadence_progress, room.cadence_reasons);
  const cadenceReasons = parseCadenceReasons(room.cadence_reasons);
  return {
    roomId: boundedString(room.room_id, 128, "invalid-plan-room-id"),
    cleaningMode: parseCleaningMode(room.cleaning_mode),
    coverageSetting: parseCoverage(room.coverage_setting),
    ...(cadence === undefined ? {} : { cadence }),
    ...(cadenceProgress === undefined ? {} : { cadenceProgress }),
    ...(cadenceReasons.length ? { cadenceReasons } : {}),
  };
};

const parseNextRunPreview = (value: unknown): NextRunPreview | undefined => {
  if (value === undefined || value === null) return undefined;
  const preview = objectValue(value, "invalid-plan-preview");
  // A plan holds up to the room limit and as many custom areas again.
  const steps = preview.entries ?? preview.rooms;
  if (!Array.isArray(preview.rooms) || preview.rooms.length > MAX_ROOM_SEQUENCE_SIZE
    || !Array.isArray(steps) || steps.length > 2 * MAX_ROOM_SEQUENCE_SIZE
    || !Array.isArray(preview.mission_boundaries)
    || preview.mission_boundaries.length > steps.length) {
    throw new ContractError("invalid-plan-preview");
  }
  const stepCount = steps.length;
  const step = (candidate: unknown): NextRunPreviewRoom | NextRunPreviewArea => {
    const room = objectValue(candidate, "invalid-plan-preview-room");
    const named = {
      name: boundedString(room.name, 128, "invalid-plan-preview-room-name"),
      cleaningMode: parseCleaningMode(room.cleaning_mode),
      coverageSetting: parseCoverage(room.coverage_setting),
    };
    return room.kind === "area"
      ? { areaId: boundedString(room.area_id, 128, "invalid-plan-preview-area-id"), ...named }
      : {
        roomId: boundedString(room.room_id, 128, "invalid-plan-preview-room-id"),
        ...named,
        cadenceReasons: parseCadenceReasons(room.cadence_reasons),
      };
  };
  const rooms = preview.rooms.map(step) as NextRunPreviewRoom[];
  const entries = preview.entries ? steps.map(step) : null;
  if (rooms.some((room) => !room.roomId)
    || entries && entries.filter((entry) => !("areaId" in entry)).length !== rooms.length) {
    throw new ContractError("invalid-plan-preview");
  }
  const boundaries = preview.mission_boundaries.map((value) =>
    boundedInteger(value, 1, Math.max(1, stepCount - 1), "invalid-plan-preview-boundary"));
  if (boundaries.some((value, index) => value >= stepCount
    || value <= (boundaries[index - 1] ?? 0))) {
    throw new ContractError("invalid-plan-preview-boundary-order");
  }
  const blockers: readonly NextRunPreviewBlocker[] = [
    "area_map_changed",
    "area_missing",
    "coverage_requires_vacuum",
    "cadence_identity_unavailable",
    "preview_unavailable",
    "plan_disabled",
    "plan_has_no_rooms",
    "plan_room_limit",
    "cadence_identity_changed",
    "shared_schedule_unavailable",
    "cadence_progress_unverified",
    "invalid_cadence_policy",
    "invalid_plan",
  ];
  const rawBlocker = preview.blocker;
  if (rawBlocker !== null && !blockers.includes(rawBlocker as NextRunPreviewBlocker)) {
    throw new ContractError("invalid-plan-preview-blocker");
  }
  if (rawBlocker === null && stepCount === 0) throw new ContractError("empty-plan-preview");
  const previewToken = preview.preview_token;
  if (previewToken !== undefined && (typeof previewToken !== "string" || !/^[0-9a-f]{64}$/u.test(previewToken))) {
    throw new ContractError("invalid-plan-preview-token");
  }
  return {
    rooms,
    ...(entries ? { entries } : {}),
    missionBoundaries: boundaries,
    blocker: rawBlocker as NextRunPreviewBlocker | null,
    ...(typeof previewToken === "string" ? { previewToken } : {}),
  };
};

export const parseManualRoomSequencePreview = (value: unknown): ManualRoomSequencePreview => {
  const response = objectValue(value, "invalid-room-sequence-preview");
  const entryId = boundedString(response.entry_id, 128, "invalid-room-sequence-preview-entry");
  const floorToken = boundedString(response.floor_token, 128, "invalid-room-sequence-preview-floor");
  const previewToken = boundedString(response.preview_token, 64, "invalid-room-sequence-preview-token");
  if (!/^[0-9a-f]{64}$/u.test(floorToken) || !/^[0-9a-f]{64}$/u.test(previewToken)) {
    throw new ContractError("invalid-room-sequence-preview-token");
  }
  const preview = parseNextRunPreview({
    rooms: response.rooms,
    mission_boundaries: response.mission_boundaries,
    blocker: response.blocker,
  });
  if (!preview) throw new ContractError("invalid-room-sequence-preview");
  const rawRooms = response.rooms;
  if (!Array.isArray(rawRooms)) throw new ContractError("invalid-room-sequence-preview-rooms");
  const rooms = preview.rooms.map((room, index): ManualRoomSequencePreviewRoom => {
    const source = objectValue(rawRooms[index], "invalid-room-sequence-preview-room");
    const cadenceProgress = parseCadenceProgress(source.cadence_progress, source.cadence_reasons);
    return { ...room, ...(cadenceProgress === undefined ? {} : { cadenceProgress }) };
  });
  return {
    entryId,
    floorToken,
    previewToken,
    rooms,
    missionBoundaries: preview.missionBoundaries,
    blocker: preview.blocker,
  };
};

const parseOutline = (value: unknown): AreaOutline | null => {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length < 3 || value.length > 64) throw new ContractError("invalid-area-outline");
  const outline: AreaOutline = { closed: true, points: value.map((p) => {
    const point = objectValue(p, "invalid-area-outline");
    if (typeof point.x !== "number" || typeof point.y !== "number") throw new ContractError("invalid-area-outline");
    return { x: point.x, y: point.y };
  }) };
  if (!validOutline(outline)) throw new ContractError("invalid-area-outline");
  return outline;
};

const parseCircle = (value: unknown): AreaCircle => {
  const circle = objectValue(value, "invalid-area-circle");
  return {
    x: boundedNumber(circle.x, -1_000_000, 1_000_000, "invalid-area-circle"),
    y: boundedNumber(circle.y, -1_000_000, 1_000_000, "invalid-area-circle"),
    radius: boundedNumber(circle.radius, 0.05, 2.5, "invalid-area-circle"),
  };
};

const bindingStatus = (value: unknown): AreaBindingStatus => {
  if (value === "current" || value === "review" || value === "stale") return value;
  return "unknown";
};

export const parseAreasCatalog = (value: unknown): AreasCatalog => {
  const payload = objectValue(value, "invalid-areas");
  if (!Array.isArray(payload.areas) || payload.areas.length > 256) {
    throw new ContractError("invalid-area-list");
  }
  return {
    sceneUrl: privatePath(payload.scene_url, "invalid-area-scene-url"),
    rooms: parseRooms(payload.rooms, true),
    areas: payload.areas.map((candidate) => {
      const area = objectValue(candidate, "invalid-area");
      if (!Array.isArray(area.circles) || area.circles.length > 512) {
        throw new ContractError("invalid-area-circles");
      }
      return {
        id: boundedString(area.id, 128, "invalid-area-id"),
        name: boundedString(area.name, 128, "invalid-area-name"),
        circles: area.circles.map(parseCircle),
        outline: parseOutline(area.outline),
        cleaningMode: parseCleaningMode(area.cleaning_mode),
        coverageSetting: parseCoverage(area.coverage_setting),
        status: bindingStatus(area.status),
        canRebind: booleanValue(area.can_rebind, "invalid-area-rebind"),
      } satisfies SavedArea;
    }),
    selectedArea: selectedId(payload.selected_area, "invalid-selected-area"),
  };
};

export const parseSavedPlanId = (value: unknown): string => {
  const result = objectValue(value, "invalid-plan-save-response");
  const response = objectValue(result.response, "invalid-plan-save-response");
  const plan = objectValue(response.plan, "invalid-plan-save-response");
  return boundedString(plan.id, 128, "invalid-plan-save-response");
};

const estimateSeconds = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const parsePlansCatalog = (value: unknown): PlansCatalog => {
  const payload = objectValue(value, "invalid-plans");
  if (!Array.isArray(payload.plans) || payload.plans.length > 256) {
    throw new ContractError("invalid-plan-list");
  }
  const rawRooms = payload.rooms;
  const rooms = parseRooms(rawRooms, false).map((room, index): PlansCatalog["rooms"][number] => {
    const raw = Array.isArray(rawRooms) ? rawRooms[index] : undefined;
    const value = objectValue(raw, "invalid-room");
    const sharedCadence = parseCadencePolicy(value.shared_cadence);
    const sharedCadenceProgress = parseCadenceProgress(
      value.shared_cadence_progress,
      value.shared_cadence_reasons,
    );
    const sharedCadenceReasons = parseCadenceReasons(value.shared_cadence_reasons);
    return {
      roomId: room.roomId,
      name: room.name,
      ...(sharedCadence === undefined ? {} : { sharedCadence }),
      ...(sharedCadenceProgress === undefined ? {} : { sharedCadenceProgress }),
      ...(sharedCadenceReasons.length ? { sharedCadenceReasons } : {}),
    };
  });
  return {
    rooms,
    selectedPlan: selectedId(payload.selected_plan, "invalid-selected-plan"),
    plans: payload.plans.map((candidate) => {
      const plan = objectValue(candidate, "invalid-plan");
      if (!Array.isArray(plan.rooms) || plan.rooms.length > MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE || !Array.isArray(plan.room_order)) {
        throw new ContractError("invalid-plan-rooms");
      }
      const runBehavior = plan.run_behavior;
      if (runBehavior !== "intelligent" && runBehavior !== "ordered") {
        throw new ContractError("invalid-run-behavior");
      }
      const nextRunPreview = parseNextRunPreview(plan.next_run_preview);
      return {
        id: boundedString(plan.id, 128, "invalid-plan-id"),
        name: boundedString(plan.name, 128, "invalid-plan-name"),
        enabled: booleanValue(plan.enabled, "invalid-plan-enabled"),
        runBehavior,
        rooms: plan.rooms.map((roomCandidate) => {
          return parsePlanRoom(roomCandidate);
        }),
        roomOrder: plan.room_order.slice(0, MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE).map((roomId) =>
          boundedString(roomId, 128, "invalid-room-order")),
        returnToBase: booleanValue(plan.return_to_base, "invalid-return-to-base"),
        finishCurrentRoom: booleanValue(plan.finish_current_room, "invalid-finish-room"),
        finishCurrentRoomThreshold: boundedInteger(
          plan.finish_current_room_threshold,
          0,
          100,
          "invalid-finish-threshold",
        ),
        ...(nextRunPreview === undefined ? {} : { nextRunPreview }),
        nextRunEstimateSeconds: estimateSeconds(plan.next_run_estimate_seconds),
      } satisfies SavedPlan;
    }),
  };
};

export const parsePose = (value: unknown): PoseModel => {
  const payload = objectValue(value, "invalid-pose");
  const rawPosition = payload.position;
  const position = rawPosition === null
    ? null
    : point(rawPosition, "invalid-pose-position");
  const freshness = payload.pose_freshness;
  if (freshness !== "live" && freshness !== "coordinator_fallback") {
    throw new ContractError("invalid-pose-freshness");
  }
  return {
    position,
    source: boundedString(payload.source, 64, "invalid-pose-source"),
    revision: boundedInteger(payload.revision, 0, Number.MAX_SAFE_INTEGER, "invalid-pose-revision"),
    poseRevision: boundedInteger(payload.pose_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-pose-sequence"),
    floorCoherent: booleanValue(payload.map_floor_coherent, "invalid-pose-floor"),
    mapSessionKey: mapSessionKey(payload.map_session_key),
    freshness,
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
