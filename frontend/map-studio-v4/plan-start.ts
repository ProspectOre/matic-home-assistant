import { notice } from "./contracts";
import type { ResourceRequests } from "./resource-requests";
import { canStartMotion, type WorkspaceStore } from "./state";
import type { NextRunPreview } from "./backend-contracts";
import type { PlansEffects } from "./plans-effects";

const missingPreview = notice("warning", "v4_notice_plan_preview_missing", "The next-run preview isn't ready; reload your plans, then try again.");

export interface PlanStartContext {
  readonly store: WorkspaceStore;
  readonly initial: WorkspaceStore["value"];
  readonly plan: string;
  readonly preview: NextRunPreview;
  readonly token: string;
  readonly request: ReturnType<ResourceRequests["begin"]>;
  readonly owns: () => boolean;
  readonly active: () => boolean;
  readonly current: () => boolean;
  readonly releasePending: () => void;
  readonly finish: () => void;
  readonly load: () => Promise<PlansEffects | null>;
  readonly start: (plan: string, token: string) => Promise<void>;
}

/** Claim Run before its async coordinator loads, so a second click cannot pass admission. */
export function runSelectedPlan(
  store: WorkspaceStore,
  requests: ResourceRequests,
  load: () => Promise<PlansEffects | null>,
  active: () => boolean,
  start: (plan: string, token: string) => Promise<void>,
): Promise<void> {
  const initial = store.value;
  const plan = initial.selection.planId || initial.resources.plans.value?.selectedPlan;
  const preview = initial.resources.plans.value?.plans.find((item) => item.id === plan)?.nextRunPreview;
  const token = preview?.previewToken ?? "";
  if (!plan || initial.workflow !== "plan" || initial.planView !== "run" || initial.planDraft.id !== plan
    || initial.planDraft.dirty || !initial.planDraft.enabled || !initial.selection.entryId
    || initial.resources.plans.status !== "ready" || initial.command !== "idle" || !canStartMotion(initial)) return Promise.resolve();
  if (!preview || preview.blocker || !/^[0-9a-f]{64}$/u.test(token)) {
    store.dispatch({ type: "result", notice: missingPreview });
    return Promise.resolve();
  }

  const request = requests.begin("plan-preflight");
  let retired = false;
  let pending = false;
  const owns = () => requests.current("plan-preflight") === request && !request.signal.aborted;
  let releasePending = () => {};
  const unsubscribe = store.subscribe((state) => {
    retired ||= !active() || state.generation !== initial.generation || state.workflow !== initial.workflow || state.planView !== initial.planView
      || state.selection !== initial.selection || state.owner !== initial.owner || state.planDraft !== initial.planDraft
      || state.resources.plans.value !== initial.resources.plans.value
      || (pending && (state.command !== "pending" || state.pendingAction !== "run-plan"));
    if (retired) releasePending();
  });
  releasePending = () => {
    if (!pending) return;
    pending = false;
    const state = store.value;
    if (owns() && state.command === "pending" && state.pendingAction === "run-plan") {
      store.dispatch({ type: "result", command: "idle" });
    }
  };
  const context: PlanStartContext = {
    store, initial, plan, preview, token, request, owns, active, start, load,
    current: () => !retired && active() && owns(), releasePending, finish: unsubscribe,
  };
  pending = true;
  store.dispatch({ type: "result", command: "pending", pendingAction: "run-plan", notice: null });
  return import("./plan-start-work").then(({ finishPlanStart }) => finishPlanStart(context)).catch(() => {
    if (!retired && active() && owns()) store.dispatch({ type: "result", notice: notice("warning", "v4_notice_plan_preview_refresh_failed", "The next-run preview didn't refresh; check the plan, then try again.") });
  }).finally(() => {
    releasePending();
    unsubscribe();
    requests.release("plan-preflight", request);
  });
}
