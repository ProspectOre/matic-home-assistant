import type { AreasCatalog, NextRunPreview, PlansCatalog } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import { notice, type WorkspaceNotice } from "./contracts";
import { canReadFloorResources, type CoherenceMachine, type WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { resource } from "./shared-primitives";
import { areasNeeded } from "./workflow-loads";
import { PlanCatalogResources } from "./plan-catalog-resources";

const planPreviewRefreshFailedNotice = notice("warning", "v4_notice_plan_preview_refresh_failed", "The next-run preview didn't refresh; check the plan, then try again.");

interface PlansEffectCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
  readonly resumePins: () => void;
}

/**
 * The Plans space's effects read the saved plans and areas. They load as a chunk
 * of their own the first time
 * anything reads them (EffectController), which is Plans, Rooms, a cleaning's
 * queue or a home shortcut.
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
  readonly #plans: PlanCatalogResources;

  constructor(store: WorkspaceStore, backend: MaticBackend, coherence: CoherenceMachine, requests: ResourceRequests, callbacks: PlansEffectCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#coherence = coherence;
    this.#requests = requests;
    this.#callbacks = callbacks;
    this.#plans = new PlanCatalogResources(store, backend, coherence, requests, {
      disposed: callbacks.disposed,
      pageActive: callbacks.pageActive,
      resumePins: callbacks.resumePins,
    });
  }

  /** Reads the saved plans while the floor can be read (PlanCatalogResources). */
  loadPlans(options: { force?: boolean; inPlace?: boolean; onError?: () => void } = {}): Promise<PlansCatalog | null> {
    return canReadFloorResources(this.#store.value) ? this.#plans.loadPlans(options) : Promise.resolve(null);
  }

  /** Refresh and compare the preview captured by the Run click. */
  async checkRunPreview(plan: string, displayed: NextRunPreview): Promise<WorkspaceNotice | null> {
    const catalog = await this.loadPlans({ force: true, inPlace: true });
    if (!catalog) return planPreviewRefreshFailedNotice;
    const saved = catalog.plans.find((candidate) => candidate.id === plan);
    if (saved && !saved.enabled) return notice("warning", "v4_reason_run_plan_paused", "Can't run this plan until you turn it on.");
    const preview = saved?.nextRunPreview;
    const token = preview?.previewToken ?? "";
    if (!preview || preview.blocker || !/^[0-9a-f]{64}$/u.test(token)) {
      return notice("warning", "v4_notice_plan_preview_none", "This plan has no next-run preview; review its rooms and schedules.");
    }
    return JSON.stringify(displayed) === JSON.stringify(preview) ? null
      : notice("info", "v4_notice_plan_preview_changed", "The next run changed; check it before you run the plan.");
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
