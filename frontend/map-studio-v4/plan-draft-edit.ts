import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { draftForPlan, initialWorkspaceState } from "./state";

export function withDirtyState(state: WorkspaceState, intent: WorkspaceIntent): WorkspaceIntent {
  if (intent.type === "patch-plan-draft" && intent.patch.dirty === undefined) {
    const draft = { ...state.planDraft, ...intent.patch };
    const saved = state.resources.plans.value?.plans.find(plan => plan.id === draft.id);
    const original = saved ? draftForPlan(saved) : draft.id === null ? initialWorkspaceState().planDraft : null;
    // Parked settings support undo. They never participate in a save.
    const fields = (value: typeof draft) => JSON.stringify([
      value.name, value.enabled, value.runBehavior, value.returnToBase, value.occupancyAware, value.beforeAfterPhotos,
      Object.entries(value.occupancySensors).sort(), value.rooms, value.areas,
    ], (key, value) => key === "tiptoe" && value === false ? undefined : value);
    if (original) intent = { ...intent, patch: { ...intent.patch, dirty: fields(draft) !== fields(original) } };
  }
  return intent;
}
