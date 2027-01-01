import {
  booleanValue, boundedInteger, objectValue, privatePath, selectedId,
  type MapEntry, type PoseModel, type SceneModel, type Unchecked,
} from "./backend-contracts";
import type * as wire from "./backend-schema";
import { MaticBackend } from "./backend";
import type { HassLike, WorkspaceIntent, WorkspaceState } from "./contracts";
import type { PoseMotionRequest } from "./map-canvas";
import { followView } from "./map-follow-state";
import { parsePose } from "./pose-contract";
import type { PoseMotion } from "./pose-motion";
import { isAbort, resource } from "./shared-primitives";
import { reduceWorkspace } from "./state";

// While the robot works its position is asked for as often as the
// administrator view's fallback asks. At rest a slower read keeps it current:
// the server's freshness window is five seconds.
const WORKING_MS = 1_000;
const RESTING_MS = 3_000;
const POSE_FRESH_MS = 5_000;
// Rooms being mapped change with every pass; the map follows a little behind.
const SCENE_MS = 3_000;
const FAILED_MS = 10_000;
const REFUSED_MS = 60_000;

/** The endpoint's answer, as the catalog row it is part of: what it leaves out reads as nothing there. */
const parseEntry = (entryId: string, map: Unchecked<wire.HouseholdMap>): MapEntry => {
  const revision = (value: unknown) => boundedInteger(value, 0, Number.MAX_SAFE_INTEGER, "invalid-map-revision");
  const complete = booleanValue(map.map_complete, "invalid-map-complete");
  const truncated = booleanValue(map.map_truncated, "invalid-map-truncated");
  return {
    entryId,
    sceneUrl: privatePath(map.scene_url, "invalid-scene-url"),
    mapRevision: revision(map.map_revision),
    sceneRevision: revision(map.scene_revision),
    mapSceneEpoch: selectedId(map.map_scene_epoch, "invalid-scene-epoch"),
    mapFloorCoherent: booleanValue(map.map_floor_coherent, "invalid-floor-coherence"),
    mapSessionVerified: booleanValue(map.map_session_verified, "invalid-session-state"),
    mapSessionKey: selectedId(map.map_session_key, "invalid-session-state"),
    mapComplete: complete,
    mapTruncated: truncated,
    health: truncated ? "limited" : complete ? "ready" : "unknown",
    historyUrl: "", areasUrl: "", plansUrl: "", queueUrl: null, wifiHeatmapUrl: null, floorTypesUrl: null,
    mapBlockReason: null, runnerLocked: false, stopSettlePending: false, planRunning: false,
    nativeReconciliationPending: false, nativeSessionActive: null, selectedFloorOrdinal: null, mapFloorOrdinal: null,
    historyCount: 0, historyFloorCount: 0, streamFailures: 0,
    bootstrapState: null, bootstrapPhotoSeen: null, bootstrapStructureSeen: null, bootstrapFailures: null,
  };
};

/**
 * Reads the live map for a user who is not an administrator: a small answer
 * with the map's revision and the robot's position, and the map itself, from
 * the administrators' scene endpoints, when that revision moves on. The
 * server lets in whoever may see the robot's Map camera.
 */
export class HouseholdMapFeed {
  readonly #hass: () => HassLike | undefined;
  #backend: MaticBackend | null = null;
  readonly #changed: () => void;
  #entryId: string | null = null;
  #userId: string | undefined;
  #administrator: boolean | undefined;
  #connection: HassLike["connection"];
  #connected = false;
  #working = false;
  #timer: number | null = null;
  #expiry: number | null = null;
  #reading: AbortController | null = null;
  #loading: AbortController | null = null;
  #sceneAt = 0;
  #sceneSession: string | null = null;
  #sceneEpoch: string | null = null;
  #motion: PoseMotion | null = null;
  #waiting: ((motion: PoseMotion) => void)[] = [];
  entry: MapEntry | null = null;
  scene: SceneModel | null = null;
  pose: PoseModel | null = null;
  exact = false;
  /** The last read of the map failed and none is shown. */
  failed = false;
  /** The server does not let this user see the map. */
  #refused = false;

  constructor(hass: () => HassLike | undefined, changed: () => void) {
    this.#hass = hass;
    this.#changed = changed;
  }

  /** Whether this user has no map to see, whatever the next read says. */
  get closed(): boolean {
    return this.#entryId === null || this.#refused;
  }

  /** Whether the map held is the floor the robot is on now. */
  get settled(): boolean {
    const { entry } = this;
    return Boolean(this.scene && entry?.mapFloorCoherent && entry.mapSessionVerified
      && entry.mapSessionKey !== null && entry.mapSessionKey === this.#sceneSession);
  }

  /** Returns true when the caller must drop its view of the previous map. */
  follow(entryId: string | null, working: boolean): boolean {
    // Detached cards still receive HA state. Leave ownership empty until
    // connect requests a render and can actually schedule the first read.
    if (!this.#connected) return true;
    const { user, connection } = this.#hass() ?? {};
    const changed = entryId !== this.#entryId || user?.id !== this.#userId
      || user?.is_admin !== this.#administrator || connection !== this.#connection;
    const started = working && !this.#working;
    this.#working = working;
    if (changed) {
      this.#clear();
      this.#entryId = entryId;
      this.#userId = user?.id;
      this.#administrator = user?.is_admin;
      this.#connection = connection;
    }
    if (changed || started) this.#schedule(0);
    return changed || this.#refused;
  }

  connect(): void {
    this.#connected = true;
    document.addEventListener("visibilitychange", this.#visible);
    // Recheck who owns the card before a detached element resumes reading.
    this.#changed();
  }

  disconnect(): void {
    this.#connected = false;
    document.removeEventListener("visibilitychange", this.#visible);
    this.#clear();
    this.#entryId = null;
    this.#connection = undefined;
  }

  /** Hands the robot's motion to the map canvas that asked for it. */
  requestMotion(event: Event): void {
    event.stopPropagation();
    const deliver = (event as PoseMotionRequest).detail;
    if (this.#motion) return deliver(this.#motion);
    this.#waiting.push(deliver);
    if (this.#waiting.length > 1) return;
    void import("./pose-motion").then(({ PoseMotion }) => {
      const motion = this.#motion = new PoseMotion();
      for (const waiting of this.#waiting.splice(0)) waiting(motion);
      if (this.exact && this.pose) motion.push(this.pose);
    }, () => { this.#waiting = []; });
  }

  readonly #visible = (): void => {
    if (document.visibilityState === "visible") this.#schedule(0);
  };

  #clear(): void {
    if (this.#timer !== null) window.clearTimeout(this.#timer);
    if (this.#expiry !== null) window.clearTimeout(this.#expiry);
    this.#timer = this.#expiry = null;
    this.#reading?.abort();
    this.#loading?.abort();
    this.#reading = this.#loading = null;
    this.#backend?.dispose();
    this.#backend = null;
    this.#sceneAt = 0;
    this.#sceneSession = this.#sceneEpoch = null;
    this.entry = this.scene = this.pose = null;
    this.exact = this.#refused = this.failed = false;
    this.#motion?.clear();
  }

  #createBackend(): MaticBackend {
    const backend = new MaticBackend(this.#hass);
    // Access can be revoked between the status and binary scene reads.
    // Either response closes the map and retires both requests.
    backend.setAccessDeniedHandler(() => {
      this.#clear();
      this.#refused = true;
      this.#schedule(REFUSED_MS);
      this.#changed();
    });
    return backend;
  }

  #schedule(delay: number): void {
    // An element off the page still gets Home Assistant's updates; connect() starts it again.
    if (!this.#connected || !this.#entryId || this.#reading) return;
    if (this.#timer !== null) window.clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => {
      this.#timer = null;
      // Coming back into view starts it again.
      if (document.visibilityState === "visible") void this.#read();
    }, delay);
  }

  async #read(): Promise<void> {
    const entryId = this.#entryId;
    if (!this.#connected || !entryId || this.#reading) return;
    const backend = this.#backend ??= this.#createBackend();
    const controller = this.#reading = new AbortController();
    const startedAt = performance.now();
    let next = this.#working ? WORKING_MS : RESTING_MS;
    try {
      const answer: Unchecked<wire.HouseholdMap> = objectValue(await backend.householdMap(entryId, controller.signal), "invalid-household-map");
      if (controller.signal.aborted) return;
      const entry = parseEntry(entryId, answer);
      const pose = parsePose(answer.pose);
      const transit = (performance.now() - startedAt) / 1_000;
      this.entry = entry;
      this.#refused = false;
      this.#admit(pose.ageSeconds === null ? pose : { ...pose, ageSeconds: pose.ageSeconds + transit });
      this.#changed();
      if (!controller.signal.aborted) void this.#load(entry, backend);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) return;
      next = FAILED_MS;
      this.failed = this.scene === null;
      this.#changed();
    } finally {
      if (this.#reading === controller) {
        this.#reading = null;
        this.#schedule(next);
      }
    }
  }

  /** Shows a position only on the floor it was taken on, and only while it is fresh. */
  #admit(pose: PoseModel): void {
    if (this.#expiry !== null) window.clearTimeout(this.#expiry);
    this.#expiry = null;
    const matches = this.settled && pose.floorCoherent && pose.mapSessionKey === this.entry?.mapSessionKey;
    const fresh = POSE_FRESH_MS - Math.max(0, pose.ageSeconds ?? 0) * 1_000;
    this.pose = matches ? pose : null;
    this.exact = matches && pose.position !== null && pose.ageSeconds !== null && fresh > 0;
    if (!this.exact) {
      this.#motion?.clear();
      if (this.pose) this.pose = { ...pose, position: null, heading: null };
      return;
    }
    this.#motion?.push(pose);
    this.#expiry = window.setTimeout(() => {
      this.#admit({ ...pose, ageSeconds: null });
      this.#changed();
    }, fresh);
  }

  async #load(entry: MapEntry, backend: MaticBackend): Promise<void> {
    if (this.#loading || performance.now() < this.#sceneAt || !entry.mapFloorCoherent || !entry.mapSessionVerified) return;
    const held = this.settled && this.#sceneEpoch === entry.mapSceneEpoch;
    if (held && (entry.sceneRevision ?? 0) <= (this.scene?.revision ?? -1)) return;
    const controller = this.#loading = new AbortController();
    let next = SCENE_MS;
    try {
      const response = await backend.scene(entry.sceneUrl, entry.mapRevision, true, "live", controller.signal,
        { latest: held, base: this.scene });
      if (controller.signal.aborted) return;
      // The floor changed under the read, or nothing newer is ready: the next answer decides.
      if (!response.floorCoherent || !response.scene || this.entry?.mapSessionKey !== entry.mapSessionKey) return;
      this.scene = response.scene;
      this.#sceneSession = entry.mapSessionKey;
      this.#sceneEpoch = entry.mapSceneEpoch;
      this.failed = false;
      this.#changed();
      // The robot's position waited for this floor's map.
      if (!held) this.#schedule(0);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) return;
      next = FAILED_MS;
      this.failed = this.scene === null;
      this.#changed();
    } finally {
      if (this.#loading === controller) {
        this.#loading = null;
        this.#sceneAt = performance.now() + next;
      }
    }
  }
}

/** What this person chose for the map; the rest of the state is the panel's or the feed's. */
export type HouseholdView = Pick<WorkspaceState,
  "view" | "appearance" | "cameras" | "cameraKey" | "labelsVisible" | "followMode" | "followOrigin">;

export const viewOf = ({ view, appearance, cameras, cameraKey, labelsVisible, followMode, followOrigin }: WorkspaceState): HouseholdView =>
  ({ view, appearance, cameras, cameraKey, labelsVisible, followMode, followOrigin });

/**
 * The state the shared map canvas draws for this user. It keeps them out of
 * the administrator role, so the canvas offers to look and never to act.
 * `planRunning` is the run Home Assistant reports, which the map's answer leaves out.
 */
export const householdMapState = (
  state: WorkspaceState, feed: HouseholdMapFeed, view: HouseholdView | null, before: WorkspaceState | null, planRunning: boolean,
): WorkspaceState => {
  const { entry, scene, pose, settled } = feed;
  const loading = !feed.failed && !feed.closed;
  const next: WorkspaceState = {
    ...state,
    ...view,
    workflow: "none",
    dataMode: "live",
    pageActive: true,
    optionalUiReady: true,
    fullMap: false,
    comparisonActive: false,
    coherence: settled ? entry?.health === "limited" ? "degraded" : "current" : scene ? "verifying" : "unavailable",
    // The last map that settled, so Ride along waits out a read that can't verify it.
    draftMapSessionKey: (settled ? entry?.mapSessionKey : before?.draftMapSessionKey) ?? null,
    selection: { ...state.selection, floorId: "current" },
    floor: { ...state.floor, readOnly: false },
    map: {
      available: scene !== null,
      complete: entry?.mapComplete ?? false,
      floorCoherent: settled,
      sessionVerified: settled,
      exactPose: feed.exact,
    },
    resources: {
      ...state.resources,
      entry: entry && { ...entry, planRunning },
      scene: scene ? resource("ready", scene) : resource(loading ? "loading" : "error", null),
      pose: pose ? resource("ready", pose) : resource("idle", null),
    },
  };
  return before ? followView(before, next) : next;
};

const VIEW_INTENTS: readonly WorkspaceIntent["type"][] = ["set-view", "set-appearance", "set-camera", "toggle-labels", "set-follow-mode"];

/** What a press on the map changes for this user; null for what is not theirs to do. */
export const reduceHouseholdView = (shown: WorkspaceState, intent: WorkspaceIntent): HouseholdView | null =>
  VIEW_INTENTS.includes(intent.type) ? viewOf(reduceWorkspace(shown, intent)) : null;
