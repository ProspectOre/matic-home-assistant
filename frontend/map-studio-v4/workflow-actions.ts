import { zoneAction } from "./zone-draw";
import { admittedManualRoomPreview } from "./manual-preview-key";
import { html, nothing } from "lit";
import type { CadenceReason, NextRunPreviewBlocker, SavedPlan } from "./backend-contracts";
import { MAX_ROOM_SEQUENCE_SIZE, type Localize, type NoticePlaceholders, type NoButtonAction, type PrimaryAction, type WorkspaceIntent, type WorkspaceState } from "./contracts";
import { translate } from "./localize";
import { allRoomsOccupied, type Translate } from "./plan-copy";
import {
  canEditCoordinates,
  canStartMotion,
  draftForPlan,
  hasKnownWork,
  hasStoppableWork,
  heldReasonKey,
  lastCleanCheck,
  isLegacyPlanReduction,
  isRefilling,
  noButton,
  selectGlobalPrimaryAction,
} from "./state";

const disabledAction = (
  id: string,
  label: string,
  reason: string,
  labelKey: string,
  reasonKey: string,
): PrimaryAction => ({
  id,
  label,
  labelKey,
  kind: "neutral",
  enabled: false,
  reason,
  reasonKey,
});

type Reason = { readonly reason: string; readonly reasonKey: string };

// Rooms says this above its rows; the button repeats it only for screen readers.
const ROOMS_BUSY: Reason = { reason: "Can't change rooms until the robot finishes or stops.", reasonKey: "v4_rooms_busy" };

const PLAN_SAVING: Reason = { reason: "Waiting for Home Assistant to save the plan.", reasonKey: "v4_reason_plan_saving" };

const ROBOT_BUSY: Reason = { reason: "Waiting for the robot to finish what it's doing.", reasonKey: "v4_reason_robot_operation_waiting" };

/** What an open plan's Save waits for before the plan itself is checked, or null. */
const saveWaits = (state: WorkspaceState): Reason | null => {
  if (!state.host.connected) return { reason: "Can't save until Home Assistant reconnects.", reasonKey: "v4_reason_save_plan_offline" };
  const { status } = state.resources.plans;
  if (status !== "ready") return status === "error" || status === "empty"
    ? { reason: "Can't save because your plans didn't load. Choose Try again.", reasonKey: "v4_reason_save_plan_unavailable" }
    : { reason: "Can't save until your plans finish loading.", reasonKey: "v4_reason_save_plan_loading" };
  return state.command === "starting" || state.command === "settling" || state.activity === "stopping" ? ROBOT_BUSY : null;
};

const stoppable = (state: WorkspaceState): boolean =>
  hasStoppableWork(state) && state.command !== "settling" && state.resources.entry?.stopSettlePending !== true;

export const motionBlockReason = (state: WorkspaceState): Reason => {
  // Stop is the Now bar's; the space keeps its action and says what frees it.
  // A photo trip, a drive to a room or the dock, and a command nobody confirmed, are not a clean.
  if (stoppable(state)) {
    if (!hasKnownWork(state)) {
      return { reason: "Waiting for the robot to answer.", reasonKey: "v4_check_matic" };
    }
    const driving = state.activity === "returning" || state.goingTo === "photo";
    return driving && !hasStoppableWork({ ...state, unconfirmedStart: false, goingTo: null,
      activity: state.activity === "returning" ? "idle" : state.activity })
      ? ROBOT_BUSY : { reason: "Stop the current clean first.", reasonKey: "v4_reason_stop_clean_first" };
  }
  if (!canEditCoordinates(state)) {
    return { reason: "Waiting for the map to be ready.", reasonKey: "v4_reason_clean_rooms_verification" };
  }
  if (state.resources.entry?.stopSettlePending === true) {
    return { reason: "Waiting for the robot to finish stopping.", reasonKey: "v4_reason_stop_settle_pending" };
  }
  return state.pendingAction === "run-plan"
    ? { reason: "Waiting for Home Assistant to check the next run.", reasonKey: "v4_reason_run_plan_checking" }
    : state.pendingAction === "save-plan"
      ? PLAN_SAVING
      : lastCleanCheck(state) ?? ROBOT_BUSY;
};

const roomsBlockReason = (state: WorkspaceState): Reason =>
  stoppable(state) && hasKnownWork(state) ? ROOMS_BUSY : motionBlockReason(state);

const PLAN_PAUSED: Reason = { reason: "Can't run this plan until you turn it on.", reasonKey: "v4_reason_run_plan_paused" };

const PLAN_PREVIEW: Reason = {
  reason: "Couldn't load plan details",
  reasonKey: "v4_reason_run_plan_preview",
};
const PLAN_IDENTITY: Reason = {
  reason: "Can't run this plan until Home Assistant can match its rooms to the current map.",
  reasonKey: "v4_preview_identity_unavailable",
};
/** Run plan's reason for a preview blocker that names no room; others retry the preview. */
export const PLAN_BLOCKERS: Partial<Record<NextRunPreviewBlocker, Reason>> = {
  cadence_progress_unverified: { reason: "Reset progress to run this plan.", reasonKey: "v4_plan_progress_reset_needed" },
  area_map_changed: { reason: "Can't run this plan until you review its custom areas on the current map.", reasonKey: "v4_preview_area_changed" },
  cadence_identity_unavailable: PLAN_IDENTITY,
  cadence_identity_changed: PLAN_IDENTITY,
  plan_has_no_rooms: { reason: "Can't run this plan until it has at least one room.", reasonKey: "v4_preview_no_rooms" },
  plan_room_limit: { reason: "Can't run this plan until it has 100 rooms or fewer.", reasonKey: "v4_preview_room_limit" },
  invalid_plan: { reason: "Can't run this plan until you open Edit and save it again.", reasonKey: "v4_preview_invalid" },
  room_missing: { reason: "None of this plan's rooms are on the map anymore. Open Edit to move them to their new rooms or choose other rooms.", reasonKey: "v4_preview_room_missing" },
  daily_limit_reached: { reason: "Daily limits reset at midnight.", reasonKey: "v4_daily_limit_blocker" },
  plan_rooms_held: { reason: "Check again when a room is free.", reasonKey: "v4_preview_rooms_held" },
};

export const planBlockReason = (plan: SavedPlan) => {
  if (allRoomsOccupied(plan)) return { reason: "All rooms are occupied", reasonKey: "v4_plan_all_occupied" };
  const preview = plan.nextRunPreview;
  if (preview?.blocker === "daily_limit_reached" && preview.dailyLimitHeldRooms?.some(room => room.reason)) {
    return { reason: "Today's clean count is unavailable", reasonKey: "v4_plan_count_unverified" };
  }
  return preview?.blocker ? PLAN_BLOCKERS[preview.blocker] : undefined;
};

/** One room's blocking schedule reason, most specific first, or null when it can run. */
export const roomBlockReason = (reasons: readonly CadenceReason[], room: string) => {
  const has = (...blocking: CadenceReason[]): boolean => blocking.some((reason) => reasons.includes(reason));
  return has("mop_progress_unverified", "coverage_progress_unverified", "cadence_progress_unverified")
    ? { reason: "Reset {room}'s progress to run this plan.", reasonKey: "v4_reason_plan_room_progress", reasonPlaceholders: { room } }
    : has("identity_changed")
      ? { reason: "Can't run this plan until you review {room}'s cleaning routine on this map.", reasonKey: "v4_reason_plan_room_map", reasonPlaceholders: { room } }
      : has("room_not_on_current_map")
        ? { reason: "Can't run this plan until {room} is on the current map or removed from the plan.", reasonKey: "v4_reason_plan_room_off_map", reasonPlaceholders: { room } }
        : has("shared_schedule_unavailable", "invalid_cadence_policy")
          ? { reason: "Can't run this plan until you fix {room}'s cleaning routine.", reasonKey: "v4_reason_plan_room_schedule", reasonPlaceholders: { room } }
          : has("coverage_requires_vacuum")
            ? { reason: "Can't run this plan until {room} uses a vacuum mode or its vacuum rotation is off.", reasonKey: "v4_reason_plan_room_mode", reasonPlaceholders: { room } }
            : null;
};

/** The first blocking room in saved order, with its reason and a link to it. */
export const roomBlocker = (state: WorkspaceState, plan: SavedPlan) => {
  // A room off the map has no name here and runs skip it, so it never blocks.
  const names = new Map(state.resources.plans.value?.rooms.map((room) => [room.roomId, room.name]));
  const blocking = draftForPlan(plan).rooms.find(({ roomId, cadenceReasons = [] }) =>
    names.has(roomId) && roomBlockReason(cadenceReasons, ""));
  const room = blocking && names.get(blocking.roomId);
  return blocking && room
    ? { ...roomBlockReason(blocking.cadenceReasons ?? [], room), jump: { label: "Review {room}", labelKey: "v4_review_room", labelPlaceholders: { room }, roomId: blocking.roomId } }
    : null;
};

/** A new area drawn on a map that has since changed: its outline can lie somewhere else on the current one. */
const drawnOnOldMap = (state: WorkspaceState): boolean => state.areaDraft.id === null && state.resources.areas.status === "ready"
  && state.areaDraftFloorToken !== null && state.areaDraftFloorToken !== state.resources.areas.value?.floorToken;
const MAP_CHANGED = { reason: "The map changed. Redraw this area on the current map.", reasonKey: "v4_area_map_changed" };

/** Saves the area under review, new or changed. */
export const saveAreaAction = (state: WorkspaceState): PrimaryAction => {
  const editable = canEditCoordinates(state);
  const moved = drawnOnOldMap(state);
  const drawn = state.draw.circles.length > 0;
  const named = state.areaDraft.name.trim().length > 0;
  const label = state.areaDraft.canRebind || state.areaDraft.status === "review"
    ? { label: "Confirm area on current map", labelKey: "v4_action_confirm_area_binding" }
    : { label: "Save area", labelKey: "v4_action_save_area" };
  return {
    id: "save-area", ...label, kind: "primary", enabled: editable && drawn && !moved && named,
    ...(!editable ? { reason: "Can't save until Home Assistant can confirm this map.", reasonKey: "v4_reason_save_area_map" }
      : !drawn ? { reason: "Can't save until you draw the area.", reasonKey: "v4_reason_save_area_draw" }
        : moved ? MAP_CHANGED
        : !named ? { reason: "Enter a name to save this area.", reasonKey: "v4_reason_save_area_details" } : {}),
  };
};

const runWorkflowAction = (state: WorkspaceState): PrimaryAction | NoButtonAction => {
  const waiting = state.workflow === "plan" && state.planView === "edit" ? saveWaits(state) : null;
  if (waiting) return { id: "save-plan", label: "Save", labelKey: "v4_action_save_plan", kind: "primary", enabled: false, ...waiting };
  if ((state.workflow === "plan" || state.workflow === "rooms") && state.resources.plans.status !== "ready") {
    const unavailable = state.resources.plans.status === "error" || state.resources.plans.status === "empty";
    return unavailable
      ? disabledAction("plans-unavailable", "Rooms and plans unavailable",
        "Load the room and plan list before choosing a cleaning action.",
        "v4_plans_unavailable_action", "v4_plans_required_reason")
      : disabledAction("plans-unavailable", "Loading rooms and plans…",
        "Load the room and plan list before choosing a cleaning action.",
        "v4_loading_rooms_plans", "v4_plans_required_reason");
  }
  if (state.workflow === "draw" && state.areaDraft.zone) {
    return zoneAction(state, state.areaDraft.zone, drawnOnOldMap(state), !canStartMotion(state) ? heldReasonKey(state) ?? motionBlockReason(state)
      : canEditCoordinates(state) ? null : { reason: "Wait for Home Assistant to confirm the current map.", reasonKey: "v4_zone_wait_map" });
  }
  if (state.workflow === "draw") {
    const oneTime = state.areaDraft.id === null && state.areaOrigin === "home";
    const hasCoverage = state.draw.circles.length > 0 && (!state.draw.outline || state.draw.outline.closed);
    const editable = canEditCoordinates(state);
    const mapReason = oneTime
      ? { reason: "Wait for Home Assistant to confirm the current map before cleaning.", reasonKey: "v4_area_review_wait_map" }
      : { reason: "Can't save until Home Assistant can confirm this map.", reasonKey: "v4_reason_save_area_map" };
    return {
      id: "review-area",
      ...(state.areaDraft.id !== null ? { label: "Done", labelKey: "v4_action_done_outline" }
        : oneTime ? { label: "Review", labelKey: "v4_action_review_area_once" }
          : { label: "Name and save", labelKey: "v4_action_review_area" }),
      kind: "primary",
      enabled: hasCoverage && editable,
      ...(editable ? {} : mapReason),
    };
  }
  if (state.workflow === "rooms") {
    const preview = admittedManualRoomPreview(state)?.preview;
    const selected = state.selection.roomIds.length;
    const count = preview?.dailyLimitHeldRooms?.length ? preview.rooms.length : selected;
    const ready = canStartMotion(state) && selected > 0 && !!preview?.rooms.length && !preview.blocker;
    return {
      id: "clean-rooms",
      ...(count === 0 ? { label: "Clean rooms", labelKey: "v4_action_clean_rooms" }
        : count === 1 ? { label: "Clean 1 room", labelKey: "v4_action_clean_rooms_count_one" }
        : { label: "Clean {count} rooms", labelKey: "v4_action_clean_rooms_count", labelPlaceholders: { count } }),
      kind: "primary",
      enabled: ready,
      ...(ready ? {} : !selected ? { reason: "Select a room to start cleaning.", reasonKey: "v4_reason_clean_rooms_empty" }
        : !canStartMotion(state) ? roomsBlockReason(state)
          : state.manualRoomPreview.status === "error" ? { reason: "Can't start until Home Assistant checks the room settings.", reasonKey: "v4_reason_room_preview_unavailable" }
            : preview?.blocker === "daily_limit_reached" ? preview.dailyLimitHeldRooms?.some(room => room.reason)
              ? { reason: "Couldn't confirm today's clean count.", reasonKey: "v4_daily_limit_unverified" }
              : { reason: "Daily limits reset at midnight.", reasonKey: "v4_daily_limit_blocker" }
            : preview?.blocker ? { reason: "Can't start until you change the settings noted above.", reasonKey: "v4_reason_room_preview_blocked" }
              : { reason: "Waiting for the room settings check.", reasonKey: "v4_reason_room_preview_loading" }),
    };
  }
  if (state.workflow === "plan") {
    if (state.planView === "edit" || state.planDraft.dirty || !state.planDraft.id) {
      const legacyReduction = isLegacyPlanReduction(state, state.planDraft.rooms);
      const withinRoomLimit = state.planDraft.rooms.length <= MAX_ROOM_SEQUENCE_SIZE || legacyReduction;
      const editable = canEditCoordinates(state);
      const areaAttention = state.planDraft.dirty && Boolean(state.resources.areas.value?.areas
        .some((area) => area.status !== "current" && state.planDraft.areas.some(({ areaId }) => areaId === area.id)));
      const named = Boolean(state.planDraft.name.trim());
      const hasTargets = state.planDraft.rooms.length > 0 || state.planDraft.areas.length > 0;
      const enabled = editable && named && hasTargets
        && withinRoomLimit && !areaAttention && state.command !== "pending";
      return {
        id: "save-plan",
        ...(state.planDraft.id && !state.planDraft.dirty ? { label: "Done", labelKey: "v4_action_done" }
          : { label: "Save", labelKey: "v4_action_save_plan" }),
        kind: "primary",
        enabled,
        ...(enabled ? {} : state.command === "pending" ? PLAN_SAVING : !editable
          ? { reason: "Waiting for the map to be ready.", reasonKey: "v4_reason_save_plan_map" }
          : !withinRoomLimit ? { reason: "Can't save until the plan has 100 rooms or fewer.", reasonKey: "v4_reason_save_plan_room_limit" }
            : areaAttention ? { reason: "Can't save until you remove the custom areas that need attention.", reasonKey: "v4_reason_save_plan_areas" }
              : !named && !hasTargets ? { reason: "Name your plan and choose at least one room or custom area.", reasonKey: "v4_reason_save_plan" }
                : !named ? { reason: "Enter a plan name.", reasonKey: "v4_reason_plan_name" }
                  : { reason: "Choose at least one room or custom area.", reasonKey: "v4_reason_plan_targets" }),
      };
    }
    const plan = state.resources.plans.value?.plans.find((candidate) => candidate.id === state.planDraft.id);
    const blocker = plan?.nextRunPreview?.blocker;
    const previewReady = Boolean(plan?.nextRunPreview && !blocker && /^[0-9a-f]{64}$/u.test(plan.nextRunPreview.previewToken ?? ""));
    return {
      id: "run-plan", label: "Run plan", labelKey: "v4_action_run_plan", kind: "primary",
      enabled: canStartMotion(state) && state.planDraft.enabled && previewReady,
      ...(!canStartMotion(state) ? motionBlockReason(state) : !state.planDraft.enabled ? PLAN_PAUSED
        : previewReady ? {} : (plan && blocker && (roomBlocker(state, plan) ?? planBlockReason(plan))) || PLAN_PREVIEW),
    };
  }
  if (state.workflow === "areaReview") {
    if (state.areaDraft.dirty || state.draw.dirty || !state.areaDraft.id || state.areaDraft.canRebind) {
      const editable = canEditCoordinates(state);
      const drawn = state.draw.circles.length > 0;
      if (state.areaDraft.id === null && state.areaOrigin === "home") {
        const floorToken = state.resources.areas.value?.floorToken;
        const mapReviewed = state.resources.areas.status === "ready"
          && Boolean(floorToken) && state.areaDraftFloorToken === floorToken;
        return {
          id: "clean-area-once", label: "Clean once", labelKey: "v4_clean_area_once", kind: "primary",
          enabled: editable && drawn && mapReviewed && canStartMotion(state),
          ...(!editable ? { reason: "Wait for Home Assistant to confirm the current map before cleaning.", reasonKey: "v4_area_review_wait_map" }
            : !drawn ? { reason: "Draw an area to clean it.", reasonKey: "v4_reason_run_area_draw" }
              : drawnOnOldMap(state) ? MAP_CHANGED
                : !mapReviewed ? { reason: "Wait for Home Assistant to confirm the current map before cleaning.", reasonKey: "v4_area_review_wait_map" }
                  : canStartMotion(state) ? {} : motionBlockReason(state)),
        };
      }
      return saveAreaAction(state);
    }
    const current = state.areaDraft.status === "current";
    return {
      id: "run-area", label: "Clean this area", labelKey: "v4_action_run_area", kind: "primary",
      enabled: current && canStartMotion(state),
      ...(!current ? { reason: "Can't clean this area until you redraw it.", reasonKey: "v4_reason_run_area" }
        : canStartMotion(state) ? {}
          // A clean under way outranks a write or a Pause in flight: Stop is what frees it.
          : state.activity === "cleaning" || state.activity === "paused" || isRefilling(state) ? motionBlockReason(state)
            : heldReasonKey(state) ?? motionBlockReason(state)),
    };
  }
  return noButton("choose-cleaning");
};

/** Workflow actions are resolved only after the optional workflow module is ready. */
export const selectPrimaryAction = (state: WorkspaceState): PrimaryAction | NoButtonAction =>
  selectGlobalPrimaryAction(state) ?? runWorkflowAction(state);

export const workflowCopy = (state: WorkspaceState, localize?: Localize): {
  readonly title: string;
  readonly description: string;
} => {
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string => translate(localize, key, fallback, placeholders);
  switch (state.workflow) {
    case "rooms": return { title: t("v4_choose_rooms", "Choose rooms"), description: "" };
    case "draw": return { title: state.areaDraft.zone ? t("v4_zone_add", "Add a zone") : t("v4_draw_area", "Draw an area"), description: "" };
    case "plans": return { title: t("v4_space_plans", "Plans"), description: "" };
    case "areas": return { title: state.areaOrigin === "home" ? t("v4_home_clean_area", "Clean an area") : t("v4_custom_areas", "Custom areas"), description: "" };
    case "plan": return { title: !state.planDraft.id ? t("v4_new_plan", "New plan") : state.planDraft.name.trim() || t("v4_edit_plan", "Edit plan"), description: "" };
    case "areaReview": {
      const draft = state.areaDraft;
      if (draft.id === null) return { title: t("v4_review_area", "Review area"), description: state.areaOrigin === "home"
        ? t("v4_review_area_once_detail", "Clean this area once, or name it to save it for later.")
        : t("v4_review_area_detail", "Check its coverage and cleaning settings.") };
      return { title: draft.canRebind || draft.status === "review" ? t("v4_check_area", "Check {name}", { name: draft.name }) : draft.name, description: "" };
    }
    case "history": return { title: t("v4_map_history", "Map history"), description: state.dataMode === "history" && state.activity === "cleaning"
      ? t("v4_saved_map_no_live_coverage", "This saved map doesn't show the current clean's coverage.")
      : t("v4_map_history_detail", "Saved maps don't show the robot's current location.") };
    case "robot": return { title: t("v4_robot_settings", "Robot settings"), description: "" };
    case "runs": return { title: t("v4_space_activity", "Activity"), description: "" };
    case "photos": return { title: t("v4_photos", "Photos"), description: "" };
    case "none": return { title: "", description: "" };
  }
};

// A translated sentence with the room it names isolated in <bdi>.
const named = (t: Translate, key: string, fallback: string, values?: Readonly<Record<string, string | number>>) => {
  const room = values?.room;
  if (room === undefined) return t(key, fallback, values);
  const [before, after] = t(key, fallback, { ...values, room: "\u0000" }).split("\u0000");
  return html`${before}<bdi>${room}</bdi>${after}`;
};

/**
 * A disabled action's reason, and under the primary the link that opens the
 * room it names.
 */
export const actionReason = (t: Translate, action: PrimaryAction, link: boolean, emit: (intent: WorkspaceIntent) => void) => {
  // Rooms already shows these above its rows: an empty choice, a busy robot,
  // and a failed check with its Try again.
  if (action.reasonKey === "v4_reason_clean_rooms_empty" || action.reasonKey === ROOMS_BUSY.reasonKey
    || action.reasonKey === "v4_reason_room_preview_unavailable") {
    return html`<span class="ms-sr-only">${t(action.reasonKey, action.reason ?? "")}</span>`;
  }
  if (link && action.reasonKey === "v4_daily_limit_unverified") {
    return html`${t(action.reasonKey, action.reason ?? "")} <button type="button" class="ms-btn action-jump"
      @click=${() => emit({ type: "retry-room-preview" })}>${t("v4_retry", "Try again")}</button>`;
  }
  // A turned-off plan turns on from Run in one write (catalog-writes.ts setPlanEnabled).
  if (link && action.reasonKey === PLAN_PAUSED.reasonKey) {
    return html`${t(action.reasonKey, action.reason ?? "")} <button type="button" class="ms-btn ms-btn--secondary"
      @click=${() => emit({ type: "set-plan-enabled", enabled: true })}>${t("v4_turn_on_plan", "Turn on")}</button>`;
  }
  const jump = link ? action.jump : undefined;
  return html`${named(t, action.reasonKey ?? "", action.reason ?? "", action.reasonPlaceholders)}${jump ? html` <button
    class="ms-btn action-jump"
    type="button"
    @click=${() => emit({ type: "set-plan-view", view: "edit", roomId: jump.roomId })}
  ><span>${named(t, jump.labelKey, jump.label, jump.labelPlaceholders)}</span></button>` : nothing}`;
};
