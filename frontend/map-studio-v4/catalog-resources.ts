import type { HassProjection } from "./contracts";
import { entryCoherenceIdentity, entryManagedLock, type MapEntry } from "./backend-contracts";
import { BackendError, type MaticBackend } from "./backend";
import { type WorkspaceStore, needsPlanCatalog } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { resource, isAbort, problemCode } from "./shared-primitives";
import type { CatalogRecoveryLease } from "./catalog-recovery-lease";

interface CatalogResourceCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
  readonly projection: () => HassProjection | null;
  readonly recoveryPending: (entry: MapEntry) => boolean;
  readonly ownsLiveScene: (entry: MapEntry) => boolean;
  readonly sceneRevision: (entryId: string, revision: number) => void;
  readonly admitSpatial: (entry: MapEntry, previous: MapEntry | null, force: boolean, preserve: boolean, recovering: boolean) => void;
  readonly syncWorkspace: () => void;
  readonly clearPrivate: (problem: string, entryId: string | null) => void;
  readonly loadPlans: (options: { inPlace: boolean }) => void;
  readonly canReducePolling: () => boolean;
}

/** Owns catalog request admission, coalescing and polling; the saved plans and areas are plans-effects.ts. */
export class CatalogResources {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #requests: ResourceRequests;
  readonly #callbacks: CatalogResourceCallbacks;
  #catalogTimer: number | null = null;
  #catalogLoading = false;
  #catalogForceInFlight = false;
  #catalogRequestGeneration = 0;
  #catalogSuccessfulGeneration = 0;
  #queued: { preserveGeneration: boolean; recovery: CatalogRecoveryLease | null } | null = null;
  #catalogSettled: Promise<void> = Promise.resolve();
  #pushReconciliationTicks = 0;
  #hostReturned = false;

  constructor(store: WorkspaceStore, backend: MaticBackend, requests: ResourceRequests, callbacks: CatalogResourceCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#callbacks = callbacks;
  }

  get catalogRequestGeneration(): number { return this.#catalogRequestGeneration; }
  get catalogSuccessfulGeneration(): number { return this.#catalogSuccessfulGeneration; }

  hostReturned(): void { this.#hostReturned = true; }

  cancelQueued(): void {
    this.#queued = null;
  }

  ownerChanged(): void {
    if (!this.#catalogLoading) return;
    this.#queued = { preserveGeneration: false, recovery: null };
  }

  cancelRecovery(lease: CatalogRecoveryLease): void {
    if (this.#queued?.recovery === lease) this.cancelQueued();
  }

  startPolling(): void {
    if (!this.#callbacks.pageActive() || this.#catalogTimer !== null) return;
    this.#catalogTimer = window.setInterval(() => {
      if (++this.#pushReconciliationTicks < (this.#callbacks.canReducePolling() ? 6 : 1)) return;
      this.#pushReconciliationTicks = 0;
      void this.refreshCatalog();
      if (needsPlanCatalog(this.#store.value)) this.#callbacks.loadPlans({ inPlace: true });
    }, 5_000);
  }

  stopPolling(): void {
    if (this.#catalogTimer !== null) window.clearInterval(this.#catalogTimer);
    this.#catalogTimer = null;
  }

  async refreshCatalog(
    force = false,
    queueForcedFollowup = false,
    preserveGeneration = false,
    spatialRecoveryOwner: CatalogRecoveryLease | null = null,
  ): Promise<void> {
    const projection = this.#callbacks.projection();
    if (this.#callbacks.disposed() || !this.#callbacks.pageActive()
      || !projection?.host.administrator
      || !projection.host.connected
      || projection.host.robotCount === 0
      || (spatialRecoveryOwner && (!projection.host.robotConnected
        || !spatialRecoveryOwner.isCurrent()))) return;
    if (this.#catalogLoading) {
      if (force && (!this.#catalogForceInFlight || queueForcedFollowup || spatialRecoveryOwner)) {
        // One successor carries the strongest invalidation and its recovery
        // lease. Only a non-forced predecessor is cancelled immediately.
        this.#queued = {
          preserveGeneration: this.#queued ? this.#queued.preserveGeneration && preserveGeneration : preserveGeneration,
          recovery: spatialRecoveryOwner ?? this.#queued?.recovery ?? null,
        };
        if (!this.#catalogForceInFlight) this.#requests.current("catalog")?.abort();
      }
      return this.#catalogSettled;
    }
    this.#catalogLoading = true;
    this.#catalogForceInFlight = force;
    const requestGeneration = ++this.#catalogRequestGeneration;
    let settleCatalog!: () => void;
    this.#catalogSettled = new Promise<void>((resolve) => { settleCatalog = resolve; });
    const controller = this.#requests.begin("catalog");
    if (spatialRecoveryOwner) spatialRecoveryOwner.bind(controller);
    const previous = this.#store.value.resources.catalog.value;
    this.#store.dispatch({
      type: "result",
      resources: {
        catalog: resource("loading", previous),
      },
    });
    try {
      const entries = await this.#backend.catalog(controller.signal);
      if (controller.signal.aborted || this.#callbacks.disposed()) return;
      if (spatialRecoveryOwner && !spatialRecoveryOwner.isCurrent()) return;
      this.#catalogSuccessfulGeneration = requestGeneration;
      this.#hostReturned = false;
      const requestedEntryId = this.#callbacks.projection()?.entryKey;
      let selected = requestedEntryId
        ? entries.find((entry) => entry.entryId === requestedEntryId) ?? null
        : entries[0] ?? null;
      const currentEntry = this.#store.value.resources.entry;
      const sameIdentity = Boolean(selected && currentEntry
        && entryCoherenceIdentity(selected) === entryCoherenceIdentity(currentEntry));
      if (selected && this.#callbacks.recoveryPending(selected)
        && (!spatialRecoveryOwner || !spatialRecoveryOwner.isCurrent())) {
        // A fresh catalog may refresh the robot's work and the entry list while a
        // spatial read is cooling down, but it cannot restart the same frame.
        this.#store.dispatch({
          type: "result",
          managedLock: entryManagedLock(selected),
          resources: {
            catalog: resource(entries.length ? "ready" : "empty", entries),
            entry: sameIdentity && currentEntry ? { ...selected, mapRevision: currentEntry.mapRevision } : currentEntry,
          },
        });
        return;
      }
      const liveSceneOwnsContent = Boolean(sameIdentity && currentEntry && this.#callbacks.ownsLiveScene(currentEntry));
      const catalogRevision = selected?.sceneRevision ?? selected?.mapRevision ?? -1;
      if (selected
        && currentEntry
        && sameIdentity
        && (liveSceneOwnsContent
          || selected.mapRevision < currentEntry.mapRevision
          || (!force && this.#requests.has("scene")))) {
        // The catalog can lead the live scene: its pixel revision is a content
        // hint, handed to the scene below, which admits pixels into this scene.
        // Also preserve the admitted revision if an older catalog races a
        // completed revision, or while the initial full scene is downloading.
        selected = { ...selected, mapRevision: currentEntry.mapRevision };
      }
      this.#store.dispatch({
        type: "result",
        managedLock: selected ? entryManagedLock(selected) : false,
        resources: {
          catalog: resource(entries.length ? "ready" : "empty", entries),
          entry: selected,
        },
      });
      this.#callbacks.syncWorkspace();
      if (!selected) {
        this.#callbacks.clearPrivate("no-loaded-robot", this.#callbacks.projection()?.entryKey ?? null);
        return;
      }
      if (this.#store.value.selection.floorId !== "current"
        || this.#store.value.dataMode !== "live") {
        if (spatialRecoveryOwner) spatialRecoveryOwner.finish();
        return;
      }
      this.#callbacks.admitSpatial(selected, currentEntry, force, preserveGeneration, spatialRecoveryOwner !== null);
      // The backstop for a missing or silent workspace socket.
      if (liveSceneOwnsContent) this.#callbacks.sceneRevision(selected.entryId, catalogRevision);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted || this.#callbacks.disposed()) return;
      if (spatialRecoveryOwner) spatialRecoveryOwner.finish();
      if (error instanceof BackendError && (error.status === 401 || error.status === 403)) {
        this.#callbacks.clearPrivate("access-required", this.#callbacks.projection()?.entryKey ?? null);
        return;
      }
      const { coherence, resources: { scene: { value: scene } } } = this.#store.value;
      // Home Assistant can answer before it has loaded Matic, so one failed read
      // right after it returns leaves the last map to the next poll.
      const early = this.#hostReturned && scene && coherence === "verifying";
      this.#hostReturned = false;
      this.#store.dispatch({
        type: "result",
        coherence: early ? "verifying" : scene ? "degraded" : "unavailable",
        resources: {
          catalog: resource("error", previous, problemCode(error, "catalog-unavailable")),
        },
      });
    } finally {
      this.#requests.release("catalog", controller);
      spatialRecoveryOwner?.release(controller);
      this.#catalogLoading = false;
      const queued = this.#queued;
      this.#catalogForceInFlight = false;
      try {
        if (queued && !this.#callbacks.disposed()) {
          this.#queued = null;
          await this.refreshCatalog(true, false, queued.preserveGeneration, queued.recovery);
        }
      } finally {
        settleCatalog();
      }
    }
  }
}
