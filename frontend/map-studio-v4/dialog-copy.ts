import { isWorkspaceIntent } from "./contracts";
import type { DeleteSharedCadenceAction, DialogKind, Localize, ResetCadenceAction, WorkspaceIntent, WorkspaceState } from "./contracts";
import { needsDraftConfirmation } from "./draft-navigation";
import { formatList, translate } from "./localize";
import { PLAN_VIEWS_TAG, PLANS_SPACE_TAG } from "./element-tags";
import { deleteSubject } from "./state";
import { sharedRulePlans } from "./shared-room-rules";
import { plansWithArea } from "./plan-copy";

export interface DialogPresentation {
  readonly title: string;
  readonly detail: string;
  /** What else the delete changes: the default plan or the selected custom area. */
  readonly consequence?: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly action: "close" | "discard" | "delete-plan" | "delete-area" | "delete-schedule" | "reset-room-cadence";
}

/**
 * Every dialog opened from a control inside the workflow views. The shell owns
 * the draft confirmation and builds `discardDraft` itself, so that dialog
 * shows even when this chunk failed to load.
 */
type WorkflowDialog = Exclude<DialogKind, "discardDraft">;

export const dialogCopy = (
  dialog: WorkflowDialog,
  state: WorkspaceState,
  localize?: Localize,
): DialogPresentation | undefined => {
  const t = (key: string, fallback: string, placeholders?: Record<string, string | number>): string =>
    translate(localize, key, fallback, placeholders);
  // Automations name the saved plan or area, never an unsaved rename.
  const subject = deleteSubject(state);
  const request = state.cadenceResetRequest;
  const plans = state.resources.plans.value;
  const resetRoomName = (request && plans?.rooms.find((room) => room.roomId === request.roomId)?.name)
    || request?.roomId || "room";
  const policy = request
    ? plans?.plans.find((plan) => plan.id === request.planId)
      ?.rooms.find((room) => room.roomId === request.roomId)?.cadence
    : undefined;
  const resetMode = request?.mode ?? "mop";
  switch (dialog) {
    case "confirmDeletePlan":
      return subject && {
        title: t("v4_delete_plan", "Delete plan?"),
        detail: t("v4_delete_plan_detail", "Automations will no longer be able to run \"{name}\".", { name: subject.name }),
        ...(subject.successor === undefined ? {} : {
          consequence: subject.successor === null
            ? t("v4_delete_plan_none", "You'll have no default plan.")
            : t("v4_delete_plan_default", "{new_default} becomes your default plan.", { new_default: subject.successor }),
        }),
        cancelLabel: t("v4_cancel", "Cancel"),
        confirmLabel: t("plan_delete", "Delete"),
        action: "delete-plan",
      };
    case "confirmDeleteArea": {
      const blockers = plansWithArea(plans?.plans.filter((plan) => plan.entries?.length === 1), state.areaDraft.id ?? "");
      if (subject && blockers.length) {
        const names = formatList(state.locale, blockers);
        return {
          title: t("v4_area_needed", "Can’t delete “{name}”", { name: subject.name }),
          detail: blockers.length === 1
            ? t("v4_notice_area_in_plans_one", "This is the only area in {plans}. Add a room or another area to that plan first.", { plans: names })
            : t("v4_notice_area_in_plans", "This is the only area in {plans}. Add a room or another area to each plan first.", { plans: names }),
          cancelLabel: t("v4_close", "Close"),
          confirmLabel: "",
          action: "close",
        };
      }
      const inPlans = plansWithArea(plans?.plans.filter((plan) => Array.isArray(plan.entries) && plan.entries.length > 1), state.areaDraft.id ?? "");
      return subject && {
        title: t("v4_delete_area", "Delete area?"),
        detail: inPlans.length
          ? t("v4_delete_area_detail_plans", "This removes \"{name}\" from {plans}. Automations can no longer clean this area.", {
            name: subject.name,
            plans: formatList(state.locale, inPlans),
          })
          : t("v4_delete_area_detail", "Automations will no longer clean \"{name}\".", { name: subject.name }),
        ...(subject.successor === undefined ? {} : {
          consequence: subject.successor === null
            ? t("v4_delete_area_none", "No custom area will be selected.")
            : t("v4_delete_area_selected", "“{area}” will be selected.", { area: subject.successor }),
        }),
        cancelLabel: t("v4_cancel", "Cancel"),
        confirmLabel: t("area_delete", "Delete"),
        action: "delete-area",
      };
    }
    case "confirmDeleteSchedule": {
      const request = state.scheduleDeleteRequest;
      if (!request) return undefined;
      const names = formatList(state.locale, request.planNames.map(name => `“${name}”`));
      const shared = plans?.rooms.find(room => room.roomId === request.roomId)?.sharedCadence;
      return {
        title: t("v4_delete_shared_schedule_title", "Delete the shared routine for {room}?", { room: request.roomName }),
        detail: names
          ? t("v4_delete_shared_schedule_detail", "{plans} will use their usual settings. One-time cleans will stop using this routine.", { plans: names })
          : t("v4_delete_shared_schedule_orphan_detail", "No saved plans use this routine. One-time cleans will stop using it."),
        consequence: !shared || shared.doMopNext || shared.doCoverageNext
          ? t("v4_delete_shared_schedule_pending", "This clears shared counts and any requests for the next clean. Cleaning history stays intact.")
          : t("v4_delete_shared_schedule_counts", "This clears shared counts. Cleaning history stays intact."),
        cancelLabel: t("v4_cancel", "Cancel"),
        confirmLabel: t("v4_delete_shared_schedule", "Delete shared routine"),
        action: "delete-schedule",
      };
    }
    case "confirmResetCadence": {
      const shared = policy?.scope === "shared";
      const affected = shared && request ? sharedRulePlans(plans, request.roomId) : [];
      const names = formatList(state.locale, affected.map(plan => `“${plan.name}”`));
      const scope = shared && names
        ? t("v4_reset_shared_cadence_detail", "{room}’s shared count returns to zero for {plans}.", { room: resetRoomName, plans: names })
        : t("v4_reset_private_cadence_detail", "{room}’s count returns to zero in this plan only.", { room: resetRoomName });
      const preserved = resetMode === "mop"
        ? t("v4_reset_keep_vacuum", "The vacuum count and cleaning history stay the same.")
        : t("v4_reset_keep_mop", "The mop count and cleaning history stay the same.");
      return {
        title: resetMode === "both"
          ? t("v4_reset_cadence_title", "Reset schedule progress?")
          : resetMode === "mop"
            ? t("v4_reset_mop_cadence_title", "Reset mop count?")
            : t("v4_reset_coverage_cadence_title", "Reset vacuum count?"),
        detail: resetMode === "both"
          ? names
            ? t("v4_reset_shared_cadence_both_detail", "Both counts for {room} return to zero in {plans}. Cleaning history stays intact.", { room: resetRoomName, plans: names })
            : t("v4_reset_both_detail", "Both counts for {room} return to zero. Cleaning history stays intact.", { room: resetRoomName })
          : [scope, preserved].join(" "),
        cancelLabel: t("v4_cancel", "Cancel"),
        confirmLabel: t("v4_reset", "Reset"),
        ...((resetMode !== "coverage" && policy?.doMopNext) || (resetMode !== "mop" && policy?.doCoverageNext)
          ? { consequence: t("v4_reset_next_request", "This also cancels the extra work requested for the next clean.") } : {}),
        action: "reset-room-cadence",
      };
    }
  }
};

/**
 * The shell's look at each intent the views send: one that would lose a draft
 * asks first, in place of the intent; a dialog's explicit launcher is returned
 * for focus to come back to.
 */
export const dialogLauncher = (
  event: Event,
  state: WorkspaceState,
  ask: (intent: WorkspaceIntent) => void,
): HTMLElement | undefined => {
  const intent = event as CustomEvent<WorkspaceIntent>;
  if (!isWorkspaceIntent(intent.detail)) return;
  if (needsDraftConfirmation(state, intent.detail)) {
    event.stopPropagation();
    ask(intent.detail);
    return;
  }
  if (intent.detail?.type === "request-schedule-delete") {
    const launcher = intent.composedPath().find((candidate) => candidate instanceof HTMLElement
      && candidate.hasAttribute("data-dialog-launcher"));
    return launcher instanceof HTMLElement ? launcher : undefined;
  }
  if (intent.detail?.type !== "open-dialog") return;
  // Safari does not focus a button when it is clicked with a pointing device.
  // The composed path may be retargeted, so keep only an explicit launcher.
  const launcher = intent.composedPath().find((candidate) => candidate instanceof HTMLElement
    && candidate.hasAttribute("data-dialog-launcher"));
  return launcher instanceof HTMLElement ? launcher : undefined;
};

/** A workflow dialog's confirm closes it, then asks for its write. */
export const confirmDialog = (
  state: WorkspaceState,
  action: Exclude<DialogPresentation["action"], "discard">,
  emit: (intent: WorkspaceIntent) => void,
  dispatch: (action: string | ResetCadenceAction | DeleteSharedCadenceAction) => void,
): void => {
  const request = state.cadenceResetRequest;
  const sharedDelete = state.scheduleDeleteRequest;
  emit({ type: "dismiss-top-layer" });
  if (action === "reset-room-cadence" && request) dispatch({ id: action, planId: request.planId, roomId: request.roomId, mode: request.mode });
  else if (action === "delete-schedule" && sharedDelete) dispatch({
    id: action,
    planId: sharedDelete.planId,
    roomId: sharedDelete.roomId,
    expectedToken: sharedDelete.expectedToken,
  });
  else if (action !== "close") dispatch(action);
};

/**
 * Where focus returns when a dialog closes, when that is not its launcher: a
 * schedule Reset returns to the header of the room that holds it, its
 * disclosure, since the menu or inline button may be gone.
 */
export const dialogReturnTarget = (previous: WorkspaceState, root: ParentNode): HTMLElement | null => {
  const request = previous.cadenceResetRequest;
  const sharedDelete = previous.scheduleDeleteRequest;
  if (previous.dialog === "confirmDeleteSchedule" && sharedDelete) {
    const views = root.querySelector(PLANS_SPACE_TAG)?.shadowRoot?.querySelector(PLAN_VIEWS_TAG)?.shadowRoot;
    return views?.querySelector<HTMLElement>(`[data-room-disclosure="${CSS.escape(sharedDelete.roomId)}"]`) ?? null;
  }
  if (previous.dialog !== "confirmResetCadence" || !request) return null;
  const views = root.querySelector(PLANS_SPACE_TAG)?.shadowRoot?.querySelector(PLAN_VIEWS_TAG)?.shadowRoot;
  return views?.querySelector<HTMLElement>(`[data-room-disclosure="${CSS.escape(request.roomId)}"]`) ?? null;
};
