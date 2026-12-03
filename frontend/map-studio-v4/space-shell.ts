import { html, unsafeStatic } from "lit/static-html.js";
import type { NoButtonAction, PrimaryAction, WorkspaceState } from "./contracts";
import { SPACE_TAGS } from "./element-tags";
import type { ShellWorkspaceViewHost } from "./shell-workspace-view";
import { spaceOf } from "./spaces";
import { canEditCoordinates, canStartMotion, heldReasonKey } from "./state";

// What every space's chunk hands the shell (shell.ts #views): the open
// workflow's heading copy, primary action and reason line, the dialogs its
// controls open, and the workflow, form and list rules the shell adopts with
// the first space that loads.
export { actionReason, selectPrimaryAction, workflowCopy } from "./workflow-actions";
export { confirmDialog, dialogCopy, dialogLauncher, dialogReturnTarget } from "./dialog-copy";
export { shellWorkflowStyles } from "./workflow-styles";
export { formControls } from "./form-controls";
export { listStyles } from "./list-styles";

export const renderWorkflow = (host: ShellWorkspaceViewHost, state: WorkspaceState, narrow: boolean) => {
  const tag = unsafeStatic(SPACE_TAGS[state.workflow === "robot" ? "robot" : spaceOf(state.workflow, state)]);
  return html`<${tag}
    .state=${state}
    .backend=${host.backend}
    .localize=${host.localize}
    .dates=${host.dates}
    .retry=${host.retry}
    .narrow=${narrow}
    .mapCanvas=${state.workflow === "robot" ? host.renderRoot.querySelector(".map-canvas") : null}
    @matic-workspace-intent=${host.spaceIntent}
    @matic-plan-run=${(event: CustomEvent<{ readonly planId: string }>) => {
      host.intent({ type: "select-plan", planId: event.detail.planId });
      host.dispatchAction("run-plan");
    }}
  ></${tag}>`;
};

export const areaActions = (
  state: WorkspaceState,
  selectedPrimary: PrimaryAction | NoButtonAction,
  drawOverlayReady: boolean,
) => {
  const primary = state.map.available && !drawOverlayReady && (selectedPrimary.id === "review-area" || selectedPrimary.id === "save-area")
    ? { ...selectedPrimary, enabled: false,
      reason: "Wait for map drawing to load before reviewing or saving this area.",
      reasonKey: "v4_draw_overlay_action_unavailable" } as PrimaryAction
    : selectedPrimary;
  // The area review pairs Redraw with its primary, held with the command's reason.
  const held = heldReasonKey(state);
  const redraw: PrimaryAction | null = state.workflow === "areaReview"
    ? { id: "redraw", label: "Redraw", labelKey: "v4_edit_outline", kind: "neutral", enabled: !held, ...(held ?? {}) }
    : null;
  const coordinatesReady = state.workflow === "areaReview" && canStartMotion(state) && canEditCoordinates(state);
  const cleanOnce: PrimaryAction | null = state.workflow === "areaReview" && state.areaDraft.id === null
    ? {
      id: "clean-area-once",
      label: "Clean once",
      labelKey: "v4_clean_area_once",
      kind: "neutral",
      enabled: state.draw.circles.length > 0 && coordinatesReady,
      ...(!state.draw.circles.length ? { reason: "Draw an area to clean it.", reasonKey: "v4_reason_run_area_draw" }
        : coordinatesReady ? {}
            : { reason: "Can't clean this area until the map and robot are ready.", reasonKey: "v4_reason_run_area_unavailable" }),
    }
    : null;
  return { primary, redraw, cleanOnce };
};
