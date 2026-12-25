import { html, unsafeStatic } from "lit/static-html.js";
import type { MaticBackend } from "./backend";
import type { DateFormat, Localize, NoButtonAction, PrimaryAction, Workflow, WorkspaceState } from "./contracts";
import type { ChunkStatus, ChunkStatusCopy } from "./lazy-chunk";
import { SPACE_TAGS } from "./element-tags";
import { spaceOf } from "./spaces";
import { planLimitState } from "./plan-copy";
import { saveAreaAction, selectPrimaryAction as workflowAction } from "./workflow-actions";
import "./press-guard";
import { noButton, canEditCoordinates, canStartMotion, heldReasonKey } from "./state";

// What every space's chunk hands the shell (shell.ts #views): the open
// workflow's heading copy, primary action and reason line, the dialogs its
// controls open, and the workflow, form and list rules the shell adopts with
// the first space that loads.
export { actionReason, workflowCopy } from "./workflow-actions";
export { confirmDialog, dialogCopy, dialogLauncher, dialogReturnTarget } from "./dialog-copy";
export { shellWorkflowStyles } from "./workflow-styles";
export { formControls } from "./form-controls";
export { listStyles } from "./list-styles";

// The Run preview explains shared room holds inline. Keep the reason available to shortcuts.
export const selectPrimaryAction = (state: WorkspaceState): PrimaryAction | NoButtonAction => {
  const action = workflowAction(state);
  // Done uses the editor's local exit, even when the map cannot accept writes.
  if (state.workflow === "plan" && state.planView === "edit" && state.planDraft.id && !state.planDraft.dirty
    && (action.id === "save-plan" || action.id === "plans-unavailable")) return noButton("plan-done");
  if ("label" in action && action.reasonKey === "v4_plan_all_occupied") return noButton("rooms-occupied");
  if (action.id === "run-plan" && "label" in action && (action.reasonKey === "v4_daily_limit_blocker"
    || action.reasonKey === "v4_plan_count_unverified")) {
    const plan = state.resources.plans.value?.plans.find(item => item.id === state.planDraft.id);
    if (plan && planLimitState(plan)) return noButton("daily-limit-held");
  }
  return action;
};

interface WorkflowHost {
  readonly draftOwner: object;
  readonly backend: MaticBackend | null;
  readonly localize: Localize | undefined;
  readonly dates: DateFormat | undefined;
  readonly retry: (event: Event) => void;
  readonly mapCanvas: Element | null;
  readonly captureDialogLauncher: (event: Event) => void;
  readonly runPlan: (event: CustomEvent<{ readonly planId: string }>) => void;
}

export const renderWorkflow = (state: WorkspaceState, narrow: boolean, host: WorkflowHost) => {
  const tag = unsafeStatic(SPACE_TAGS[state.workflow === "robot" ? "robot" : spaceOf(state.workflow, state)]);
  return html`<${tag}
    .state=${state}
    .draftOwner=${host.draftOwner}
    .backend=${host.backend}
    .localize=${host.localize}
    .dates=${host.dates}
    .retry=${host.retry}
    .narrow=${narrow}
    .mapCanvas=${host.mapCanvas}
    @matic-workspace-intent=${host.captureDialogLauncher}
    @matic-plan-run=${host.runPlan}
  ></${tag}>`;
};

export const areaActions = (
  state: WorkspaceState,
  selectedPrimary: PrimaryAction | NoButtonAction,
  drawOverlayReady: boolean,
): { primary: PrimaryAction | NoButtonAction; redraw: PrimaryAction | null; tertiary: PrimaryAction | null } => {
  const drawn = <Action extends PrimaryAction | NoButtonAction>(action: Action): Action | PrimaryAction =>
    !drawOverlayReady && ["review-area", "add-zone", "save-area", "clean-area-once"].includes(action.id)
      ? { ...action, enabled: false,
        reason: "Wait for map drawing to load before reviewing or saving this area.",
        reasonKey: "v4_draw_overlay_action_unavailable" } as PrimaryAction
      : action;
  const held = heldReasonKey(state);
  const redraw: PrimaryAction | null = state.workflow === "areaReview"
    ? { id: "redraw", label: "Redraw", labelKey: "v4_edit_outline", kind: "neutral", enabled: !held, ...(held ?? {}),
      run: (_, intent) => intent({ type: "open-workflow", workflow: "draw" }) }
    : null;
  const tertiary: PrimaryAction | null = state.workflow === "areaReview" && state.areaDraft.id === null
    ? drawn(state.areaOrigin === "home" ? { ...saveAreaAction(state), kind: "neutral" } : {
        id: "clean-area-once", label: "Clean once", labelKey: "v4_clean_area_once", kind: "neutral",
        enabled: state.draw.circles.length > 0 && canStartMotion(state) && canEditCoordinates(state),
        ...(!state.draw.circles.length ? { reason: "Draw an area to clean it.", reasonKey: "v4_reason_run_area_draw" }
          : canStartMotion(state) && canEditCoordinates(state) ? {}
            : { reason: "Can't clean this area until the map and robot are ready.", reasonKey: "v4_reason_run_area_unavailable" }),
      })
    : null;
  return { primary: drawn(selectedPrimary), redraw, tertiary };
};

const DRAW_OVERLAY_STATUS_COPY: ChunkStatusCopy = {
  loading: { key: "v4_draw_overlay_loading", fallback: "Loading map drawing…" },
  failed: { key: "v4_draw_overlay_failed", fallback: "Map drawing isn't available, so edits are paused. Reload the page to try again." },
};
const AREA_PREVIEW_STATUS_COPY: ChunkStatusCopy = {
  loading: { key: "v4_area_preview_loading", fallback: "Loading the area preview…" },
  failed: { key: "v4_area_preview_failed", fallback: "The map preview isn't available, so you can't review or save this area. Reload the page to try again." },
};

export const workflowStatusCopy = (workflow: Workflow, status: ChunkStatus): ChunkStatusCopy | undefined => {
  const copy = workflow === "draw" ? DRAW_OVERLAY_STATUS_COPY
    : workflow === "areaReview" ? AREA_PREVIEW_STATUS_COPY : undefined;
  if (status === "failed") return copy?.failed ? { failed: copy.failed } : undefined;
  if (status !== "ready") return copy?.loading ? { loading: copy.loading } : undefined;
  return undefined;
};

export { selectControls } from "./select-controls";
export { panelBack, panelTitle } from "./panel-heading";
