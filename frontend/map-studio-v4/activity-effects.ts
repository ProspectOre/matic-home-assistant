import { notice } from "./contracts";
import type { CoherenceMachine, WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";
import type { SpatialResources } from "./spatial-resources";
import { resource } from "./shared-primitives";

interface ActivityEffectCallbacks {
  readonly disposed: () => boolean;
  readonly refreshCatalog: (force: boolean) => Promise<void>;
  readonly selectHistory: (snapshotId: string | null) => Promise<void>;
  /** Revokes map admission, sparing the writes already sent (effects.ts MUTATION_RESOURCES). */
  readonly invalidateFence: (pageActive: boolean) => void;
}

/**
 * The Activity space's effects: Map history's refresh, its saved maps that
 * went missing, and Compare. They load as a chunk of their own when Activity
 * is entered (EffectController).
 */
export class ActivityEffects {
  readonly #store: WorkspaceStore;
  readonly #coherence: CoherenceMachine;
  readonly #requests: ResourceRequests;
  readonly #spatial: SpatialResources;
  readonly #callbacks: ActivityEffectCallbacks;
  #historyViewRevision = 0;

  constructor(store: WorkspaceStore, coherence: CoherenceMachine, requests: ResourceRequests, spatial: SpatialResources, callbacks: ActivityEffectCallbacks) {
    this.#store = store;
    this.#coherence = coherence;
    this.#requests = requests;
    this.#spatial = spatial;
    this.#callbacks = callbacks;
  }

  async refreshHistory(historyId?: string): Promise<void> {
    const state = this.#store.value;
    const entry = state.resources.entry;
    const stamp = this.#coherence.current();
    if (!entry || !stamp || !state.host.administrator || !state.host.connected) return;
    const revision = ++this.#historyViewRevision;
    await this.#spatial.loadHistory(entry, stamp);
    const current = this.#store.value;
    if (historyId && !this.#callbacks.disposed() && revision === this.#historyViewRevision
      && current.pageActive && current.host.administrator && current.host.connected && !current.comparisonActive
      && current.workflow === state.workflow && current.workflow === "history"
      && current.generation === state.generation && current.resources.history.status === "ready"
      && current.owner?.entryKey === state.owner?.entryKey && current.owner?.userKey === state.owner?.userKey
      && current.selection.entryId === state.selection.entryId
      && current.selection.floorId === state.selection.floorId
      && current.selection.historyId === state.selection.historyId) await this.#callbacks.selectHistory(historyId);
  }

  invalidateHistory(historyIds: readonly string[]): void {
    const state = this.#store.value;
    const fallback = state.dataMode === "live" && state.resources.scene.value?.source === "history"
      ? state.resources.scene.value : null;
    if (!historyIds.includes(state.selection.historyId ?? "")
      && !(fallback && (!fallback.historyRecordId || historyIds.includes(fallback.historyRecordId)))) return;
    this.#requests.cancel("history-scene");
    this.#requests.cancel("history");
    this.#store.dispatch({
      type: "result",
      resources: { scene: resource("error", null, "history-source-missing"), pose: resource("idle", null) },
      map: { available: false, exactPose: false },
      historyCameras: {},
      notice: notice("warning", "v4_history_source_missing", "This saved map is no longer available. Choose another map or return to Live."),
    });
  }

  async setComparisonActive(value: boolean): Promise<void> {
    const state = this.#store.value;
    if (state.comparisonActive === value) return;
    if (value) {
      if (!state.host.administrator || !state.host.connected || state.workflow !== "history") return;
      this.#store.dispatch({ type: "transition", comparisonActive: true, followMode: "off", fullMap: false });
      this.#spatial.stopPolling();
      this.#callbacks.invalidateFence(state.pageActive);
      this.#store.dispatch({
        type: "result",
        resources: { scene: resource("idle", null), pose: resource("idle", null) },
        map: { available: false, exactPose: false },
      });
      return;
    }
    this.#store.dispatch({ type: "result", comparisonActive: false });
    if (this.#callbacks.disposed() || !this.#store.value.pageActive || !this.#store.value.host.administrator) return;
    await this.#callbacks.refreshCatalog(true);
    if (this.#store.value.dataMode === "history" && this.#store.value.selection.historyId) {
      await this.#callbacks.selectHistory(this.#store.value.selection.historyId);
    }
    this.#spatial.startPolling();
  }
}
