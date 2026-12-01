import type { Workflow, WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";

/** These workflows' controls write, so entering one starts loading the writes. */
const WRITING_WORKFLOWS: readonly Workflow[] = ["rooms", "plans", "plan", "areas", "draw", "areaReview"];

/** The reads behind each workflow, named by the resource each fills. */
export interface WorkflowLoads {
  readonly writes: () => unknown;
  readonly history: () => Promise<unknown>;
  readonly runs: () => Promise<unknown>;
  readonly plans: () => Promise<unknown>;
  readonly areas: () => Promise<unknown>;
}

/**
 * Loads what a workflow shows. Opening it reads it all again; entering it any
 * other way (Back, a space, a run) reads what was never read or failed. Only
 * entering retries, so a failing backend is never read in a loop.
 */
const loadWorkflow = async (workflow: Workflow, state: WorkspaceState, loads: WorkflowLoads, refresh: boolean): Promise<void> => {
  const wanted = (read: "history" | "runs" | "plans" | "areas") =>
    refresh || state.resources[read].status === "idle" || state.resources[read].status === "error";
  if (WRITING_WORKFLOWS.includes(workflow)) void loads.writes();
  if (workflow === "history" && wanted("history")) await loads.history();
  if (workflow === "runs" && wanted("runs")) await loads.runs();
  if ((workflow === "plans" || workflow === "plan" || workflow === "rooms") && wanted("plans")) await loads.plans();
  if ((workflow === "areas" || workflow === "draw" || workflow === "areaReview" || workflow === "plan") && wanted("areas")) await loads.areas();
};

/**
 * The effects of entering a workflow, however it is entered. Leaving a saved
 * map has returned the reducer to the live floor (spaces.ts), so its live map
 * loads; a workflow entered by Back, a space or a run loads what it shows, so
 * a parent or a restored place never waits on data nobody read.
 */
export class WorkflowEntry {
  readonly #store: WorkspaceStore;
  readonly #loads: WorkflowLoads;
  readonly #returnLive: (comparison: boolean) => Promise<void>;
  #seen: WorkspaceState | null = null;
  // Set while open() dispatches, since it loads the workflow itself.
  #opening = false;
  #returning: Promise<void> | null = null;

  constructor(store: WorkspaceStore, loads: WorkflowLoads, returnLive: (comparison: boolean) => Promise<void>) {
    this.#store = store;
    this.#loads = loads;
    this.#returnLive = returnLive;
  }

  /** The store subscriber's share. A context reset starts a new generation and loads its own. */
  observe(state: WorkspaceState): void {
    const seen = this.#seen;
    this.#seen = state;
    if (!seen) return;
    if (seen.workflow === "history" && state.workflow !== "history" && seen.generation === state.generation
      && (seen.dataMode === "history" || seen.comparisonActive)) {
      const returning: Promise<void> = this.#returnLive(seen.comparisonActive).catch(() => undefined)
        .finally(() => { if (this.#returning === returning) this.#returning = null; });
      this.#returning = returning;
    }
    if (seen.workflow !== state.workflow && !this.#opening) void this.#afterReturn().then(async () => {
      const now = this.#store.value;
      if (now.workflow === state.workflow) await loadWorkflow(now.workflow, now, this.#loads, false);
    });
  }

  /** Opens a workflow and reads everything it shows again (EffectController.openWorkflow). */
  async open(workflow: Workflow): Promise<void> {
    this.#opening = true;
    try {
      this.#store.dispatch({ type: "open-workflow", workflow });
    } finally {
      this.#opening = false;
    }
    if (this.#returning) await this.#afterReturn();
    await loadWorkflow(workflow, this.#store.value, this.#loads, true);
  }

  /**
   * Waits for a live reload still running, whichever entry started it: its
   * catalog admission aborts the reads in flight, so reads start after it.
   */
  async #afterReturn(): Promise<void> {
    while (this.#returning) await this.#returning;
  }
}
