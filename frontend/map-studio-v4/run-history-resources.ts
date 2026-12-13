import type { PoseModel } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import { notice, type RepeatCleanAction, type WorkspaceState } from "./contracts";
import type { RobotMotionController } from "./robot-motion-controller";
import type { WorkspaceStore } from "./state";
import { canShowExactPose } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { cancelLoading } from "./shared-primitives";
import { LiveTrailContinuity, liveTrailReadKey, type PendingLiveTrailRead } from "./live-trail-continuity";

interface RunHistoryCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
  readonly selectTrailMap: (id: string) => Promise<void>;
}

type RunHistoryData = typeof import("./run-history-data");
let runHistoryDataLoad: Promise<RunHistoryData> | null = null;
const loadRunHistoryData = (): Promise<RunHistoryData> => {
  runHistoryDataLoad ??= import("./run-history-data");
  return runHistoryDataLoad;
};

const thumbnailScope = () => ({
  reads: new Set<string>(), retry: new Map<string, number>(),
  timers: new Set<number>(), controller: new AbortController(),
});

/** Owns lazy cleaning-history reads, subscriptions and thumbnail URLs. */
export class RunHistoryResources {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #requests: ResourceRequests;
  readonly #callbacks: RunHistoryCallbacks;
  readonly #continuity = new LiveTrailContinuity();
  #runs: RunHistoryData | null = null;
  #liveRead: PendingLiveTrailRead | null = null;
  #showing = 0;
  #runsLoad: Promise<RunHistoryData> | null = null;
  #unwatchRuns: (() => void) | null = null;
  #thumbnails = thumbnailScope();
  #owner = "";
  #seenContext = "";
  #lastSeenKey = "";
  #lastSeenCompletedKey = "";
  readonly #unwatchOwner: () => void;

  constructor(store: WorkspaceStore, backend: MaticBackend, requests: ResourceRequests, callbacks: RunHistoryCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#callbacks = callbacks;
    this.#unwatchOwner = store.subscribe((state) => {
      const owner = JSON.stringify([state.owner?.userKey, state.owner?.entryKey,
        state.selection.entryId, state.resources.entry?.entryId, state.resources.entry?.mapSessionKey,
        state.selection.floorId]);
      if (owner !== this.#owner) {
        this.#owner = owner;
        this.#lastSeenKey = "";
        this.#lastSeenCompletedKey = "";
        this.#retireThumbnails();
        this.#requests.cancel("last-seen");
        if (state.seen) this.#store.dispatch({ type: "result", seen: undefined });
      }
      const entry = state.resources.entry;
      const context = [state.generation, state.owner?.userKey, state.owner?.entryKey,
        state.selection.entryId, entry?.entryId, entry?.mapSessionKey, state.selection.floorId,
        state.dataMode, state.activity, state.lastRun?.runId, state.lastRun?.outcome, state.pageActive,
        state.map.available, entry?.mapFloorCoherent, entry?.mapSessionVerified,
        state.resources.pose.value?.mapSessionKey,
        state.managedLock, canShowExactPose(state)].join("|");
      if (context === this.#seenContext) return;
      this.#seenContext = context;
      const lastSeenContextValid = !!entry && state.map.available && state.pageActive && state.dataMode === "live"
        && state.selection.floorId === "current" && state.activity === "docked"
        && !state.managedLock && !canShowExactPose(state)
        && entry.mapSessionKey === state.resources.pose.value?.mapSessionKey;
      if (!lastSeenContextValid) {
        this.#lastSeenKey = "";
        this.#lastSeenCompletedKey = "";
        this.#requests.cancel("last-seen");
      }
      const previous = this.#lastSeenKey;
      const next = entry?.mapSessionKey ? [state.generation, state.owner?.entryKey, state.owner?.userKey,
        state.selection.entryId, entry.entryId, entry.mapSessionKey, entry.mapFloorCoherent,
        entry.mapSessionVerified, state.resources.pose.value?.mapSessionKey].join("|") : "";
      if (previous !== next) {
        this.#requests.cancel("last-seen");
        this.#lastSeenKey = "";
      }
      if ((state.activity !== "docked" || state.managedLock || !entry?.mapFloorCoherent
        || !entry.mapSessionVerified || state.selection.floorId !== "current"
        || state.seen?.mapSessionKey !== state.resources.pose.value?.mapSessionKey
        || state.seen?.entryId !== entry.entryId || state.seen?.mapSessionKey !== entry.mapSessionKey) && state.seen) {
        this.#store.dispatch({ type: "result", seen: undefined });
      }
      if (entry && entry.mapFloorCoherent && entry.mapSessionVerified
        && entry.mapSessionKey === state.resources.pose.value?.mapSessionKey
        && state.pageActive && state.dataMode === "live" && state.map.available
        && state.selection.floorId === "current" && !canShowExactPose(state)
        && state.activity === "docked") {
        void this.loadLastSeenDuringRun();
      }
    });
  }

  #retireThumbnails(): void {
    const retired = this.#thumbnails;
    this.#thumbnails = thumbnailScope();
    retired.controller.abort();
    for (const timer of retired.timers) window.clearTimeout(timer);
    const urls = Object.values(this.#store.value.runThumbnails);
    for (const url of urls) URL.revokeObjectURL(url);
    if (urls.length) this.#store.dispatch({ type: "result", runThumbnails: {} });
  }

  /**
   * Adds a pose to the live trail. A reattached panel keeps the trail it was
   * showing, so the trail code loads here when Robot trail was not opened by
   * this owner; a pose whose user or robot changed while it loaded is dropped.
   */
  async extendLiveTrail(
    pose: PoseModel,
    runContext?: Pick<WorkspaceState, "activity" | "lastRun">,
  ): Promise<void> {
    if (!this.#runs) {
      const { generation, owner, selection, trail } = this.#store.value;
      if (trail?.id !== "live") return;
      this.#runs = await this.#runHistoryData();
      const now = this.#store.value;
      if (this.#callbacks.disposed() || now.generation !== generation || now.selection.entryId !== selection.entryId
        || now.owner?.entryKey !== owner?.entryKey || now.owner?.userKey !== owner?.userKey) return;
    }
    this.#runs.extendLiveTrail(this.#store, pose, runContext);
  }

  receivePose(pose: PoseModel): void {
    const state = this.#store.value;
    const pending = this.#liveRead;
    if (pending && state.generation === pending.before.generation
      && pose.mapSessionKey === pending.before.resources.entry?.mapSessionKey) {
      if (pending.poses.length >= 4_000) pending.poses.shift();
      pending.poses.push({ pose, runContext: { activity: state.activity, lastRun: state.lastRun } });
    } else if (this.#continuity.needsRefresh(state, pose)) void this.showTrail("live", undefined, pose);
    else if (state.trail?.id === "live") void this.extendLiveTrail(pose);
  }

  dispose(): void {
    this.#requests.cancel("runs");
    this.#requests.cancel("trail");
    this.#requests.cancel("last-seen");
    this.#unwatchRuns?.();
    this.#unwatchRuns = null;
    this.#unwatchOwner();
    this.#retireThumbnails();
  }

  async watchHistory(): Promise<void> {
    if (this.#unwatchRuns || this.#callbacks.disposed()) return;
    const runs = await this.#runHistoryData();
    if (!this.#callbacks.disposed()) this.#unwatchRuns ??= runs.watchRuns(this.#store, () => this.loadRuns());
  }

  async loadRuns(): Promise<void> {
    await this.#runRead("runs", null);
  }

  async repeat(action: RepeatCleanAction, motion: RobotMotionController): Promise<void> {
    const { resources, selection } = this.#store.value;
    const history = resources.runs.value;
    if (this.#callbacks.disposed() || !this.#callbacks.pageActive() || !history?.robotHistory
      || selection.entryId !== action.entryId || resources.entry?.entryId !== action.entryId
      || history.entryId !== action.entryId || resources.runs.status === "error"
      || !(history.repeatTargets
        ? history.repeatTargets.some((item) => item.id === action.token)
        : history.repeatTarget?.id === action.token)) return;
    await this.watchHistory();
    if (this.#callbacks.disposed() || !this.#callbacks.pageActive() || this.#store.value.resources.runs.value !== history
      || this.#store.value.selection.entryId !== action.entryId) return;
    await motion.dispatch("vacuum", "send_command", {
      command: history.repeatTargets ? "redo_recent_clean" : "redo_last_clean", params: { expected_session_id: action.token },
    });
  }

  repeatFailure(error: unknown) {
    const refusal = (error ?? {}) as Record<string, unknown>;
    if (refusal.translation_domain !== "matic_robot") return undefined;
    if (refusal.translation_key === "daily_room_limit_requires_managed") {
      return notice("error", "v4_repeat_daily_limit", "A room has a daily clean limit. Choose rooms to start a clean that respects it.");
    }
    if (refusal.translation_key === "redo_session_changed") {
      void this.loadRuns();
      return notice("error", "v4_repeat_changed", "The last clean changed. Nothing started. Check the rooms before trying again.");
    }
    return undefined;
  }

  async loadLastSeenDuringRun(): Promise<void> {
    const state = this.#store.value;
    const entry = state.resources.entry;
    const session = entry?.mapSessionKey;
    if (this.#callbacks.disposed() || !this.#callbacks.pageActive() || !state.pageActive
      || state.dataMode !== "live" || state.selection.floorId !== "current"
      || !entry || state.selection.entryId !== entry.entryId
      || !session || !entry.mapFloorCoherent || !entry.mapSessionVerified || state.activity !== "docked") return;
    if (state.resources.pose.value?.mapSessionKey !== session) return;
    const identity = [state.generation, state.owner?.entryKey, state.owner?.userKey,
      state.selection.entryId, entry.entryId, session, entry.mapFloorCoherent,
      entry.mapSessionVerified, state.resources.pose.value?.mapSessionKey].join("|");
    if (identity === this.#lastSeenCompletedKey) return;
    if (identity === this.#lastSeenKey && this.#requests.has("last-seen")) return;
    this.#lastSeenKey = identity;
    const controller = this.#requests.begin("last-seen");
    const current = (): boolean => {
      const now = this.#store.value;
      const activeEntry = now.resources.entry;
      return !controller.signal.aborted && !this.#callbacks.disposed() && this.#callbacks.pageActive()
        && now.pageActive && now.dataMode === "live" && now.map.available && now.selection.floorId === "current"
        && now.activity === "docked" && !canShowExactPose(now)
        && !!activeEntry?.mapFloorCoherent && !!activeEntry.mapSessionVerified
        && [now.generation, now.owner?.entryKey, now.owner?.userKey, now.selection.entryId,
          activeEntry?.entryId, activeEntry?.mapSessionKey, activeEntry?.mapFloorCoherent,
          activeEntry?.mapSessionVerified, now.resources.pose.value?.mapSessionKey].join("|") === identity
        && now.resources.pose.value?.mapSessionKey === session;
    };
    this.#store.dispatch({ type: "result", seen: undefined });
    this.#runs = await this.#runHistoryData();
    try {
      const history = this.#runs.parseRunHistory(await this.#backend.runs(entry.entryId, null, controller.signal));
      if (!current() || !history.robotHistory || history.entryId !== entry.entryId
        || history.mapSessionKey !== session) return;
      const latest = history.runs[0];
      // A newer active, partial, or unknown run prevents an older trail from
      // appearing to describe the robot after that run.
      if (!latest || latest.outcome !== "finished" || latest.ending !== "finished"
        || !latest.endedAt || !latest.trail) return;
      const trail = this.#runs.parseRunTrail(await this.#backend.runs(entry.entryId, latest.trail, controller.signal));
      if (!current()) return;
      const marker = this.#runs.lastSeenDuringLatestRun(history, trail, entry.entryId, session);
      if (marker && !canShowExactPose(this.#store.value)) {
        this.#store.dispatch({ type: "result", seen: marker });
      }
      this.#lastSeenCompletedKey = identity;
    } catch {
      // History is optional; never replace the live-position status with a read error.
    } finally {
      this.#requests.release("last-seen", controller);
      if (this.#lastSeenKey === identity) this.#lastSeenKey = "";
    }
  }

  async loadRunThumbnail(id: string): Promise<void> {
    const entry = this.#store.value.resources.entry;
    if (!entry || this.#callbacks.disposed()) return;
    const scope = this.#thumbnails;
    const retired = (): boolean => this.#callbacks.disposed() || this.#thumbnails !== scope;
    this.#runs = await this.#runHistoryData();
    if (retired()) return;
    await this.#runs.readRunThumbnail(this.#store, this.#backend, entry.entryId, id, scope, retired, scope.controller.signal);
  }

  async showTrail(trail: string | null, snapshotId?: string, admittedPose?: PoseModel): Promise<void> {
    this.#liveRead = null;
    const request = ++this.#showing;
    const current = (): boolean => request === this.#showing && !this.#callbacks.disposed();
    if (snapshotId) {
      if (!trail || trail === "live" || this.#store.value.workflow !== "runs") return;
      await this.#callbacks.selectTrailMap(snapshotId);
      const now = this.#store.value;
      if (now.workflow !== "runs" || now.selection.historyId !== snapshotId || !current()) return;
    }
    if (trail !== "live") return this.#runRead("trail", trail);
    const state = this.#store.value;
    const key = liveTrailReadKey(state);
    const frame = state.resources.entry?.mapSessionKey;
    if (!key || !frame) return;
    const pending: PendingLiveTrailRead = {
      before: state,
      poses: admittedPose ? [{ pose: admittedPose, runContext: state }] : [],
    };
    this.#liveRead = pending;
    if (state.trail?.id !== "live" || state.trail.mapSessionKey !== frame) {
      this.#store.dispatch({ type: "result", trail: { id: "live", mapSessionKey: frame, segments: [[]] } });
    }
    try {
      await this.#runRead("trail", trail);
    } finally {
      if (this.#liveRead === pending) this.#liveRead = null;
    }
    const now = this.#store.value;
    if (!current() || this.#callbacks.disposed() || liveTrailReadKey(now) !== key
      || now.trail?.id !== "live" || now.trail.mapSessionKey !== frame || !this.#runs) return;
    this.#runs.seedLiveTrailRun(this.#store, pending.before);
    const first = pending.before.resources.pose.value;
    if (first?.mapSessionKey === frame) this.#runs.extendLiveTrail(this.#store, first, pending.before);
    for (const { pose, runContext } of pending.poses) {
      if (pose.mapSessionKey === frame) this.#runs.extendLiveTrail(this.#store, pose, runContext);
    }
    this.#continuity.resumed(pending.poses.at(-1)?.pose ?? first);
  }

  async #runRead(name: "runs" | "trail", trail: string | null): Promise<void> {
    if (this.#callbacks.disposed()) return;
    const entry = this.#store.value.resources.entry;
    const controller = this.#requests.begin(name);
    try {
      if (name === "trail" && !trail) this.#store.dispatch({ type: "result", trail: null });
      else if (entry && this.#callbacks.pageActive()) {
        this.#runs = await this.#runHistoryData();
        if (controller.signal.aborted || this.#callbacks.disposed()) return;
        await this.watchHistory();
        if (controller.signal.aborted || this.#callbacks.disposed()) return;
        await this.#runs.readRuns(this.#store, this.#backend, entry, trail, controller.signal);
      }
    } finally {
      this.#requests.release(name, controller);
      // A catalog admission aborts reads; one cut off with no read after it
      // leaves the list unread, not loading, so entering it reads it again.
      if (name === "runs" && controller.signal.aborted && !this.#requests.has("runs") && !this.#callbacks.disposed()) {
        this.#store.dispatch({ type: "result", resources: { runs: cancelLoading(this.#store.value.resources.runs) } });
      }
    }
  }

  async #runHistoryData(): Promise<RunHistoryData> {
    this.#runsLoad ??= loadRunHistoryData().then((runs) => {
      this.#runs = runs;
      return runs;
    });
    return this.#runsLoad;
  }
}
