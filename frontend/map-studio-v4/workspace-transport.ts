/**
 * Versioned workspace stream for Map Studio.
 *
 * This module deliberately knows nothing about WorkspaceState.  It validates
 * the transport envelope and hands an immutable, bounded stream to the store
 * adapter.  HA's connection is injected so this remains easy to exercise with
 * synthetic connections and cannot acquire a second connection lifecycle.
 */

import { parseCatalog, type MapEntry, type PoseModel, type Unchecked } from "./backend-contracts";
import type * as wire from "./backend-schema";
import { isAccessDeniedError } from "./backend";
import { parsePose } from "./pose-contract";
import type { PoseFallback } from "./pose-fallback";
import type { HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";
import { canShowPoseFrame } from "./map-follow-state";
import {
  BoundedRequestMetric,
  type BackendRequestOperationDiagnostics,
  type BackendRequestOutcome,
} from "./request-diagnostics";

const WORKSPACE_PROTOCOL_VERSION = 1;
const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;
const MAX_REVISION = Number.MAX_SAFE_INTEGER;
const MAX_INVALIDATIONS = 64;
const MAX_DIAGNOSTIC_DURATION_MS = 1_000_000_000_000;
const MAX_SNAPSHOT_RETRIES = 4;
const MAX_SNAPSHOT_PROJECTION_BYTES = 16 * 1024;
const SNAPSHOT_RETRY_BASE_MS = 250;
const SNAPSHOT_RETRY_MAX_MS = 4_000;
const SNAPSHOT_RETRY_STEADY_INTERVAL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface WorkspaceConnection {
  sendMessagePromise<T>(message: Record<string, unknown>): Promise<T>;
  subscribeMessage<T>(callback: (message: T) => void, message: Record<string, unknown>): Promise<() => void>;
}

/** A validated snapshot; its catalog entry is parsed as the REST catalog's is. */
export interface WorkspaceSnapshot extends Omit<wire.WorkspaceSnapshot, "status" | "payload"> {
  readonly status: WorkspaceStatus;
  readonly payload: WorkspaceSnapshotPayload;
}

interface WorkspaceSnapshotPayload {
  readonly available: boolean;
  readonly entry: MapEntry | null;
}

interface WorkspaceStatus {
  readonly state: wire.WorkspaceStatus["state"];
  readonly reason: WorkspaceResyncReason | null;
  readonly retryable: boolean;
}

export type WorkspaceInvalidation = wire.WorkspaceInvalidation;

type WorkspaceTransportEvent =
  | { readonly type: "snapshot"; readonly snapshot: WorkspaceSnapshot }
  | { readonly type: "invalidation"; readonly invalidation: WorkspaceInvalidation }
  | { readonly type: "pose"; readonly pose: PoseModel }
  | { readonly type: "resync"; readonly reason: WorkspaceResyncReason; readonly accessDenied?: boolean };

/** The server's recovery reasons, and the ones the transport raises itself. */
type WorkspaceResyncReason = wire.RecoveryReason | "gap" | "reconnect" | "invalid_message" | "server_request";

interface WorkspaceTransportOptions {
  readonly entryId: string;
  readonly onEvent: (event: WorkspaceTransportEvent) => void;
  readonly poseFallback?: {
    readonly read: (entryId: string, signal: AbortSignal) => Promise<PoseModel>;
    readonly receive: (entryId: string, pose: PoseModel) => void;
    readonly store: WorkspaceStore;
    readonly projection: () => HassProjection | null;
    readonly userKey: string;
    readonly denied: () => void;
  };
  readonly onError?: (error: Error) => void;
  readonly maxPendingInvalidations?: number;
}

interface WorkspaceTransportDiagnostics {
  readonly snapshotAttempts: BackendRequestOperationDiagnostics;
  readonly recoveryEpisodes: Readonly<Record<WorkspaceResyncReason, BackendRequestOperationDiagnostics>>;
  readonly activeRecovery: Readonly<{ reason: WorkspaceResyncReason; durationMs: number }> | null;
}

export type WorkspacePosePushState = "pending" | "unavailable" | "usable";

function record<T = Record<string, unknown>>(value: unknown): Unchecked<T> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Unchecked<T> : null;
}

function finiteInteger(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function revisions(value: unknown): Readonly<Record<string, number>> | null {
  const source = record(value);
  if (!source || Object.keys(source).length > 128) return null;
  const result: Record<string, number> = {};
  for (const [key, revision] of Object.entries(source)) {
    if (key.length === 0 || key.length > 128 || !finiteInteger(revision, MAX_REVISION)) return null;
    result[key] = revision;
  }
  return result;
}

function capabilities(value: unknown): Readonly<Record<string, number>> | null {
  const source = record(value);
  if (!source || Object.keys(source).length > 128) return null;
  const result: Record<string, number> = {};
  for (const [key, version] of Object.entries(source)) {
    if (key.length === 0 || key.length > 128 || !finiteInteger(version, MAX_REVISION)) return null;
    result[key] = version;
  }
  return result;
}

function parseEpoch(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0 && value.length <= 256) return value;
  if (finiteInteger(value, MAX_SEQUENCE)) return String(value);
  return null;
}

function parseVersioned(value: unknown): { schema: number; capabilities: Readonly<Record<string, number>>; epoch: string; sequence: number; coherence_generation: number; revisions: Readonly<Record<string, number>> } | null {
  const source = record<wire.WorkspaceSnapshot>(value);
  const epoch = parseEpoch(source?.epoch);
  if (!source || source.schema !== WORKSPACE_PROTOCOL_VERSION || epoch === null) return null;
  const parsedCapabilities = capabilities(source.capabilities);
  const revisionMap = revisions(source.revisions);
  if (!parsedCapabilities || !revisionMap || !finiteInteger(source.sequence, MAX_SEQUENCE)
      || !finiteInteger(source.coherence_generation, MAX_SEQUENCE) || source.coherence_generation === 0) return null;
  return { schema: source.schema, capabilities: parsedCapabilities, epoch, sequence: source.sequence, coherence_generation: source.coherence_generation, revisions: revisionMap };
}

function parseSnapshot(value: unknown, expectedEntryId?: string): WorkspaceSnapshot | null {
  const source = record(value);
  const parsed = parseVersioned(source?.snapshot ?? value);
  if (!parsed) return null;
  const candidate = record<wire.WorkspaceSnapshot>(source?.snapshot ?? value);
  if (!candidate || !("payload" in candidate)) return null;
  const entryId = candidate.entry_id;
  const identity = record<wire.WorkspaceIdentity>(candidate.identity);
  const status = record<wire.WorkspaceStatus>(candidate.status);
  const payload = record<wire.WorkspacePayload>(candidate.payload);
  const statusReason = status ? (status.reason === null ? null : parseRecoveryReason(status.reason)) : null;
  const available = payload?.available;
  let entry: MapEntry | null = null;
  if (payload?.entry !== undefined && payload.entry !== null) {
    const rawSize = (() => {
      try {
        return JSON.stringify(payload.entry).length;
      } catch {
        return MAX_SNAPSHOT_PROJECTION_BYTES + 1;
      }
    })();
    if (rawSize > MAX_SNAPSHOT_PROJECTION_BYTES) return null;
    try {
      entry = parseCatalog({ entries: [payload.entry] })[0] ?? null;
    } catch {
      return null;
    }
  }
  const state = status?.state;
  if (typeof entryId !== "string" || entryId.length === 0 || entryId.length > 128
      || (expectedEntryId !== undefined && entryId !== expectedEntryId)
      || !identity || identity.entry_id !== entryId
      || (identity.floor_mission_id !== null && !finiteInteger(identity.floor_mission_id, MAX_SEQUENCE))
      || typeof identity.floor_verified !== "boolean" || identity.floor_verified !== (identity.floor_mission_id !== null)
      || !status || (state !== "ready" && state !== "stale")
      || (status.reason !== null && statusReason === null)
      || typeof status.retryable !== "boolean"
      || typeof available !== "boolean"
      || (entry !== null && entry.entryId !== entryId)
      || (state === "ready" && (statusReason !== null || status.retryable || !available))
      || (state === "stale" && (statusReason === null || available))
      || (statusReason === "authorization" && status.retryable)) return null;
  return {
    ...parsed,
    entry_id: entryId,
    identity: { entry_id: entryId, floor_mission_id: identity.floor_mission_id, floor_verified: identity.floor_verified },
    status: { state, reason: statusReason, retryable: status.retryable },
    payload: { available, entry },
  };
}

function parseInvalidation(value: unknown): WorkspaceInvalidation | null {
  const source = record<wire.WorkspaceInvalidation>(value);
  const epoch = parseEpoch(source?.epoch);
  const revisionMap = revisions(source?.revisions);
  const resources = source?.resources;
  if (epoch === null || !revisionMap || !finiteInteger(source?.sequence, MAX_SEQUENCE)
      || !finiteInteger(source?.coherence_generation, MAX_SEQUENCE) || source.coherence_generation === 0) return null;
  if (!Array.isArray(resources) || resources.length > 128 || !resources.every((item) => typeof item === "string" && item.length <= 128)) return null;
  return { epoch, sequence: source.sequence, coherence_generation: source.coherence_generation, revisions: revisionMap, resources: resources as string[] };
}

const RECOVERY_REASONS: readonly WorkspaceResyncReason[] = [
  "gap", "overflow", "reconnect", "invalid_message", "server_request", "restart",
  "entry_removed", "authorization", "snapshot_required",
];

function parseRecoveryReason(value: unknown): WorkspaceResyncReason | null {
  return typeof value === "string" && RECOVERY_REASONS.includes(value as WorkspaceResyncReason)
    ? value as WorkspaceResyncReason
    : null;
}

function requestOutcome(error: unknown): BackendRequestOutcome {
  const candidate = record(error);
  if (candidate?.name === "AbortError") return "aborted";
  if (candidate?.name === "TimeoutError") return "timedOut";
  return "failed";
}

type SnapshotAttempt = { readonly startedAt: number; readonly generation: number };

function createRecoveryMetrics(): Record<WorkspaceResyncReason, BoundedRequestMetric> {
  return Object.fromEntries(
    RECOVERY_REASONS.map((reason) => [reason, new BoundedRequestMetric()]),
  ) as Record<WorkspaceResyncReason, BoundedRequestMetric>;
}

export class WorkspaceTransport {
  readonly #connection: WorkspaceConnection;
  readonly #options: WorkspaceTransportOptions;
  readonly #maxPending: number;
  #unsubscribe: (() => void) | null = null;
  #disposed = false;
  #resyncing = false;
  #recovering = false;
  #authorizationBlocked = false;
  #authorizationProbePending = false;
  #authorizationProbeInFlight = false;
  #recoveryGeneration = 0;
  // One explicit immediate attempt per retry episode; bursts cannot bypass steady backoff.
  #forcedRecoveryUsed = false;
  #immediateRetryAfterRead = false;
  #acceptingSnapshot = false;
  #resyncDuringSnapshot = false;
  #retryTimer: number | null = null;
  #recoveryAfterRead: number | null = null;
  #retryAttempt = 0;
  #bufferOverflowed = false;
  #epoch: string | null = null;
  #sequence = -1;
  #pending = new Map<string, WorkspaceInvalidation>();
  #flushScheduled = false;
  #started = false;
  #posePushState: WorkspacePosePushState = "pending";
  #subscriptionAcknowledged = false;
  #snapshotFrameAvailable = false;
  #poseFallback: PoseFallback | null = null;
  #poseFallbackGeneration = 0;
  #subscriptionTask: Promise<void> | null = null;
  #subscriptionWait: Promise<void> | null = null;
  #snapshotTask: Promise<unknown> | null = null;
  readonly #requestWaits = new Set<() => void>();
  #buffer: WorkspaceInvalidation[] = [];
  readonly #snapshotAttempts = new BoundedRequestMetric();
  readonly #recoveryEpisodes = createRecoveryMetrics();
  #activeSnapshotAttempt: SnapshotAttempt | null = null;
  #recoveryEpisodeReason: WorkspaceResyncReason | null = null;
  #recoveryEpisodeStartedAt: number | null = null;

  constructor(connection: WorkspaceConnection, options: WorkspaceTransportOptions) {
    this.#connection = connection;
    this.#options = options;
    this.#maxPending = Math.max(1, Math.min(MAX_INVALIDATIONS, options.maxPendingInvalidations ?? MAX_INVALIDATIONS));
  }

  get subscribed(): boolean {
    return this.#unsubscribe !== null && !this.#recovering
      && this.#recoveryEpisodeReason === null && !this.#authorizationBlocked;
  }

  async start(): Promise<void> {
    if (this.#disposed || this.#started) return;
    this.#started = true;
    try {
      // The server records this snapshot sequence as a replay cursor. The
      // subsequent subscription replays every change in the snapshot-to-
      // subscribe gap, so no live event can be lost and no pre-snapshot event
      // needs to be buffered or treated as spatial authority.
      await this.#readSnapshot(false);
    } catch (error) {
      this.#report(error);
      this.#requestResync("reconnect");
    }
  }

  notifyReconnect(): void {
    if (this.#authorizationBlocked || this.#authorizationProbeInFlight) {
      this.#abortSnapshotAttempt();
      this.#finishRecoveryEpisode("aborted");
      this.#recoveryGeneration += 1;
    }
    this.#retryAttempt = 0;
    this.#forcedRecoveryUsed = false;
    this.#authorizationBlocked = false;
    this.#authorizationProbePending = false;
    if (this.#retryTimer !== null) window.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.requestResync("reconnect");
    if (this.#recovering) this.#scheduleRecovery(0, true);
  }

  /** Tell the owner to obtain a fresh snapshot through its effect lifecycle. */
  requestResync(reason: WorkspaceResyncReason = "server_request"): void {
    this.#requestResync(reason, true);
  }

  /** Return aggregate-only measurements; values contain no transport data. */
  diagnostics(): WorkspaceTransportDiagnostics {
    const recoveryEpisodes = Object.fromEntries(RECOVERY_REASONS.map((reason) => [
      reason,
      this.#recoveryEpisodes[reason].snapshot(),
    ])) as Record<WorkspaceResyncReason, BackendRequestOperationDiagnostics>;
    const activeRecovery = this.#recoveryEpisodeReason !== null && this.#recoveryEpisodeStartedAt !== null
      ? Object.freeze({
        reason: this.#recoveryEpisodeReason,
        durationMs: Math.round(Math.min(
          MAX_DIAGNOSTIC_DURATION_MS,
          Math.max(0, performance.now() - this.#recoveryEpisodeStartedAt),
        ) * 100) / 100,
      })
      : null;
    return Object.freeze({
      snapshotAttempts: this.#snapshotAttempts.snapshot(),
      recoveryEpisodes: Object.freeze(recoveryEpisodes),
      activeRecovery,
    });
  }

  posePushStatus(): WorkspacePosePushState {
    return this.#posePushState;
  }

  refreshPoseFallback(): void {
    this.#syncPoseFallback();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopPoseFallback();
    for (const cancel of this.#requestWaits) cancel();
    this.#requestWaits.clear();
    if (this.#retryTimer !== null) window.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#recovering = false;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#pending.clear();
    this.#buffer = [];
    this.#activeSnapshotAttempt = null;
    this.#recoveryEpisodeReason = null;
    this.#recoveryEpisodeStartedAt = null;
    this.#snapshotAttempts.dispose();
    for (const reason of RECOVERY_REASONS) this.#recoveryEpisodes[reason].dispose();
  }

  #onMessage(message: unknown): void {
    if (this.#disposed) return;
    const source = record(message);
    const envelope = record(source?.event) ?? source;
    const kind = envelope?.type;
    if (kind === "resync") {
      const reason = parseRecoveryReason(envelope?.reason);
      if (!reason) {
        this.#requestResync("invalid_message");
        return;
      }
      if (reason === "entry_removed") {
        this.#options.onEvent({ type: "resync", reason });
        this.dispose();
        return;
      }
      this.#requestResync(reason);
      return;
    }
    // An active subscription may still deliver queued data while authorization
    // is blocked. Keep it fail-closed until the scheduled snapshot probe.
    if (this.#authorizationBlocked) {
      // Keep the stream fail-closed while retaining bounded invalidations for
      // replay after a fresh snapshot establishes a new cursor.
      if (kind === "invalidate") {
        const invalidation = parseInvalidation(envelope?.invalidation ?? envelope);
        if (invalidation) {
          this.#bufferInvalidation(invalidation);
        } else {
          this.#buffer = [];
          this.#bufferOverflowed = true;
        }
      }
      return;
    }
    if (kind === "pose") {
      // Poses are not sequenced: a malformed one is dropped, not resynced.
      let pose: PoseModel;
      try {
        pose = parsePose(envelope?.pose);
      } catch {
        return;
      }
      this.#options.onEvent({ type: "pose", pose });
      return;
    }
    const parsed = kind === "snapshot"
      ? parseSnapshot(envelope?.snapshot ?? envelope, this.#options.entryId)
      : kind === "invalidate" ? parseInvalidation(envelope?.invalidation ?? envelope) : null;
    if (!parsed) {
      this.#requestResync("invalid_message");
      return;
    }
    if (kind === "snapshot") {
      const snapshot = parsed as WorkspaceSnapshot;
      // During a snapshot read, the response—not a queued subscription
      // snapshot—is the authority point. Once established, only that same
      // epoch may advance the stream cursor; a new epoch requires a fresh read.
      if (this.#recovering) return;
      if (this.#epoch !== null && snapshot.epoch !== this.#epoch) {
        this.#requestResync("restart");
        return;
      }
      this.#acceptSnapshot(snapshot);
      return;
    }
    this.#acceptInvalidation(parsed as WorkspaceInvalidation);
  }

  #acceptSnapshot(snapshot: WorkspaceSnapshot): void {
    if (this.#epoch === snapshot.epoch && snapshot.sequence < this.#sequence) return;
    this.#epoch = snapshot.epoch;
    this.#sequence = snapshot.sequence;
    this.#pending.clear();
    this.#options.onEvent({ type: "snapshot", snapshot });
  }

  #acceptInitialSnapshot(snapshot: WorkspaceSnapshot): void {
    const buffered = this.#buffer;
    this.#buffer = [];
    this.#acceptSnapshot(snapshot);
    if (this.#disposed) return;
    let expected = snapshot.sequence + 1;
    for (const invalidation of buffered) {
      if (invalidation.epoch !== snapshot.epoch) continue;
      if (invalidation.sequence <= snapshot.sequence) continue;
      if (invalidation.sequence < expected) continue;
      if (invalidation.sequence !== expected) {
        this.#buffer = buffered.filter((item) => item.epoch === snapshot.epoch && item.sequence >= expected);
        this.#requestResync("gap");
        return;
      }
      this.#acceptInvalidation(invalidation);
      expected += 1;
    }
  }

  #acceptInvalidation(invalidation: WorkspaceInvalidation): void {
    if (this.#recovering) {
      this.#bufferInvalidation(invalidation);
      return;
    }
    if (this.#epoch === null) {
      this.#bufferInvalidation(invalidation);
      return;
    }
    if (this.#epoch !== invalidation.epoch) {
      this.#bufferInvalidation(invalidation);
      this.#requestResync("reconnect");
      return;
    }
    if (invalidation.sequence <= this.#sequence) return;
    if (invalidation.sequence !== this.#sequence + 1) {
      this.#bufferInvalidation(invalidation);
      this.#requestResync("gap");
      return;
    }
    this.#sequence = invalidation.sequence;
    for (const resource of invalidation.resources) this.#pending.set(resource, invalidation);
    if (this.#pending.size > this.#maxPending) {
      this.#pending.clear();
      this.#requestResync("overflow");
      return;
    }
    if (!this.#flushScheduled) {
      this.#flushScheduled = true;
      queueMicrotask(() => this.#flushInvalidations());
    }
  }

  #bufferInvalidation(invalidation: WorkspaceInvalidation): void {
    if (this.#buffer.length >= this.#maxPending) {
      this.#buffer = [];
      this.#bufferOverflowed = true;
      this.#requestResync("overflow");
    } else this.#buffer.push(invalidation);
  }

  #flushInvalidations(): void {
    this.#flushScheduled = false;
    if (this.#disposed || this.#authorizationBlocked || this.#pending.size === 0) {
      if (this.#authorizationBlocked) this.#pending.clear();
      return;
    }
    const entries = [...this.#pending.values()];
    this.#pending.clear();
    // Map.set preserves a resource's original insertion order when a later
    // invalidation overwrites its value. Pick the newest cursor explicitly;
    // the final map value can belong to an older sequence than an earlier
    // entry when resources overlap across coalesced updates.
    const latest = entries.reduce<WorkspaceInvalidation | null>(
      (current, entry) => !current || entry.sequence > current.sequence ? entry : current,
      null,
    );
    if (!latest) return;
    const resources = [...new Set(entries.flatMap((entry) => entry.resources))];
    this.#options.onEvent({ type: "invalidation", invalidation: { ...latest, resources } });
  }

  #requestResync(reason: WorkspaceResyncReason, immediate = false): void {
    if (this.#disposed) return;
    if (reason === "authorization") {
      this.#stopRecoveryForAuthorization();
      this.#options.onEvent({ type: "resync", reason });
      return;
    }
    if (this.#authorizationBlocked) return;
    this.#snapshotFrameAvailable = false;
    this.#setPosePushState("unavailable");
    this.#beginRecoveryEpisode(reason);
    if (!this.#resyncing) {
      this.#resyncing = true;
      this.#options.onEvent({ type: "resync", reason });
      queueMicrotask(() => { this.#resyncing = false; });
    }
    if (reason !== "entry_removed") {
      const forceImmediate = immediate && !this.#forcedRecoveryUsed;
      if (forceImmediate) {
        this.#forcedRecoveryUsed = true;
      }
      if (forceImmediate && this.#retryTimer !== null) {
        window.clearTimeout(this.#retryTimer);
        this.#retryTimer = null;
      }
      if (this.#acceptingSnapshot) {
        if (this.#resyncDuringSnapshot) {
          if (forceImmediate) this.#scheduleRecovery(0, true);
          return;
        }
        this.#resyncDuringSnapshot = true;
        this.#scheduleFailedRecovery(forceImmediate);
        return;
      }
      if (immediate && this.#recovering) {
        if (forceImmediate) this.#immediateRetryAfterRead = true;
        return;
      }
      const delay = this.#retryAttempt >= MAX_SNAPSHOT_RETRIES ? SNAPSHOT_RETRY_STEADY_INTERVAL_MS : 0;
      this.#scheduleRecovery(forceImmediate ? 0 : delay, forceImmediate);
    }
  }

  #scheduleRecovery(delay: number, immediate = false): void {
    if (this.#disposed) return;
    if (this.#retryTimer !== null) {
      if (!immediate) return;
      window.clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    if (this.#recovering) {
      this.#recoveryAfterRead = immediate
        ? delay
        : Math.max(this.#recoveryAfterRead ?? 0, delay);
      return;
    }
    this.#retryTimer = window.setTimeout(() => {
      this.#retryTimer = null;
      void this.#readSnapshot(true);
    }, delay);
  }

  #scheduleFailedRecovery(immediate = false): void {
    const delay = this.#retryAttempt >= MAX_SNAPSHOT_RETRIES
      ? SNAPSHOT_RETRY_STEADY_INTERVAL_MS
      : Math.min(SNAPSHOT_RETRY_BASE_MS * 2 ** this.#retryAttempt, SNAPSHOT_RETRY_MAX_MS);
    if (this.#retryAttempt < MAX_SNAPSHOT_RETRIES) this.#retryAttempt += 1;
    this.#scheduleRecovery(immediate ? 0 : delay, immediate);
  }

  async #readSnapshot(recovering: boolean, authorizationProbe = false): Promise<void> {
    if (this.#disposed || this.#recovering) return;
    if (recovering) this.#beginRecoveryEpisode(authorizationProbe ? "authorization" : "snapshot_required");
    const generation = this.#recoveryGeneration;
    this.#recovering = true;
    this.#authorizationProbeInFlight = authorizationProbe;
    try {
      // Recovery snapshots are taken under the existing live subscription;
      // initial startup deliberately snapshots first and then replays.
      if (recovering) await this.#ensureSubscription();
      if (this.#disposed || (this.#authorizationBlocked && !authorizationProbe) || generation !== this.#recoveryGeneration) return;
      // HA's promise interface cannot cancel a wire RPC. After a deadline,
      // keep its owner until it settles instead of accumulating more requests.
      if (this.#snapshotTask) throw new Error("workspace-snapshot-pending");
      const attempt: SnapshotAttempt = { startedAt: performance.now(), generation };
      this.#activeSnapshotAttempt = attempt;
      let attemptOutcome: BackendRequestOutcome = "completed";
      let value: unknown;
      try {
        let expired = false;
        const task = this.#connection.sendMessagePromise<unknown>({
          type: "matic_robot/workspace_snapshot",
          version: WORKSPACE_PROTOCOL_VERSION,
          entry_id: this.#options.entryId,
        } satisfies wire.WorkspaceSnapshotRequest);
        this.#snapshotTask = task;
        const release = (): void => { if (this.#snapshotTask === task) this.#snapshotTask = null; };
        void task.then(release, (error) => {
          if (expired && this.#snapshotTask === task) this.#lateAccessDenial(error, generation);
          release();
        });
        value = await this.#boundedRequest(task, () => { expired = true; });
      } catch (error) {
        attemptOutcome = requestOutcome(error);
        throw error;
      } finally {
        this.#finishSnapshotAttempt(attempt, attemptOutcome);
      }
      if (this.#disposed || (this.#authorizationBlocked && !authorizationProbe) || generation !== this.#recoveryGeneration) return;
      const snapshot = parseSnapshot(value, this.#options.entryId);
      if (!snapshot) throw new Error("invalid-workspace-snapshot");
      if (snapshot.status.reason === "authorization") {
        this.#stopRecoveryForAuthorization();
        this.#options.onEvent({ type: "snapshot", snapshot });
        return;
      }
      if (snapshot.status.state !== "ready" && snapshot.status.retryable) {
        throw new Error("workspace-snapshot-retryable");
      }
      if (authorizationProbe) {
        this.#authorizationBlocked = false;
        this.#authorizationProbePending = false;
        if (this.#retryTimer !== null) window.clearTimeout(this.#retryTimer);
        this.#retryTimer = null;
      }
      // The read has established a sequence point. Replay the bounded event
      // buffer through the normal sequence validator, not back into itself.
      this.#recovering = false;
      this.#acceptingSnapshot = true;
      this.#resyncDuringSnapshot = false;
      try {
        if (recovering) this.#acceptRecoveredSnapshot(snapshot);
        else this.#acceptInitialSnapshot(snapshot);
      } finally {
        this.#acceptingSnapshot = false;
      }
      this.#snapshotFrameAvailable = snapshot.status.state === "ready" && snapshot.payload.available
        && snapshot.payload.entry !== null && !this.#resyncDuringSnapshot;
      this.#setPosePushState(this.#snapshotFrameAvailable
        ? this.#subscriptionAcknowledged ? "usable" : "pending"
        : "unavailable");
      const replayNeedsResync = this.#resyncDuringSnapshot || this.#bufferOverflowed;
      if (!this.#resyncDuringSnapshot) {
        this.#retryAttempt = 0;
        this.#forcedRecoveryUsed = false;
        this.#immediateRetryAfterRead = false;
      } else if (this.#immediateRetryAfterRead) {
        this.#immediateRetryAfterRead = false;
        this.#scheduleRecovery(0, true);
      }
      if (!recovering && !this.#disposed) await this.#ensureSubscription();
      if (this.#bufferOverflowed) {
        this.#bufferOverflowed = false;
        this.#requestResync("overflow");
      }
      if (recovering && snapshot.status.state === "ready" && !replayNeedsResync
          && !this.#disposed && generation === this.#recoveryGeneration) {
        this.#finishRecoveryEpisode("completed");
      }
    } catch (error) {
      if (this.#disposed || (this.#authorizationBlocked && !authorizationProbe) || generation !== this.#recoveryGeneration) return;
      this.#snapshotFrameAvailable = false;
      this.#setPosePushState("unavailable");
      this.#report(error);
      if (isAccessDeniedError(error)) {
        this.#stopRecoveryForAuthorization();
        // An RPC denial is loss of HA access. Server authorization statuses
        // instead describe robot credentials inside an authorized HA session.
        this.#options.onEvent({ type: "resync", reason: "authorization", accessDenied: true });
      } else if (!authorizationProbe) {
        if (!recovering) this.#beginRecoveryEpisode("reconnect");
        const retryImmediately = this.#immediateRetryAfterRead;
        this.#immediateRetryAfterRead = false;
        this.#scheduleFailedRecovery(retryImmediately);
      }
    } finally {
      this.#recovering = false;
      this.#authorizationProbeInFlight = false;
      if (this.#authorizationProbePending) {
        this.#authorizationProbePending = false;
        this.#scheduleAuthorizationProbe(0);
      } else if (authorizationProbe && this.#authorizationBlocked) {
        this.#scheduleAuthorizationProbe(SNAPSHOT_RETRY_STEADY_INTERVAL_MS);
      }
      const nextDelay = this.#recoveryAfterRead;
      this.#recoveryAfterRead = null;
      if (nextDelay !== null) this.#scheduleRecovery(nextDelay);
    }
  }

  async #ensureSubscription(): Promise<void> {
    if (this.#disposed || this.#unsubscribe) return;
    if (this.#subscriptionWait) return this.#subscriptionWait;
    if (this.#subscriptionTask) throw new Error("workspace-subscription-pending");
    let retired = false;
    const generation = this.#recoveryGeneration;
    const task = (async () => {
      const unsubscribe = await this.#connection.subscribeMessage<unknown>(
        (message) => { if (!retired) this.#onMessage(message); },
        {
          type: "matic_robot/workspace_subscribe", version: WORKSPACE_PROTOCOL_VERSION, entry_id: this.#options.entryId, poses: true,
        } satisfies wire.WorkspaceSubscribeRequest,
      );
      if (this.#disposed || retired) {
        unsubscribe();
        return;
      }
      this.#subscriptionAcknowledged = true;
      if (this.#snapshotFrameAvailable) this.#setPosePushState("usable");
      this.#unsubscribe = unsubscribe;
    })();
    this.#subscriptionTask = task;
    const release = (): void => { if (this.#subscriptionTask === task) this.#subscriptionTask = null; };
    void task.then(release, (error) => {
      if (!retired && !this.#disposed) {
        this.#subscriptionAcknowledged = false;
        this.#setPosePushState("unavailable");
      }
      if (retired && this.#subscriptionTask === task) this.#lateAccessDenial(error, generation);
      release();
    });
    const wait = this.#boundedRequest(task, () => { retired = true; });
    this.#subscriptionWait = wait;
    try {
      await wait;
    } catch (error) {
      if (!this.#disposed) {
        this.#subscriptionAcknowledged = false;
        this.#setPosePushState("unavailable");
      }
      throw error;
    } finally {
      if (this.#subscriptionWait === wait) this.#subscriptionWait = null;
    }
  }

  #setPosePushState(state: WorkspacePosePushState): void {
    if (this.#posePushState === state) return;
    this.#posePushState = state;
    this.#stopPoseFallback();
    this.#syncPoseFallback();
  }

  #quietPoseNeedsRead(): boolean {
    const state = this.#options.poseFallback?.store.value;
    // SpatialPose owns the expiry. A quiet push does not break an otherwise
    // healthy subscription; read HA's cached position, not the robot.
    return Boolean(state && canShowPoseFrame(state) && state.resources.scene.value?.source === "live"
      && !state.comparisonActive && !state.map.exactPose
      && (state.activity === "cleaning" || state.activity === "returning"));
  }

  #syncPoseFallback(): void {
    const quiet = this.#posePushState === "usable";
    const needed = () => !this.#disposed && !this.#authorizationBlocked
      && (this.#posePushState === "unavailable"
        || (this.#posePushState === "usable" && this.#quietPoseNeedsRead()));
    if (!needed()) {
      this.#stopPoseFallback();
      return;
    }
    const generation = ++this.#poseFallbackGeneration;
    void import("./pose-fallback").then(({ PoseFallback, poseFallbackEligible }) => {
      const fallback = this.#options.poseFallback;
      const current = (): boolean => Boolean(fallback && needed() && poseFallbackEligible(
        this.#options.entryId, fallback.userKey, fallback.store, fallback.projection,
      ));
      if (this.#disposed || generation !== this.#poseFallbackGeneration || !fallback) return;
      if (!current()) {
        this.#stopPoseFallback();
        return;
      }
      if (this.#poseFallback) return;
      this.#poseFallback = new PoseFallback(this.#options.entryId, fallback.read,
        (pose) => fallback.receive(this.#options.entryId, pose), current, () => {
          this.#stopPoseFallback();
          fallback.denied();
        }, quiet ? 2_000 : undefined);
    }).catch(() => { /* The current subscription remains the position source. */ });
  }

  #stopPoseFallback(): void {
    this.#poseFallbackGeneration += 1;
    this.#poseFallback?.dispose();
    this.#poseFallback = null;
  }

  #boundedRequest<T>(request: Promise<T>, retire: () => void = () => {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        this.#requestWaits.delete(cancel);
        action();
      };
      const cancel = (): void => finish(() => {
        retire();
        reject(new DOMException("Aborted", "AbortError"));
      });
      const timer = window.setTimeout(() => finish(() => {
        retire();
        reject(new DOMException("Workspace request timed out", "TimeoutError"));
      }), REQUEST_TIMEOUT_MS);
      this.#requestWaits.add(cancel);
      void request.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
  }

  #lateAccessDenial(error: unknown, generation: number): void {
    if (this.#disposed || generation !== this.#recoveryGeneration || !isAccessDeniedError(error)) return;
    // A deadline retires the result's data authority, not a confirmed access
    // refusal from the still-owned wire. Replaced/disposed owners stay inert.
    this.#stopRecoveryForAuthorization();
    this.#options.onEvent({ type: "resync", reason: "authorization", accessDenied: true });
  }

  #acceptRecoveredSnapshot(snapshot: WorkspaceSnapshot): void {
    const buffered = this.#buffer;
    this.#buffer = [];
    if (this.#epoch === snapshot.epoch && snapshot.sequence < this.#sequence) {
      this.#buffer = buffered;
      this.#requestResync("snapshot_required");
      return;
    }
    this.#acceptSnapshot(snapshot);
    if (this.#disposed) return;
    let expected = snapshot.sequence + 1;
    for (const invalidation of buffered) {
      if (invalidation.epoch !== snapshot.epoch) continue;
      if (invalidation.sequence <= snapshot.sequence) continue;
      if (invalidation.sequence < expected) continue;
      if (invalidation.sequence !== expected) {
        this.#buffer = buffered.filter((item) => item.sequence >= expected);
        this.#requestResync("gap");
        return;
      }
      this.#acceptInvalidation(invalidation);
      expected += 1;
    }
  }

  #beginRecoveryEpisode(reason: WorkspaceResyncReason): void {
    if (this.#recoveryEpisodeReason !== null || this.#disposed) return;
    this.#recoveryEpisodeReason = reason;
    this.#recoveryEpisodeStartedAt = performance.now();
  }

  #finishRecoveryEpisode(outcome: BackendRequestOutcome): void {
    const reason = this.#recoveryEpisodeReason;
    const startedAt = this.#recoveryEpisodeStartedAt;
    this.#recoveryEpisodeReason = null;
    this.#recoveryEpisodeStartedAt = null;
    if (reason === null || startedAt === null || this.#disposed) return;
    this.#recoveryEpisodes[reason].record(outcome, performance.now() - startedAt);
  }

  #finishSnapshotAttempt(attempt: SnapshotAttempt, outcome: BackendRequestOutcome): void {
    if (this.#activeSnapshotAttempt !== attempt || this.#disposed
        || attempt.generation !== this.#recoveryGeneration) return;
    this.#activeSnapshotAttempt = null;
    this.#snapshotAttempts.record(outcome, performance.now() - attempt.startedAt);
  }

  #abortSnapshotAttempt(): void {
    const attempt = this.#activeSnapshotAttempt;
    if (attempt === null) return;
    this.#activeSnapshotAttempt = null;
    if (!this.#disposed && attempt.generation === this.#recoveryGeneration) {
      this.#snapshotAttempts.record("aborted", performance.now() - attempt.startedAt);
    }
  }

  #stopRecoveryForAuthorization(): void {
    // Keep authorization failures fail-closed, but probe slowly so a robot
    // reauthentication can restore the stream without an HA reconnect.
    this.#abortSnapshotAttempt();
    this.#finishRecoveryEpisode("failed");
    this.#recoveryGeneration += 1;
    if (!this.#authorizationBlocked) {
      this.#authorizationBlocked = true;
      if (this.#retryTimer !== null) window.clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
      this.#authorizationProbePending = false;
    }
    this.#pending.clear();
    this.#buffer = [];
    this.#bufferOverflowed = false;
    this.#recoveryAfterRead = null;
    this.#retryAttempt = 0;
    this.#forcedRecoveryUsed = false;
    this.#immediateRetryAfterRead = false;
    if (!this.#authorizationProbeInFlight) this.#scheduleAuthorizationProbe(SNAPSHOT_RETRY_STEADY_INTERVAL_MS);
  }

  #scheduleAuthorizationProbe(delay: number): void {
    if (this.#disposed || this.#retryTimer !== null || this.#authorizationProbePending) return;
    this.#retryTimer = window.setTimeout(() => {
      this.#retryTimer = null;
      if (this.#disposed) return;
      if (this.#recovering) {
        this.#authorizationProbePending = true;
        return;
      }
      void this.#readSnapshot(true, true);
    }, delay);
  }

  #report(error: unknown): void {
    this.#options.onError?.(error instanceof Error ? error : new Error("Workspace transport failed"));
  }
}
