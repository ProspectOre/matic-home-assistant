import { entryCoherenceIdentity, type MapEntry, type PoseModel } from "./backend-contracts";
import { type ResourceStamp, type HassProjection } from "./contracts";
import {
  CoherenceMachine,
  type WorkspaceStore,
} from "./state";
import type {
  WorkspaceTransport,
  WorkspaceConnection,
} from "./workspace-transport";
import { scheduleAfterMapAdmission } from "./map-admission-gate";

type ApplyCatalogProjection = import("./workspace-snapshot-projection").ApplyCatalogProjection;
type WorkspaceFence = import("./workspace-snapshot-projection").WorkspaceFence;
type AcceptWorkspaceInvalidation = typeof import("./workspace-snapshot-projection").acceptWorkspaceInvalidation;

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

/** Owns the workspace stream and its monotonic admission fence. */
export class WorkspaceSynchronizer {
  readonly #store: WorkspaceStore;
  readonly #coherence: CoherenceMachine;
  readonly #connection: WorkspaceConnection | null;
  readonly #callbacks: WorkspaceSynchronizationCallbacks;
  #transport: WorkspaceTransport | null = null;
  #transportEntry: string | null = null;
  #transportUser: string | null = null;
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
  #fence: WorkspaceFence | null = null;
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
    return this.#transport?.diagnostics() ?? null;
  }

  get pushReady(): boolean {
    return !!(this.#fence && this.#transport?.subscribed && this.#store.value.resources.scene.value?.manifest);
  }

  sync(projection: HassProjection): boolean {
    if (this.#disposed) return false;
    const robotWasConnected = this.#callbacks.projection()?.host.robotConnected ?? null;
    const previousTransport = this.#transport;
    this.#syncWorkspaceTransport(projection);
    const robotReconnected = robotWasConnected === false && projection.host.robotConnected;
    if (robotReconnected && previousTransport === this.#transport) {
      if (this.#transport) this.#transport.notifyReconnect();
      else this.retry();
    }
    return robotReconnected;
  }

  pause(): void {
    this.#disposeTransport();
  }

  retry(): void {
    if (this.#disposed || this.#transport || this.#loading?.pending) return;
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
      if (this.#transport || this.#loading?.pending || this.#activationGate) this.#disposeTransport();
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
    if (this.#transport && this.#transportEntry === entryId && this.#transportUser === userKey) {
      this.#transport.refreshPoseFallback();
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
    void Promise.all([transport, import("./workspace-snapshot-projection")]).then(([{ WorkspaceTransport }, {
      applyCatalogProjection, acceptWorkspaceInvalidation,
    }]) => {
      const current = this.#callbacks.projection();
      if (this.#disposed || activation !== this.#activation) return;
      if (!current || current.entryKey !== entryId || current.userKey !== userKey || !this.#enabled(current)) {
        this.#disposeTransport();
        return;
      }
      this.#loading = null;
      this.#startTransport(WorkspaceTransport, applyCatalogProjection, acceptWorkspaceInvalidation, entryId, userKey);
    }).catch(() => {
      if (activation === this.#activation) loading.pending = false;
    });
  }

  #startTransport(Transport: typeof WorkspaceTransport, applyCatalogProjection: ApplyCatalogProjection,
    acceptWorkspaceInvalidation: AcceptWorkspaceInvalidation, entryId: string, userKey: string): void {
    const transport = new Transport(this.#connection!, {
      entryId,
      ...(this.#callbacks.readPose ? { poseFallback: {
        read: this.#callbacks.readPose,
        receive: this.#callbacks.receivePose,
        store: this.#store,
        projection: this.#callbacks.projection,
        userKey,
        denied: this.#callbacks.accessDenied,
      } } : {}),
      onEvent: (event) => {
        // A disposed subscription can still have a queued callback. Its entry
        // scope must match both the active projection and current transport.
        if (this.#disposed || !this.#store.value.pageActive || this.#transport !== transport
          || this.#transportEntry !== entryId
          || this.#callbacks.projection()?.entryKey !== entryId
          || this.#callbacks.projection()?.userKey !== userKey) return;
        if (event.type === "pose") {
          this.#callbacks.receivePose(entryId, event.pose);
          return;
        }
        if (event.type === "resync" && event.reason === "entry_removed") {
          const removed = {
            entryId,
            userKey,
            catalogRequestGeneration: this.#callbacks.catalogRequestGeneration(),
            refreshPending: true,
          };
          this.#removedEntry = removed;
          transport.dispose();
          if (this.#transport === transport) {
            this.#transport = null;
            this.#transportEntry = null;
            this.#fence = null;
          }
          // Retire the admitted projection as well as the subscription. Until
          // the catalog confirms removal, a later host update could otherwise
          // reopen the stream from a stale catalog row.
          void Promise.resolve(this.#callbacks.refreshSpatialBoundary(
            entryId, ["plans", "areas", "history"],
          )).then(() => {
            if (this.#removedEntry !== removed) return;
            const catalog = this.#store.value.resources.catalog;
            removed.refreshPending = false;
            if ((catalog.status === "ready" || catalog.status === "empty")
              && this.#callbacks.catalogSuccessfulGeneration() > removed.catalogRequestGeneration) {
              // refreshBoundary waits through any forced successor queued
              // behind a request that was already running at removal time.
              this.#removedEntry = null;
              const current = this.#callbacks.projection();
              if (current) this.#syncWorkspaceTransport(current);
            } else {
              // A failed or skipped forced refresh keeps the entry retired.
              // Only a request that started after this event can release it.
            }
          });
          return;
        }
        if (event.type === "snapshot") {
          const { snapshot } = event;
          const entry = this.#store.value.resources.entry;
          const projectedEntry = snapshot.payload.entry;
          if (snapshot.entry_id !== entryId
            || snapshot.identity.entry_id !== entryId) return;
          if (projectedEntry && (projectedEntry.entryId !== entryId
            || snapshot.identity.floor_verified
              !== (projectedEntry.mapFloorCoherent && projectedEntry.mapSessionVerified))) {
            transport.requestResync("invalid_message");
            return;
          }
          const floorVerificationLost = !projectedEntry && entry?.entryId === entryId
            && snapshot.identity.floor_verified
              !== (entry.mapFloorCoherent && entry.mapSessionVerified);
          if (snapshot.status.reason === "authorization") {
            this.#fence = null;
            this.#callbacks.refreshSpatialBoundary(entryId, ["plans", "areas", "history"]);
            return;
          }
          const previous = this.#fence;
          let changedResources: string[] = [];
          const epochChanged = previous !== null && previous.epoch !== snapshot.epoch;
          if (previous && previous.epoch === snapshot.epoch) {
            const resourceNames = new Set([...Object.keys(previous.revisions), ...Object.keys(snapshot.revisions)]);
            const regressed = [...resourceNames].some((resource) =>
              (snapshot.revisions[resource] ?? -1) < (previous.revisions[resource] ?? -1));
            if (snapshot.coherence_generation < previous.coherenceGeneration
              || (snapshot.coherence_generation === previous.coherenceGeneration && regressed)) {
              transport.requestResync("restart");
              return;
            }
            changedResources = [...resourceNames].filter((resource) =>
              (snapshot.revisions[resource] ?? -1) > (previous.revisions[resource] ?? -1));
          }
          if (epochChanged) changedResources = ["plans", "areas", "history"];
          const spatialFenceChanged = previous !== null
            && (previous.epoch !== snapshot.epoch
              || previous.coherenceGeneration !== snapshot.coherence_generation);
          const projectionIdentityChanged = Boolean(entry && projectedEntry
            && entry.entryId === entryId
            && entryCoherenceIdentity(entry) !== entryCoherenceIdentity(projectedEntry));
          this.#fence = { entryId: snapshot.entry_id, epoch: snapshot.epoch,
            sequence: snapshot.sequence, coherenceGeneration: snapshot.coherence_generation,
            revisions: snapshot.revisions };
          if (floorVerificationLost) {
            // An unreachable robot can produce an empty, unverified snapshot
            // while the REST-backed projection still contains the last good
            // floor. Treat that snapshot as a lost proof: close live controls
            // and revalidate the catalog before trusting the retained scene.
            this.#callbacks.refreshSpatialBoundary(entryId, ["plans", "areas", "history"]);
            return;
          }
          if (spatialFenceChanged || projectionIdentityChanged) {
            this.#callbacks.refreshSpatialBoundary(entryId, changedResources);
            return;
          }
          const projectionApplied = projectedEntry !== null
            && entry?.entryId === entryId
            && applyCatalogProjection(this.#store, projectedEntry, this.#callbacks.spatialRecoveryBlocks,
              this.#callbacks.projection, (projection) => this.#syncWorkspaceTransport(projection));
          // Every snapshot, first or after a resubscribe, carries the current
          // scene revision; a map that moved while unsubscribed is read now.
          const sceneRevision = snapshot.revisions.scene;
          if (sceneRevision !== undefined) this.#callbacks.sceneRevision(entryId, sceneRevision);
          if (previous && changedResources.length) {
            if (snapshot.sequence <= previous.sequence) {
              transport.requestResync("invalid_message");
              return;
            }
            this.#fence = previous;
            acceptWorkspaceInvalidation({
              epoch: snapshot.epoch,
              sequence: snapshot.sequence,
              coherence_generation: snapshot.coherence_generation,
              revisions: snapshot.revisions,
              resources: changedResources,
            }, entryId, transport, this.#fence, (fence) => { this.#fence = fence; },
            () => this.#transport, this.#store,
            this.#coherence, this.#callbacks, projectionApplied);
          }
          return;
        }
        if (event.type === "resync") {
          this.#fence = null;
          if (event.accessDenied) {
            this.#callbacks.accessDenied();
            return;
          }
          // Authorization loss revokes the retained floor proof immediately,
          // just like an authorization snapshot. A restart or sequence gap
          // likewise requires fresh REST-backed workspace projections.
          this.#callbacks.refreshSpatialBoundary(entryId, ["plans", "areas", "history"]);
          return;
        }
        acceptWorkspaceInvalidation(event.invalidation, entryId, transport, this.#fence,
          (fence) => { this.#fence = fence; }, () => this.#transport, this.#store,
          this.#coherence, this.#callbacks);
      },
    });
    this.#transport = transport;
    this.#transportEntry = entryId;
    this.#transportUser = userKey;
    void transport.start();
  }

  #disposeTransport(): void {
    this.#stopPoseFallback();
    this.#activation += 1;
    this.#clearActivationGate();
    this.#loading = null;
    this.#transport?.dispose();
    this.#transport = null;
    this.#transportEntry = null;
    this.#transportUser = null;
    this.#fence = null;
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
