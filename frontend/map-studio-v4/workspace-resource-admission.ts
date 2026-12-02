import type { MapEntry } from "./backend-contracts";
import type { ResourceStamp, WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";
import type { SpatialResources } from "./spatial-resources";
import type { CatalogResources } from "./catalog-resources";
import {
  needsHistoryCatalog,
  needsPlanCatalog,
} from "./state";
import { needsFloorList } from "./spatial-resources";

export interface WorkspaceResourceAdmissionOptions {
  loadPlans(): Promise<unknown>;
  loadAreas(): Promise<unknown>;
  refreshCatalog(force: boolean, queueForcedFollowup: boolean, preserveGeneration: boolean): Promise<void>;
}

export class WorkspaceResourceAdmission {
  #store: WorkspaceStore;
  #catalog: CatalogResources;
  #spatial: SpatialResources;
  #options: WorkspaceResourceAdmissionOptions;

  constructor(store: WorkspaceStore, catalog: CatalogResources, spatial: SpatialResources, options: WorkspaceResourceAdmissionOptions) {
    this.#store = store;
    this.#catalog = catalog;
    this.#spatial = spatial;
    this.#options = options;
  }

  load(
    entry: MapEntry,
    stamp: ResourceStamp,
    resources: ReadonlySet<string>,
    refreshCatalogProjection = true,
  ): void {
    const state: WorkspaceState = this.#store.value;
    if ((resources.has("plans") || resources.has("plan_state")) && needsPlanCatalog(state)) {
      void this.#options.loadPlans();
    }
    if (resources.has("areas")) void this.#options.loadAreas();
    if (resources.has("history") && (needsHistoryCatalog(state) || needsFloorList(state))) {
      void this.#spatial.loadHistory(entry, stamp);
    }
    if (refreshCatalogProjection
      && ["status", "robot_state", "activity", "plan_state"].some((name) => resources.has(name))) {
      // Lightweight status fields refresh command guards without resetting spatial proof.
      void this.#options.refreshCatalog(true, true, true);
    }
  }

  startPolling(): void {
    this.#catalog.startPolling();
    this.#spatial.startPolling();
  }

  stopPolling(): void {
    this.#catalog.stopPolling();
    this.#spatial.stopPolling();
  }
}
