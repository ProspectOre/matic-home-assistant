import type { CoherenceMachine, WorkspaceStore } from "./state";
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
 * The Activity space's effects: Map history's refresh and Compare. They load
 * as a chunk of their own when Activity is entered (EffectController); History's
 * own read, and a saved map that went missing, stay in startup.
 */
export class ActivityEffects {
  readonly #store: WorkspaceStore;
  readonly #coherence: CoherenceMachine;
  readonly #spatial: SpatialResources;
  readonly #callbacks: ActivityEffectCallbacks;
  #historyViewRevision = 0;

  constructor(store: WorkspaceStore, coherence: CoherenceMachine, spatial: SpatialResources, callbacks: ActivityEffectCallbacks) {
    this.#store = store;
    this.#coherence = coherence;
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
