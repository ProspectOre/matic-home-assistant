import { runnablePlanPreview } from "./backend-contracts";
import type { PlansEffects } from "./plans-effects";
import { notice } from "./contracts";
import type { ResourceRequests } from "./resource-requests";
import type { WorkspaceStore } from "./workspace-store";
import { canStartMotion, robotReadyToStart } from "./workspace-capabilities";

export const planPreviewRefreshFailed = notice("warning", "v4_notice_plan_preview_refresh_failed", "The next-run preview didn't refresh; check the plan, then try again.");

/** Claim the click before loading anything. Once an edit retires a click, undo cannot revive it. */
export async function runSelectedPlan(
  store: WorkspaceStore, requests: ResourceRequests,
  vacuumEntityId: () => string | null | undefined,
  load: () => Promise<PlansEffects | null>,
  start: (plan: string, token: string) => Promise<void>,
): Promise<void> {
  const initial = store.value;
  const plan = initial.selection.planId || initial.resources.plans.value?.selectedPlan;
  const entityId = vacuumEntityId();
  if (!entityId || !plan || initial.planDraft.id !== plan || initial.planDraft.dirty || initial.planView !== "run"
    || initial.workflow !== "plan" || !initial.planDraft.enabled || !initial.selection.entryId
    || initial.resources.plans.status !== "ready" || !canStartMotion(initial)) return;
  const preview = initial.resources.plans.value?.plans.find((candidate) => candidate.id === plan)?.nextRunPreview;
  if (!runnablePlanPreview(preview)) {
    store.dispatch({ type: "result", notice: notice("warning", "v4_notice_plan_preview_missing", "The next-run preview isn't ready; reload your plans, then try again.") });
    return;
  }

  const revision = store.navigationRevision;
  const read = requests.begin("plan-preflight");
  let retired = false;
  let pending = false;
  const owns = () => requests.current("plan-preflight") === read && !read.signal.aborted;
  const current = () => !retired && owns();
  const releasePending = () => {
    if (!pending) return;
    pending = false;
    if (owns() && store.value.command === "pending" && store.value.pendingAction === "run-plan") {
      store.dispatch({ type: "result", command: "idle" });
    }
  };
  const unsubscribe = store.subscribe((state) => {
    retired ||= store.navigationRevision !== revision || state.planDraft !== initial.planDraft
      || state.planView !== "run" || state.selection.floorId !== initial.selection.floorId
      || vacuumEntityId() !== entityId || !robotReadyToStart(state)
      || (state.selection.planId || state.resources.plans.value?.selectedPlan) !== plan
      || (pending && (state.command !== "pending" || state.pendingAction !== "run-plan"));
    if (retired) releasePending();
  });
  try {
    pending = true;
    store.dispatch({ type: "result", command: "pending", pendingAction: "run-plan", notice: null });
    const plans = await load();
    if (!current()) return;
    const problem = plans ? await plans.checkRunPreview(plan, preview) : planPreviewRefreshFailed;
    if (!current()) return;
    releasePending();
    if (!current()) return;
    if (problem) store.dispatch({ type: "result", notice: problem });
    else if (canStartMotion(store.value)) return start(plan, preview.previewToken);
  } catch {
    if (pending && current()) store.dispatch({ type: "result", notice: planPreviewRefreshFailed });
  } finally {
    releasePending();
    unsubscribe();
    requests.release("plan-preflight", read);
  }
}
