import { notice } from "./contracts";
import { canStartMotion } from "./state";
import type { PlanStartContext } from "./plan-start";

const refreshFailed = notice("warning", "v4_notice_plan_preview_refresh_failed", "The next-run preview didn't refresh; check the plan, then try again.");

/** Refresh the captured preview and dispatch only if the original click still owns Run. */
export async function finishPlanStart(context: PlanStartContext): Promise<void> {
  const { store, plan, preview, token, current, active, load, start, releasePending } = context;
  try {
    if (!current()) return;
    const plans = await load();
    if (!current()) return;
    const problem = plans ? await plans.checkRunPreview(plan, preview) : refreshFailed;
    if (!current()) return;
    releasePending();
    if (!current()) return;
    if (problem) store.dispatch({ type: "result", notice: problem });
    else if (canStartMotion(store.value) && active()) await start(plan, token);
  } catch {
    if (current()) store.dispatch({ type: "result", notice: refreshFailed });
  }
}
