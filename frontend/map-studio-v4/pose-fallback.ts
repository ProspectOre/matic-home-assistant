import type { PoseModel } from "./backend-contracts";
import { parsePose } from "./pose-contract";
import { isAccessDeniedError } from "./backend";
import type { HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";

const POLL_INTERVAL_MS = 1_000;
const NOT_FOUND_BACKOFF_MS = 30_000;

export async function requestPose(entryId: string, signal: AbortSignal | undefined,
  read: (path: string, signal?: AbortSignal) => Promise<unknown>): Promise<PoseModel> {
  const value = await read(`/api/matic_robot/slam_pose/${encodeURIComponent(entryId)}`, signal);
  return parsePose(value);
}

/** Reads HA’s latest position when push is unavailable or has fallen quiet. */
export class PoseFallback {
  readonly #entryId: string;
  readonly #read: (entryId: string, signal: AbortSignal) => Promise<PoseModel>;
  readonly #receive: (pose: PoseModel) => void;
  readonly #current: () => boolean;
  readonly #denied: () => void;
  readonly #interval: number;
  #timer: number | null = null;
  #controller: AbortController | null = null;
  #notFoundUntil = 0;
  #disposed = false;

  constructor(
    entryId: string,
    read: (entryId: string, signal: AbortSignal) => Promise<PoseModel>,
    receive: (pose: PoseModel) => void,
    current: () => boolean,
    denied: () => void,
    interval = POLL_INTERVAL_MS,
  ) {
    this.#entryId = entryId;
    this.#read = read;
    this.#receive = receive;
    this.#current = current;
    this.#denied = denied;
    this.#interval = interval;
    this.#schedule(interval);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#timer !== null) window.clearTimeout(this.#timer);
    this.#timer = null;
    this.#controller?.abort();
    this.#controller = null;
  }

  #schedule(delay: number): void {
    if (this.#disposed || this.#timer !== null || this.#controller !== null) return;
    this.#timer = window.setTimeout(() => {
      this.#timer = null;
      void this.#poll();
    }, delay);
  }

  async #poll(): Promise<void> {
    if (this.#disposed || !this.#current()) return;
    const backoff = this.#notFoundUntil - performance.now();
    if (backoff > 0) {
      this.#schedule(backoff);
      return;
    }
    const controller = new AbortController();
    this.#controller = controller;
    const startedAt = performance.now();
    try {
      const pose = await this.#read(this.#entryId, controller.signal);
      if (!controller.signal.aborted && !this.#disposed && this.#current()) {
        const transitSeconds = Math.max(0, performance.now() - startedAt) / 1_000;
        this.#receive(pose.ageSeconds === null ? pose : { ...pose, ageSeconds: pose.ageSeconds + transitSeconds });
      }
    } catch (error) {
      if (!controller.signal.aborted && this.#current() && isAccessDeniedError(error)) {
        this.#denied();
        this.dispose();
        return;
      }
      if (!controller.signal.aborted && typeof error === "object" && error !== null
        && "status" in error && (error as { status?: unknown }).status === 404) {
        this.#notFoundUntil = performance.now() + NOT_FOUND_BACKOFF_MS;
      }
    } finally {
      if (this.#controller === controller) this.#controller = null;
      if (!controller.signal.aborted && !this.#disposed && this.#current()) {
        this.#schedule(Math.max(this.#interval, this.#notFoundUntil - performance.now()));
      }
    }
  }
}

export interface PoseFallbackOptions {
  readonly entryId: string;
  readonly userKey: string;
  readonly read: (entryId: string, signal: AbortSignal) => Promise<PoseModel>;
  readonly receive: (entryId: string, pose: PoseModel) => void;
  readonly store: WorkspaceStore;
  readonly projection: () => HassProjection | null;
  readonly denied: () => void;
  readonly allowed?: () => boolean;
}

interface OwnerState {
  readonly key: string;
  fallback: PoseFallback | null;
}

const owners = new WeakMap<object, OwnerState>();

export const poseFallbackEligible = (entryId: string, userKey: string, store: WorkspaceStore,
  getProjection: () => HassProjection | null): boolean => {
  const projection = getProjection();
  const state = store.value;
  return Boolean(projection?.host.administrator && projection.host.connected && projection.host.robotConnected && projection.vacuumEntityId
    && projection.entryKey === entryId && projection.userKey === userKey
    && state.pageActive && state.dataMode === "live" && state.selection.floorId === "current"
    && state.resources.entry?.entryId === entryId
    && state.resources.catalog.value?.some((entry) => entry.entryId === entryId));
};

/** Reconciles the fallback when no workspace transport API exists. */
export function syncNoTransportPoseFallback(owner: object, options: PoseFallbackOptions): () => void {
  if (options.allowed?.() === false) return () => {};
  const current = (): boolean => poseFallbackEligible(options.entryId, options.userKey, options.store, options.projection)
    && options.allowed?.() !== false;
  if (!current()) {
    stopPoseFallback(owner);
    return () => {};
  }
  const key = `${options.entryId}|${options.userKey}`;
  if (owners.get(owner)?.key === key) return () => stopPoseFallback(owner);
  stopPoseFallback(owner);
  const state: OwnerState = { key, fallback: null };
  owners.set(owner, state);
  state.fallback = new PoseFallback(options.entryId, options.read,
    (pose) => options.receive(options.entryId, pose),
    () => owners.get(owner) === state && current(), () => {
      options.denied();
      state.fallback?.dispose();
    });
  return () => stopPoseFallback(owner);
}

/** Stops only the fallback owned by this synchronizer. */
export function stopPoseFallback(owner: object): void {
  owners.get(owner)?.fallback?.dispose();
  owners.delete(owner);
}
