import type { MapEntry, PoseModel } from "./backend-contracts";
import type { ResourceStamp, HassProjection } from "./contracts";
import type { CoherenceMachine, WorkspaceStore } from "./state";
import type { WorkspaceConnection } from "./workspace-transport";
import type { WorkspaceStream } from "./workspace-snapshot-projection";
import { scheduleAfterMapAdmission } from "./map-admission-gate";

export interface WorkspaceSynchronizationCallbacks {
  readonly projection: () => HassProjection | null;
  readonly accessDenied: () => void;
  readonly refreshSpatialBoundary: (entryId: string, invalidated?: readonly string[]) => void | Promise<void>;
  readonly catalogRequestGeneration: () => number;
  readonly catalogSuccessfulGeneration: () => number;
  readonly loadResources: (
    entry: MapEntry,
    stamp: ResourceStamp,
    resources: ReadonlySet<string>,
    refreshCatalogProjection?: boolean,
  ) => void;
  readonly spatialRecoveryBlocks: (entry: MapEntry) => boolean;
  readonly receivePose: (entryId: string, pose: PoseModel) => void;
  /** The server has this revision of the entry's live scene. */
  readonly sceneRevision: (entryId: string, revision: number) => void;
  readonly loadTransport?: () => Promise<typeof import("./workspace-transport")>;
  readonly readPose?: (entryId: string, signal: AbortSignal) => Promise<PoseModel>;
}

/** Owns the active subscription, its admission after first paint and recovery. */
export class WorkspaceSynchronizer {
  readonly #store: WorkspaceStore;
  readonly #coherence: CoherenceMachine;
  readonly #connection: WorkspaceConnection | null;
  readonly #callbacks: WorkspaceSynchronizationCallbacks;
  #stream: WorkspaceStream | null = null;
  #activation = 0;
  #loading: { entryId: string; userKey: string; pending: boolean } | null = null;
  #activationGate: { entryId: string; userKey: string } | null = null;
  #cancelActivationGate: (() => void) | null = null;
  #removedEntry: {
    entryId: string;
    userKey: string;
    catalogRequestGeneration: number;
    refreshPending: boolean;
  } | null = null;
  #untransportedFallbackStop: (() => void) | null = null;
  #disposed = false;

  constructor(
    store: WorkspaceStore,
    coherence: CoherenceMachine,
    connection: WorkspaceConnection | null,
    callbacks: WorkspaceSynchronizationCallbacks,
  ) {
    this.#store = store;
    this.#coherence = coherence;
    this.#connection = connection;
    this.#callbacks = callbacks;
  }

  get diagnostics() {
    return this.#stream?.transport.diagnostics() ?? null;
  }

  get pushReady(): boolean {
    return !!(this.#stream?.admitted && this.#stream.transport.subscribed && this.#store.value.resources.scene.value?.manifest);
  }

  sync(projection: HassProjection): boolean {
    if (this.#disposed) return false;
    const robotWasConnected = this.#callbacks.projection()?.host.robotConnected ?? null;
    const previous = this.#stream;
    this.#syncWorkspaceTransport(projection);
    const robotReconnected = robotWasConnected === false && projection.host.robotConnected;
    if (robotReconnected && previous === this.#stream) {
      if (this.#stream) this.#stream.transport.notifyReconnect();
      else this.retry();
    }
    return robotReconnected;
  }

  pause(): void {
    this.#disposeTransport();
  }

  retry(): void {
    if (this.#disposed || this.#stream || this.#loading?.pending) return;
    this.#disposeTransport();
    const projection = this.#callbacks.projection();
    if (projection) this.#syncWorkspaceTransport(projection);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeTransport();
  }

  #enabled(projection: HassProjection): boolean {
    const entryId = projection.entryKey;
    const state = this.#store.value;
    // Live synchronization stays scoped to the catalog row and admitted entry.
    return Boolean(projection.host.administrator
      && projection.host.connected && projection.vacuumEntityId && entryId && state.pageActive
      && state.resources.entry?.entryId === entryId
      && state.resources.catalog.value?.some((entry) => entry.entryId === entryId));
  }

  #syncWorkspaceTransport(projection: HassProjection): void {
    if (this.#disposed) return;
    const entryId = projection.entryKey;
    const userKey = projection.userKey;
    const removed = this.#removedEntry;
    if (removed && (removed.entryId !== entryId || removed.userKey !== userKey)) {
      this.#removedEntry = null;
    } else if (removed) {
      const catalog = this.#store.value.resources.catalog;
      if (!removed.refreshPending
        && (catalog.status === "ready" || catalog.status === "empty")
        && this.#callbacks.catalogSuccessfulGeneration() > removed.catalogRequestGeneration) {
        this.#removedEntry = null;
      } else {
        this.#disposeTransport();
        return;
      }
    }
    if (!this.#enabled(projection)) {
      this.#disposeTransport();
      return;
    }
    const admittedEntryId = entryId!;
    if (!this.#connection) {
      if (this.#stream || this.#loading?.pending || this.#activationGate) this.#disposeTransport();
      const readPose = this.#callbacks.readPose;
      if (!readPose) {
        this.#stopPoseFallback();
        return;
      }
      const generation = this.#activation;
      void import("./pose-fallback").then(({ syncNoTransportPoseFallback }) => {
        const stop = syncNoTransportPoseFallback(this, {
          entryId: admittedEntryId, userKey, store: this.#store,
          projection: this.#callbacks.projection, read: readPose,
          receive: this.#callbacks.receivePose, denied: this.#callbacks.accessDenied,
          allowed: () => {
            const current = this.#callbacks.projection();
            return !this.#disposed && generation === this.#activation
              && current?.entryKey === admittedEntryId && current.userKey === userKey && this.#enabled(current);
          },
        });
        if (generation === this.#activation) this.#untransportedFallbackStop = stop;
        else stop();
      }).catch(() => {});
      return;
    }
    if (this.#stream?.entryId === admittedEntryId && this.#stream.userKey === userKey) {
      this.#stream.transport.refreshPoseFallback();
      return;
    }
    if (this.#loading?.entryId === entryId && this.#loading.userKey === userKey) return;
    if (this.#activationGate?.entryId === admittedEntryId && this.#activationGate.userKey === userKey) {
      return;
    }
    this.#disposeTransport();
    this.#activationGate = { entryId: admittedEntryId, userKey };
    this.#cancelActivationGate = scheduleAfterMapAdmission(
      this.#store,
      (state) => {
        const current = this.#callbacks.projection();
        return !this.#disposed && state.pageActive && current?.entryKey === admittedEntryId
          && current.userKey === userKey && this.#enabled(current);
      },
      () => {
        this.#cancelActivationGate = null;
        this.#activateTransport(admittedEntryId, userKey);
      },
    );
  }

  #activateTransport(entryId: string, userKey: string): void {
    if (this.#activationGate?.entryId !== entryId || this.#activationGate.userKey !== userKey) return;
    this.#clearActivationGate();
    const current = this.#callbacks.projection();
    if (this.#disposed || !current || current.entryKey !== entryId
      || current.userKey !== userKey || !this.#enabled(current)) return;
    const activation = this.#activation;
    const loading = { entryId, userKey, pending: true };
    this.#loading = loading;
    // Polling remains active while the transport module loads; a failed module
    // leaves it active until a retry or lifecycle change.
    const transport = this.#callbacks.loadTransport?.() ?? import("./workspace-transport");
    void Promise.all([transport, import("./workspace-snapshot-projection")]).then(([{ WorkspaceTransport }, { createStream }]) => {
      const current = this.#callbacks.projection();
      if (this.#disposed || activation !== this.#activation) return;
      if (!current || current.entryKey !== entryId || current.userKey !== userKey || !this.#enabled(current)) {
        this.#disposeTransport();
        return;
      }
      const stream = createStream(WorkspaceTransport, this.#connection!, entryId, userKey, {
        store: this.#store, coherence: this.#coherence, callbacks: this.#callbacks,
        current: () => this.#stream,
        sync: (projection) => this.#syncWorkspaceTransport(projection),
        removed: () => void this.#retireEntry(entryId, userKey),
      });
      this.#loading = null;
      this.#stream = stream;
      void stream.transport.start();
    }).catch(() => {
      if (activation === this.#activation) loading.pending = false;
    });
  }

  // Only a catalog read started after removal may re-admit this entry.
  // Keep the marker across a failed refresh, but let a later poll clear it.
  async #retireEntry(entryId: string, userKey: string): Promise<void> {
    const removed = { entryId, userKey, catalogRequestGeneration: this.#callbacks.catalogRequestGeneration(), refreshPending: true };
    this.#removedEntry = removed;
    this.#disposeTransport();
    try {
      await this.#callbacks.refreshSpatialBoundary(entryId, ["plans", "areas", "history"]);
    } catch {
      // The ordinary poll will retry. The catalog generation is still checked below.
    }
    if (this.#disposed || this.#removedEntry !== removed) return;
    removed.refreshPending = false;
    const current = this.#callbacks.projection();
    if (current) this.#syncWorkspaceTransport(current);
  }

  #disposeTransport(): void {
    this.#stopPoseFallback();
    this.#clearActivationGate();
    this.#loading = null;
    const stream = this.#stream;
    this.#stream = null;
    stream?.transport.dispose();
  }

  #stopPoseFallback(): void {
    this.#activation += 1;
    this.#untransportedFallbackStop?.();
    this.#untransportedFallbackStop = null;
  }

  #clearActivationGate(): void {
    this.#activationGate = null;
    this.#cancelActivationGate?.();
    this.#cancelActivationGate = null;
  }
}
