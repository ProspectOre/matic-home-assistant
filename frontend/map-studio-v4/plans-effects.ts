import type { AreasCatalog, PlansCatalog } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import { canReadFloorResources, type CoherenceMachine, type WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { resource } from "./shared-primitives";
import { areasNeeded } from "./workflow-loads";

interface PlansEffectCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
  readonly resumePins: () => void;
  readonly loadPlanResources?: () => Promise<typeof import("./plan-catalog-resources")>;
}

/**
 * The Plans space's effects: reading the saved plans and areas. They load as
 * a chunk of their own the first time anything reads them (EffectController),
 * which is Plans, Rooms, a cleaning's queue or a home shortcut.
 */
export class PlansEffects {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #coherence: CoherenceMachine;
  readonly #requests: ResourceRequests;
  readonly #callbacks: PlansEffectCallbacks;
  #areaResources: InstanceType<typeof import("./area-resources").AreaResources> | null = null;
  #areaResourcesLoad: Promise<InstanceType<typeof import("./area-resources").AreaResources>> | null = null;
  #areaResourcesFailureContext: string | null = null;
  #planResources: InstanceType<typeof import("./plan-catalog-resources").PlanCatalogResources> | null = null;
  #planResourcesLoad: Promise<InstanceType<typeof import("./plan-catalog-resources").PlanCatalogResources> | null> | null = null;
  #planResourcesFailureScope: string | null = null;

  constructor(store: WorkspaceStore, backend: MaticBackend, coherence: CoherenceMachine, requests: ResourceRequests, callbacks: PlansEffectCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#coherence = coherence;
    this.#requests = requests;
    this.#callbacks = callbacks;
  }

  async loadPlans({ force = false, inPlace = false, onError }: { force?: boolean; inPlace?: boolean; onError?: () => void } = {}): Promise<PlansCatalog | null> {
    const state = this.#store.value;
    if (!canReadFloorResources(state)) return null;
    const scope = `${state.generation}:${state.owner?.userKey ?? ""}:${state.selection.entryId ?? ""}`;
    const isCurrentScope = (): boolean => {
      const current = this.#store.value;
      return !this.#callbacks.disposed() && this.#callbacks.pageActive()
        && `${current.generation}:${current.owner?.userKey ?? ""}:${current.selection.entryId ?? ""}` === scope;
    };
    if (this.#planResourcesFailureScope === scope) {
      if (!force) { if (isCurrentScope()) onError?.(); return null; }
      this.#planResourcesFailureScope = null;
    }
    const shown = !inPlace || state.resources.plans.status !== "ready";
    if (shown && this.#callbacks.pageActive()) {
      this.#store.dispatch({ type: "result", resources: { plans: resource("loading", state.resources.plans.value) } });
    }
    let resources = await this.#loadPlanResources();
    if (!resources && scope === this.#planResourcesFailureScope) {
      if (isCurrentScope()) onError?.();
      return null;
    }
    const current = this.#store.value;
    if (!resources && this.#callbacks.pageActive() && current.generation === state.generation
      && current.owner?.userKey === state.owner?.userKey && current.selection.entryId === state.selection.entryId) {
      resources = await this.#loadPlanResources();
    }
    if (!resources) { if (isCurrentScope()) onError?.(); return null; }
    if (this.#store.value.generation !== state.generation
      || this.#store.value.owner?.userKey !== state.owner?.userKey
      || this.#store.value.selection.entryId !== state.selection.entryId) return null;
    return resources?.loadPlans({ force, inPlace, ...(onError ? { onError } : {}) }) ?? null;
  }

  #loadPlanResources(): Promise<InstanceType<typeof import("./plan-catalog-resources").PlanCatalogResources> | null> {
    if (this.#planResources) return Promise.resolve(this.#planResources);
    if (!this.#planResourcesLoad) {
      const { generation, owner, selection: { entryId } } = this.#store.value;
      const userKey = owner?.userKey ?? "";
      const loader = this.#callbacks.loadPlanResources ?? (() => import("./plan-catalog-resources"));
      const loading = loader().then(({ PlanCatalogResources }) => {
        if (this.#callbacks.disposed() || this.#store.value.generation !== generation
          || this.#store.value.owner?.userKey !== owner?.userKey
          || this.#store.value.selection.entryId !== entryId) {
          if (this.#planResourcesLoad === loading) this.#planResourcesLoad = null;
          return null;
        }
        this.#planResources ??= new PlanCatalogResources(this.#store, this.#backend, this.#coherence, this.#requests, {
          disposed: this.#callbacks.disposed,
          pageActive: this.#callbacks.pageActive,
          resumePins: this.#callbacks.resumePins,
        });
        return this.#planResources;
      }).catch(() => {
        if (this.#planResourcesLoad === loading) this.#planResourcesLoad = null;
        if (!this.#callbacks.disposed() && this.#callbacks.pageActive()
          && this.#store.value.generation === generation
          && this.#store.value.owner?.userKey === owner?.userKey
          && this.#store.value.selection.entryId === entryId) {
          this.#planResourcesFailureScope = `${generation}:${userKey}:${entryId ?? ""}`;
          this.#store.dispatch({ type: "result", resources: { plans: resource("error", this.#store.value.resources.plans.value, "plan-module-unavailable") } });
        }
        return null;
      });
      this.#planResourcesLoad = loading;
    }
    return this.#planResourcesLoad;
  }

  resumeAreas(): void {
    if (this.#callbacks.disposed()) return;
    const needed = areasNeeded(this.#store.value);
    const context = this.#areaContext();
    if (this.#areaResources) this.#areaResources.resumeAreas(needed);
    else if (needed && this.#areaResourcesFailureContext !== context) {
      void this.#loadAreaResources().then((areas) => {
        if (!this.#callbacks.disposed()) areas.resumeAreas(areasNeeded(this.#store.value));
      }).catch(() => this.#areaResourcesUnavailable(context, true, "area-module-unavailable"));
    }
    this.#callbacks.resumePins();
  }

  async loadAreas(options: { reconcileDraft?: boolean } = {}): Promise<AreasCatalog | null> {
    if (this.#callbacks.disposed()) return null;
    const context = this.#areaContext();
    try {
      this.#areaResourcesFailureContext = null;
      const areas = await this.#loadAreaResources();
      if (this.#callbacks.disposed() || context !== this.#areaContext()) return null;
      return await areas.loadAreas(options, context);
    } catch {
      this.#areaResourcesUnavailable(context, false, "area-module-unavailable");
      return null;
    }
  }

  #areaResourcesUnavailable(context: string, onlyIfNeeded = false, problem = "areas-unavailable"): void {
    if (this.#callbacks.disposed() || context !== this.#areaContext() || (onlyIfNeeded && !areasNeeded(this.#store.value))) return;
    this.#areaResourcesFailureContext = context;
    this.#store.dispatch({ type: "result", resources: { areas: resource("error", this.#store.value.resources.areas.value, problem) } });
  }

  #areaContext(): string {
    const state = this.#store.value;
    return JSON.stringify([
      state.owner?.userKey ?? null,
      state.owner?.entryKey ?? null,
      state.generation,
      state.selection.entryId,
      state.selection.floorId,
      state.dataMode,
      state.workflow,
      state.selection.planId,
      state.selection.areaId,
      state.planDraft.id,
      state.planDraft.dirty,
      state.areaDraft.id,
      state.areaDraft.dirty,
      state.homePins.pins.filter((pin) => pin.kind === "area").map((pin) => pin.id),
    ]);
  }

  #loadAreaResources(): Promise<InstanceType<typeof import("./area-resources").AreaResources>> {
    this.#areaResourcesLoad ??= import("./area-resources").then(({ AreaResources }) => {
      if (this.#callbacks.disposed()) throw new DOMException("Aborted", "AbortError");
      this.#areaResources ??= new AreaResources(this.#store, this.#backend, this.#coherence, this.#requests, {
        disposed: this.#callbacks.disposed,
        pageActive: this.#callbacks.pageActive,
        resumePins: this.#callbacks.resumePins,
        context: () => this.#areaContext(),
        needed: () => areasNeeded(this.#store.value),
      });
      return this.#areaResources;
    }).catch((error: unknown) => {
      this.#areaResourcesLoad = null;
      throw error;
    });
    return this.#areaResourcesLoad;
  }
}
