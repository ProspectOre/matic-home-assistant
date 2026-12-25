import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { parentOf, spaceTarget } from "./spaces";

// Return to the place that opened the editor, including after a discard.
export const leavePlanEditor = (state: WorkspaceState): WorkspaceIntent =>
  state.planDraft.id !== null && !state.directPlanEdit
    ? { type: "set-plan-view", view: "run" }
    : { type: "open-workflow", workflow: parentOf(state) ?? "plans" };

/**
 * A room's or custom area's settings sheet is open over plan Edit or Choose
 * rooms: the open key is an area in the plan, or a room that is both chosen
 * and on the map. A plan room the map no longer has keeps its row instead.
 */
export const roomSheetOpen = (state: WorkspaceState): boolean => {
  const key = state.expandedRoom;
  const draft = state.planDraft;
  const held = state.workflow === "rooms" ? state.selection.roomIds.some((roomId) => roomId === key)
    : state.workflow === "plan" && state.planView === "edit" && (draft.areas.some((area) => `area:${area.areaId}` === key)
      || draft.rooms.some((room) => room.roomId === key));
  return held && Boolean(key!.startsWith("area:") || state.resources.plans.value?.rooms.some((room) => room.roomId === key));
};

// Keep navigation protection shared by toolbar actions, nested workflows and
// browser Back. Display-only layers can close without throwing away edits.
export const needsDraftConfirmation = (state: WorkspaceState, intent: WorkspaceIntent): boolean => {
  const plan = state.workflow === "plan" && state.planDraft.dirty;
  const area = (state.workflow === "draw" || state.workflow === "areaReview")
    && (state.draw.dirty || state.areaDraft.dirty);
  if (!plan && !area) return false;
  switch (intent.type) {
    case "open-workflow":
      return plan ? intent.workflow !== "plan"
        : intent.workflow !== "draw" && intent.workflow !== "areaReview";
    case "open-space":
    case "open-robot-settings":
    case "open-run": return spaceTarget(state, intent) !== state.workflow;
    // A link (space-link.ts) can choose a plan while an area is drawn.
    case "select-plan": return true;
    case "set-plan-view": return plan && intent.view === "run";
    case "select-area": return area;
    case "set-floor": return intent.floorId !== state.selection.floorId;
    case "select-entry": return intent.entryId !== state.selection.entryId;
    case "set-history": return true;
    case "dismiss-top-layer":
      // A new area's review steps back to its drawing, which keeps it.
      return parentOf(state) !== "draw" && !state.dialog && !state.precisionOpen && !state.fullMap && !roomSheetOpen(state);
    default: return false;
  }
};
