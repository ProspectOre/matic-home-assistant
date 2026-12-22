import type { AreasCatalog, PlansCatalog } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import { notice } from "./contracts";
import { canReadFloorResources, canStartMotion, type CoherenceMachine, type WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { resource } from "./shared-primitives";
import { areasNeeded } from "./workflow-loads";
import { PlanCatalogResources } from "./plan-catalog-resources";

const planPreviewMissingNotice = notice("warning", "v4_notice_plan_preview_missing", "The next-run preview isn't ready; reload your plans, then try again.");
const planPreviewRefreshFailedNotice = notice("warning", "v4_notice_plan_preview_refresh_failed", "The next-run preview didn't refresh; check the plan, then try again.");

interface PlansEffectCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
  readonly resumePins: () => void;
}

/**
 * The Plans space's effects: reading the saved plans and areas, and Run
 * plan's preview check. They load as a chunk of their own the first time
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

  /**
   * Run plan (EffectController.executeAction): it checks the next-run preview
   * the plan shows is still current, then starts it. `writes` loads the
   * catalog writes; `start` sends the command.
   */
  async runPlan(
    writes: () => Promise<typeof import("./catalog-writes") | null>,
    start: (plan: string, token: string) => Promise<unknown>,
  ): Promise<void> {
    const initial = this.#store.value;
    const plan = initial.selection.planId || initial.resources.plans.value?.selectedPlan;
    if (!plan || initial.workflow !== "plan" || !initial.planDraft.enabled
      || initial.resources.plans.status !== "ready" || initial.command !== "idle"
      || !canStartMotion(initial) || !initial.selection.entryId) return;
    const entryId = initial.selection.entryId;
    const generation = initial.generation;
    const displayedPreview = initial.resources.plans.value?.plans
      .find((candidate) => candidate.id === plan)?.nextRunPreview;
    if (!displayedPreview || !/^[0-9a-f]{64}$/u.test(displayedPreview.previewToken ?? "")) {
      this.#store.dispatch({ type: "result", notice: planPreviewMissingNotice });
      return;
    }
    this.#store.dispatch({ type: "result", command: "pending", pendingAction: "run-plan", notice: null });
    // This read owns a pending preflight, not a transmitted command.
    // Page/floor invalidation cancels it without abandoning a running job.
    // The read is fresh and in place, so Run plan keeps its view and reason.
    const preflight = this.#requests.begin("plan-preflight");
    try {
      const module = await writes();
      if (!module) {
        const latest = this.#store.value;
        if (!preflight.signal.aborted && !this.#callbacks.disposed() && latest.selection.entryId === entryId
          && latest.generation === generation && latest.workflow === "plan"
          && latest.selection.planId === initial.selection.planId
          && (latest.selection.planId || latest.resources.plans.value?.selectedPlan) === plan
          && latest.planDraft === initial.planDraft) this.#store.dispatch({ type: "result", notice: planPreviewRefreshFailedNotice });
        return;
      }
      await module.runPlanPreflight({
        plan, displayedPreview, entryId, generation,
        selectedPlanId: initial.selection.planId,
        planDraft: initial.planDraft,
        signal: preflight.signal,
        disposed: this.#callbacks.disposed,
        store: this.#store,
        loadPlans: () => this.loadPlans({ force: true, inPlace: true }),
        releaseRead: () => this.#requests.release("plan-preflight", preflight),
        failure: planPreviewRefreshFailedNotice,
        notice,
        start: (token) => start(plan, token),
      });
    } catch {
      const latest = this.#store.value;
      if (!this.#callbacks.disposed() && latest.selection.entryId === entryId && latest.generation === generation
        && latest.command === "pending" && latest.pendingAction === "run-plan") {
        this.#store.dispatch({ type: "result", command: "idle", notice: planPreviewRefreshFailedNotice });
      }
    } finally {
      this.#requests.release("plan-preflight", preflight);
      const latest = this.#store.value;
      if (!this.#callbacks.disposed() && latest.selection.entryId === entryId && latest.generation === generation
        && latest.command === "pending" && latest.pendingAction === "run-plan") this.#store.dispatch({ type: "result", command: "idle" });
    }
  }

  resumeAreas(): void {
    if (this.#callbacks.disposed()) return;
    this.#plans.resume();
    const state = this.#store.value;
    const needed = areasNeeded(state);
    const context = this.#areaContext();
    // A failed pushed zone read also matters on the live map, without
    // turning the normal idle Home rendering into another catalog poll.
    if (this.#areaResources) this.#areaResources.resumeAreas(needed
      || (state.zonesVisible && state.resources.areas.status === "error"));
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
