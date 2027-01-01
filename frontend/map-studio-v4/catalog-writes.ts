import { dailyLimitValue } from "./daily-limit-value";
import { sharedRulePlans } from "./shared-room-rules";
// Plan, area, robot-setting and queue writes. effects.ts loads this module
// only when one of those controls is used, keeping it out of startup.
import { notice, type DeleteSharedCadenceAction, type HassProjection, type PlanDraft, type PlanOrigin, type ResetCadenceAction, type RobotSettingAction, type WorkspaceNotice, type WorkspaceState } from "./contracts";
import { boundedString, objectValue, type AreasCatalog, type PlansCatalog, type NextRunPreview, type Unchecked } from "./backend-contracts";
import type * as wire from "./backend-schema";
import { BackendError, type MaticBackend } from "./backend";
import { canEditCoordinates, canStartMotion, initialWorkspaceState, draftForPlan, hasStoppableWork, sharedCadenceDeleteRequestIsCurrent, type WorkspaceStore } from "./state";
import { isAbort } from "./shared-primitives";
import { QueueActionController } from "./queue-action-controller";
import { quoted } from "./quotes";
import { settingValue, tiptoeState } from "./robot-setting-values";

interface CatalogWorkflowActions {
  loadPlans(options?: { force?: boolean; inPlace?: boolean; onError?: () => void }): Promise<PlansCatalog | null>;
  loadAreas(options?: { reconcileDraft?: boolean }): Promise<AreasCatalog | null>;
  selectPlan(planId: string | null, preserveNotice?: boolean, origin?: PlanOrigin): void;
  selectArea(areaId: string | null): void;
}

/** Construct the queue controller after this deferred module has loaded. */
export const createQueueActionController = (
  options: import("./queue-action-controller").QueueActionControllerOptions,
): import("./queue-action-controller").QueueActionController => new QueueActionController(options);

const parseSavedPlanId = (value: unknown): string => {
  const result = objectValue(value, "invalid-plan-save-response");
  const response = objectValue(result.response, "invalid-plan-save-response");
  const plan = objectValue(response.plan, "invalid-plan-save-response");
  return boundedString(plan.id, 128, "invalid-plan-save-response");
};

/** Shared guards and parsers used by deferred catalog and queue writes. */
export interface CatalogWriteHelpers {
  readonly notice: typeof import("./contracts").notice;
  readonly parseSavedPlanId: typeof parseSavedPlanId;
  readonly BackendError: typeof import("./backend").BackendError;
  readonly isAbort: (error: unknown) => boolean;
  readonly canEditCoordinates: typeof import("./state").canEditCoordinates;
  readonly canStartMotion: typeof import("./state").canStartMotion;
  readonly initialWorkspaceState: typeof import("./state").initialWorkspaceState;
  readonly draftForPlan: typeof import("./state").draftForPlan;
  readonly hasStoppableWork: typeof import("./state").hasStoppableWork;
  readonly sharedDeleteCurrent: typeof import("./state").sharedCadenceDeleteRequestIsCurrent;
}

export const catalogWriteHelpers: CatalogWriteHelpers = {
  notice, parseSavedPlanId, BackendError, isAbort, canEditCoordinates, canStartMotion, initialWorkspaceState, draftForPlan, hasStoppableWork,
  sharedDeleteCurrent: sharedCadenceDeleteRequestIsCurrent,
};

/** Refused starts and trips home; keep their copy in this deferred module. */
const COVERAGE_GUARD_NOTICES: Readonly<Record<string, readonly [string, string]>> = {
  coverage_identity_unavailable: ["v4_notice_coverage_task_unknown", "Home Assistant can't confirm the current clean, so check the robot first."],
  coverage_activity_unavailable: ["v4_notice_coverage_activity_unknown", "Home Assistant can't confirm whether the robot is cleaning, so check it first."],
  coverage_native_session_active: ["v4_notice_coverage_robot_busy", "The robot is already cleaning, so wait for it to finish."],
  coverage_identity_changed: ["v4_notice_coverage_task_changed", "The clean changed while starting, so check the robot first."],
  daily_room_limit_reached: ["v4_notice_start_daily_limit", "The daily clean limit was reached, so nothing was sent."],
  dock_held_by_alert: ["v4_notice_dock_held", "The robot still holds its clean. Fix what it reports, press Resume in the Matic app, then send it home."],
  dock_held_by_problem: ["v4_notice_dock_problem", "The robot reports a problem, so it can't go home. Fix it, then try again."],
  robot_busy: ["v4_notice_robot_busy", "The robot is busy, so nothing was sent. Try again when it's done."],
  mapping_floor_known: ["v4_notice_floor_known", "The robot already has a map of this floor, so nothing was sent."],
  mapping_place_known: ["v4_notice_floor_known", "The robot already has a map of this floor, so nothing was sent."],
  mapping_floor_changed: ["v4_notice_floor_changed", "The robot moved to another floor, so nothing was sent."],
  photos_before_clean_ended: ["v4_notice_photos_before_ended", "The clean didn't start. Check the robot's location and task. Try again when it's docked."],
  spot_map_changed: ["v4_notice_start_map_changed", "The map changed, so nothing was sent. Tap the spot again."],
  spot_outside_room: ["v4_notice_start_map_changed", "The map changed, so nothing was sent. Tap the spot again."],
  stain_in_no_go_zone: ["v4_notice_stain_near_no_go", "The circle reaches a no-go zone or stairs, so nothing was sent. Make it smaller or move it."],
  viewpoint_zones_unavailable: ["v4_notice_start_zones_unknown", "The robot's no-go zones can't be read right now, so nothing was sent. Try again in a minute."],
};

export const coverageGuardNotice = (
  makeNotice: CatalogWriteHelpers["notice"],
  error: unknown,
): WorkspaceNotice | null => {
  const { translation_domain: domain, translation_key: key } = (error ?? {}) as Record<string, unknown>;
  if (domain !== "matic_robot" || typeof key !== "string" || !Object.hasOwn(COVERAGE_GUARD_NOTICES, key)) return null;
  const copy = COVERAGE_GUARD_NOTICES[key];
  return copy ? makeNotice("error", copy[0], copy[1]) : null;
};

/**
 * One write, as EffectController started it. The write belongs to the moment
 * it was asked for: `state` is the workspace then, and `signal` is its
 * mutation resource, taken then, so a floor, entry or user change cancels it
 * whether the module or the request is still loading.
 */
export interface CatalogWriteContext {
  readonly state: WorkspaceState;
  readonly signal: AbortSignal;
  readonly store: WorkspaceStore;
  readonly backend: MaticBackend;
  readonly effects: CatalogWorkflowActions;
  readonly helpers: CatalogWriteHelpers;
  /** The write's failure notice; effects.ts shows the same one if this module fails to load. */
  readonly failure: WorkspaceNotice;
  /** The live projection; a completion for an older entry or user changes nothing. */
  projection(): HassProjection | null;
  disposed(): boolean;
  /** Cross the outbound mutation boundary; acknowledgement keeps its owner. */
  markSent(): void;
  /** Gives back the mutation resource before the write's own follow-up reads finish. */
  release(): void;
  /** Says once that the write was saved; effects.ts says "not saved" for any other end. */
  settled(saved: boolean): void;
}

/**
 * A finished write gives the command back only while it still holds it: a
 * Stop, Pause or Resume pressed during the write owns the command from then on.
 */
const writeDone = (store: WorkspaceStore): { readonly command?: "idle" } =>
  store.value.command === "pending" ? { command: "idle" } : {};

// A save sends the draft it captured when asked for. The editor stays open
// while this module loads, so by the time it runs the user may have edited,
// discarded or left that draft; sending it then would save what they no
// longer have. Deletes and the Run switch send no draft and keep their rules.
const draftIsLive = (captured: WorkspaceState, live: WorkspaceState): boolean => live.workflow === captured.workflow
  && live.planDraft === captured.planDraft && live.areaDraft === captured.areaDraft
  && live.draw.circles === captured.draw.circles && live.draw.outline === captured.draw.outline;

export const setDailyRoomLimit = async (context: CatalogWriteContext, roomId: string, limit: number | null): Promise<void> => {
  const { state, store, signal, backend } = context;
  const catalog = state.resources.plans.value;
  const owner = state.owner;
  const sameOwner = (): boolean => !context.disposed() && !signal.aborted
    && store.value.owner?.entryKey === owner?.entryKey && store.value.owner?.userKey === owner?.userKey;
  const current = () => sameOwner() && store.value.resources.plans.value?.floorToken === catalog?.floorToken;
  if (!catalog?.entryId || !catalog.floorToken || !catalog.rooms.some((room) => room.roomId === roomId) || !current()
    || !context.helpers.canEditCoordinates(store.value)) return;
  store.dispatch({ type: "result", command: "pending", notice: context.helpers.notice("info", "v4_notice_saving", "Saving…") });
  const saving = store.value.notice;
  try {
    context.markSent();
    await backend.setDailyRoomLimit(catalog.entryId, catalog.floorToken, roomId, limit, signal);
  } catch {
    // A dropped response does not tell us whether the limit was stored.
    // Read it back once, without repeating the write.
  }
  const refreshed = current() ? await context.effects.loadPlans({ force: true, inPlace: true }) : null;
  if (!sameOwner()) return;
  if (!current()) {
    store.dispatch({ type: "result", ...writeDone(store), ...(store.value.notice === saving ? { notice: null } : {}) });
    context.settled(false);
    return;
  }
  const room = refreshed?.rooms.find(candidate => candidate.roomId === roomId);
  const confirmed = Boolean(room && refreshed?.floorToken === catalog.floorToken
    && dailyLimitValue(room.dailyLimit) === limit);
  const notice = confirmed
    ? context.helpers.notice("success", "v4_daily_limit_saved", "Daily limit saved")
    : room?.dailyLimitLocked ? null : context.failure;
  store.dispatch({
    type: "result", ...writeDone(store),
    ...(store.value.notice === saving ? { notice } : {}),
    manualRoomPreview: { status: "idle", value: null, problem: null },
  });
  context.settled(confirmed);
};

/** Change an existing robot setting through its entity; never store it in a room or plan draft. */
export const setRobotSetting = async (context: CatalogWriteContext, action: RobotSettingAction): Promise<void> => {
  const { state, store, signal, backend } = context;
  const key = action.setting;
  const setting = settingValue(state, key);
  const projection = context.projection();
  const current = (): boolean => !context.disposed() && !signal.aborted
    && context.projection()?.entryKey === projection?.entryKey
    && context.projection()?.userKey === projection?.userKey;
  // A borrowed Tiptoe window is being restored; Home Assistant refuses changes until it is.
  if (!setting || setting.value === null || setting.value === action.value || !projection || !current()
    || settingValue(projection, key)?.entityId !== setting.entityId
    || key.startsWith("tiptoe") && tiptoeState(state)?.restoring
    || !store.value.host.administrator || context.helpers.hasStoppableWork(store.value)
    || settingValue(store.value, key)?.value !== setting.value) return;
  const { value } = action;
  store.dispatch({ type: "result", command: "pending", pendingAction: `setting:${key}`, notice: null });
  try {
    context.markSent();
    await (typeof value === "boolean"
      ? backend.service("switch", value ? "turn_on" : "turn_off", {}, setting.entityId, { acknowledgementTimeout: "mutation" })
      : key === "cleaning_mode" || key === "coverage_setting"
        ? backend.service("select", "select_option", { option: value }, setting.entityId, { acknowledgementTimeout: "mutation" })
        : key === "water_flow"
          ? backend.service("number", "set_value", { value: Number(value) }, setting.entityId, { acknowledgementTimeout: "mutation" })
          : backend.service("time", "set_value", { time: `${value}:00` }, setting.entityId, { acknowledgementTimeout: "mutation" }));
    if (!current()) return;
    // HA's service acknowledgement can precede its state_changed delivery.
    // Keep the last observed value until the selected entity confirms it.
    const confirmed = await new Promise<boolean>((resolve) => {
      let done = false;
      let unsubscribe = (): void => {};
      const finish = (matched: boolean): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        unsubscribe();
        resolve(matched);
      };
      const abort = (): void => finish(false);
      const timer = window.setTimeout(() => finish(false), 5_000);
      signal.addEventListener("abort", abort, { once: true });
      unsubscribe = store.subscribe((live) => {
        const reported = settingValue(live, key);
        if (!current() || !live.host.connected || !live.host.administrator || !live.host.robotConnected
          || reported?.entityId !== setting.entityId || reported.value === null) finish(false);
        else if (reported.value === value) finish(true);
      });
      if (done) unsubscribe();
    });
    if (current()) store.dispatch({ type: "result", ...writeDone(store), notice: confirmed ? null : context.failure });
    context.settled(confirmed && current());
  } catch (error) {
    if (!context.helpers.isAbort(error) && current()) store.dispatch({ type: "result", ...writeDone(store), notice: context.failure });
  }
};

/** Let the robot divide its floor into rooms again; its own status then says that it does. */
export const labelRooms = async (context: CatalogWriteContext): Promise<void> => {
  const { store, signal } = context;
  const { vacuumEntityId, entryKey } = context.projection() ?? {};
  const current = (): boolean => !context.disposed() && !signal.aborted && context.projection()?.entryKey === entryKey;
  if (!vacuumEntityId || !current() || !context.helpers.canStartMotion(store.value)) return;
  store.dispatch({ type: "result", command: "pending", pendingAction: "label-rooms", notice: null });
  try {
    context.markSent();
    await context.backend.service("matic_robot", "regenerate_room_labels", {}, vacuumEntityId, { acknowledgementTimeout: "mutation" });
    if (!current()) return;
    store.dispatch({ type: "result", ...writeDone(store) });
    context.settled(true);
  } catch (error) {
    if (!context.helpers.isAbort(error) && current()) store.dispatch({ type: "result", ...writeDone(store),
      notice: coverageGuardNotice(context.helpers.notice, error) ?? context.failure });
  }
};

export const saveArea = async (context: CatalogWriteContext): Promise<void> => {
  const { state, signal, store, backend, effects } = context;
  const { notice, canEditCoordinates, isAbort } = context.helpers;
  const entry = state.resources.entry;
  const draft = state.areaDraft;
  if (!entry || !canEditCoordinates(state) || !draft.name.trim() || !state.draw.circles.length) return;
  if (!draftIsLive(state, store.value)) return;
  const current = (): boolean => !context.disposed() && !signal.aborted;
  store.dispatch({ type: "result", command: "pending", notice: notice("info", "v4_notice_area_saving", "Saving area…") });
  try {
    context.markSent();
    const id = await backend.saveArea(entry.areasUrl, {
      areaId: draft.id,
      name: draft.name.trim(),
      circles: state.draw.circles,
      outline: state.draw.outline ?? null,
      cleaningMode: draft.cleaningMode,
      coverageSetting: draft.coverageSetting,
    }, signal);
    if (!current()) return;
    const latest = store.value;
    const sameDraft = latest.areaDraft === draft
      && latest.draw.circles === state.draw.circles && latest.draw.outline === state.draw.outline
      && latest.selection.entryId === state.selection.entryId
      && (latest.workflow === "draw" || latest.workflow === "areaReview");
    const savedDraft = sameDraft ? {
      ...draft, id, name: draft.name.trim(), status: "current" as const, canRebind: false, dirty: false,
    } : null;
    // The write acknowledgement is the save boundary. Refreshing the list
    // must not leave a successfully saved draft dirty or restore it after Back.
    store.dispatch({
      type: "transition",
      ...writeDone(store), notice: notice("success", "v4_notice_area_saved", "Area saved"),
      ...(savedDraft ? {
        dialog: latest.dialog === "discardDraft" ? null : latest.dialog,
        selection: { areaId: id },
        areaDraft: savedDraft,
        draw: { ...latest.draw, dirty: false, strokeCount: 0, undo: [], redo: [], outlineUndo: [], outlineRedo: [] },
      } : {}),
    });
    context.settled(true);
    const areas = await effects.loadAreas({ reconcileDraft: false });
    const refreshed = store.value;
    if (current() && savedDraft && refreshed.areaDraft === savedDraft
      && !refreshed.draw.dirty
      && (refreshed.workflow === "draw" || refreshed.workflow === "areaReview")
      && refreshed.selection.entryId === state.selection.entryId
      && areas && refreshed.resources.areas.value === areas
      && areas.areas.some((area) => area.id === id)) effects.selectArea(id);
  } catch (error) {
    if (isAbort(error) || !current()) return;
    store.dispatch({ type: "result", ...writeDone(store), notice: context.failure });
  }
};

/** The plan names in an area-delete conflict, or null when the body is not one. */
const conflictPlans = (body: unknown): string[] | null => {
  const plans = (body as Unchecked<wire.AreaInUse> | null)?.plans;
  return Array.isArray(plans) && plans.length > 0 && plans.length <= 256
    && plans.every((name) => typeof name === "string" && name.trim() && name.length <= 128)
    ? plans as string[]
    : null;
};

export const deleteArea = async (context: CatalogWriteContext): Promise<void> => {
  const { state, signal, store } = context;
  const { notice, canEditCoordinates, isAbort } = context.helpers;
  const entry = state.resources.entry;
  const areaId = state.selection.areaId;
  if (!entry || !areaId || !canEditCoordinates(state)) return;
  const current = (): boolean => !context.disposed() && !signal.aborted;
  store.dispatch({ type: "result", command: "pending", notice: null });
  try {
    context.markSent();
    const conflict = await context.backend.deleteArea(entry.areasUrl, areaId, signal);
    if (!current()) return;
    if (conflict !== undefined) {
      // Nothing was deleted: the area is all these plans clean, so they change first.
      const plans = conflictPlans(conflict);
      if (!plans) throw new context.helpers.BackendError("area-delete-failed", 409);
      const names = new Intl.ListFormat(state.locale, { type: "conjunction" }).format(plans.map((name) => quoted(state.locale, name)));
      store.dispatch({
        type: "result",
        ...writeDone(store),
        notice: plans.length === 1
          ? notice("error", "v4_notice_area_in_plans_one", "This is the only area in {plans}. Add a room or another area to that plan first.", { plans: names })
          : notice("error", "v4_notice_area_in_plans", "This is the only area in {plans}. Add a room or another area to each plan first.", { plans: names }),
      });
      return;
    }
    store.dispatch({ type: "result", ...writeDone(store), notice: notice("success", "v4_notice_area_deleted", "Area deleted") });
    // Return to the list that opened the deleted area.
    const latest = store.value;
    if (latest.workflow === "areaReview" && latest.selection.areaId === areaId && latest.selection.entryId === state.selection.entryId) {
      context.effects.selectArea(null);
      store.dispatch({ type: "transition", workflow: latest.areaFromList ? "areas" : "none" });
    }
    await context.effects.loadAreas();
    // Home Assistant took the area out of every plan that cleaned it.
    if (current()) await context.effects.loadPlans({ force: true, inPlace: true });
  } catch (error) {
    if (!isAbort(error) && current()) store.dispatch({ type: "result", ...writeDone(store), notice: context.failure });
  }
};

export const savePlan = async (context: CatalogWriteContext): Promise<void> => {
  const { state, store, effects } = context;
  const { notice, canEditCoordinates, parseSavedPlanId, BackendError } = context.helpers;
  const draft = state.planDraft;
  const plans = state.resources.plans.value;
  // A plan of custom areas alone has no rooms and still saves.
  if (!plans || !draft.name.trim() || (!draft.rooms.length && !draft.areas.length) || !canEditCoordinates(state)) return;
  if (!draftIsLive(state, store.value)) return;
  let savedId = draft.id;
  const request = planSaveRequest(draft);
  const saved = await serviceMutation(context, "save_plan", request, notice("success", "v4_notice_plan_saved", "Plan saved"), (response) => {
    const acknowledgedId = response === undefined && draft.id ? draft.id : parseSavedPlanId(response);
    if (draft.id && acknowledgedId !== draft.id) throw new BackendError("invalid-plan-save-response");
    savedId = acknowledgedId;
  }, (error) => {
    const { translation_domain: domain, translation_key: key } = (error ?? {}) as Record<string, unknown>;
    if (domain === "matic_robot" && key === "plan_already_exists") {
      return notice("error", "v4_plan_name_taken", "A plan already uses this name. Choose another name.");
    }
    if (domain === "matic_robot" && key === "plan_name_unusable") {
      return notice("error", "v4_plan_name_invalid", "Use letters or numbers in the plan name.");
    }
    return context.failure;
  });
  if (saved) {
    // A save may finish after Back/discard or after another editor opens.
    // Refresh the catalog in every case, but reconcile only the same draft.
    // Rooms and areas the save took out are gone from the plan: their parked
    // settings must not come back if the refresh fails and one is ticked again.
    const savedDraft = store.value.workflow === "plan"
      && store.value.planDraft === draft ? { ...draft, id: savedId, dirty: false, parkedRooms: [], parkedAreas: [] } : null;
    if (savedDraft) {
      store.dispatch({ type: "transition", planDraft: savedDraft, selection: { planId: savedId } });
      // The saved draft is clean, so the plan returns to Run.
      store.dispatch({ type: "set-plan-view", view: "run" });
    }
    context.settled(true);
    const catalog = await refreshPlansAfterWrite(context);
    if (savedDraft && store.value.workflow === "plan"
      && store.value.planDraft === savedDraft
      && store.value.selection.entryId === state.selection.entryId
      && catalog && store.value.resources.plans.value === catalog) {
      if (savedId && catalog.plans.some((plan) => plan.id === savedId)) effects.selectPlan(savedId, true);
    }
  }
};

export const deletePlan = async (context: CatalogWriteContext): Promise<void> => {
  const { state, store } = context;
  const planId = state.selection.planId;
  const entryId = state.selection.entryId;
  if (!planId) return;
  const writer = planWriter(context);
  if (!writer || !context.helpers.canEditCoordinates(state)) return;
  const pending = context.helpers.notice("info", "v4_notice_deleting_plan", "Deleting plan…");
  const success = context.helpers.notice("success", "v4_notice_plan_deleted", "Plan deleted");
  store.dispatch({ type: "result", command: "pending", pendingAction: "save-plan", notice: pending });
  const deleted = await writer.send("delete_plan", { plan: planId });
  if (deleted === null) return;
  if (!deleted) {
    // A missing acknowledgement can follow a successful delete. Never replay it.
    const catalog = await context.effects.loadPlans({ force: true, inPlace: true }).catch(() => null);
    if (!writer.current()) return;
    const removed = catalog && !catalog.plans.some((plan) => plan.id === planId);
    const notice = store.value.notice;
    store.dispatch({
      type: "result", ...writeDone(store),
      ...(notice?.key === pending.key || notice?.key === "v4_notice_plan_removed" ? { notice: removed ? success : context.failure } : {}),
    });
    return;
  }
  store.dispatch({ type: "result", ...writeDone(store), notice: success });
  const current = store.value;
  if (current.selection.entryId === entryId && current.planDraft.id === planId) {
    store.dispatch({
      type: "transition",
      selection: { planId: null },
      planDraft: context.helpers.initialWorkspaceState().planDraft,
    });
    if (current.workflow === "plan") store.dispatch({ type: "transition", workflow: "plans", precisionOpen: false });
  }
  await refreshPlansAfterWrite(context);
};

export const resetRoomCadence = async (context: CatalogWriteContext, action: ResetCadenceAction): Promise<void> => {
  const { state, store } = context;
  const { notice } = context.helpers;
  if (state.selection.planId !== action.planId || state.planDraft.dirty
    || state.dataMode !== "live" || state.command !== "idle"
    || (state.activity !== "idle" && state.activity !== "docked")) return;
  const reset = await serviceMutation(
    context,
    "reset_room_cadence",
    { plan: action.planId, room_id: action.roomId, modes: action.mode === "both" ? ["mop", "coverage"] : [action.mode] },
    action.mode === "both"
      ? notice("success", "v4_notice_reset_schedule", "Progress reset")
      : action.mode === "mop"
        ? notice("success", "v4_notice_reset_mop", "Mop count reset")
        : notice("success", "v4_notice_reset_vacuum", "Vacuum count reset"),
  );
  if (!reset) return;
  const catalog = await refreshPlansAfterWrite(context);
  const latest = store.value;
  if (!context.disposed() && latest.selection.entryId === state.selection.entryId
    && latest.selection.planId === action.planId && !latest.planDraft.dirty
    && catalog && latest.resources.plans.value === catalog) {
    context.effects.selectPlan(action.planId, true);
  }
};

const withoutRoomCadence = <T extends import("./backend-contracts").PlanRoom>(room: T): T => {
  const { cadence: _cadence, cadenceProgress: _progress, cadenceReasons: _reasons, ...rest } = room;
  return rest as T;
};

const sharedDeleteFailure = (helpers: CatalogWriteHelpers, error: unknown): WorkspaceNotice | null => {
  const { translation_domain: domain, translation_key: key } = (error ?? {}) as Record<string, unknown>;
  if (domain !== "matic_robot" || typeof key !== "string") return null;
  switch (key) {
    case "cadence_delete_stale":
      return helpers.notice("warning", "v4_notice_shared_schedule_stale", "The shared routine changed. Reload plans before deleting it.");
    case "cadence_delete_map_changed":
      return helpers.notice("warning", "v4_notice_shared_schedule_map_changed", "These rules belong to another map. Reload the current map and plans.");
    case "cadence_delete_blocked":
      return helpers.notice("warning", "v4_notice_shared_schedule_blocked", "The robot is using these rules. Try again after cleaning.");
    default:
      return null;
  }
};

export const deleteSharedCadence = async (context: CatalogWriteContext, action: DeleteSharedCadenceAction): Promise<void> => {
  const { state, store } = context;
  const live = store.value;
  const catalog = live.resources.plans.value;
  const room = catalog?.rooms.find((candidate) => candidate.roomId === action.roomId);
  const consumers = sharedRulePlans(catalog, action.roomId);
  const request = room && {
    planId: action.planId,
    roomId: action.roomId,
    roomName: room.name,
    expectedToken: action.expectedToken,
    planNames: consumers.map((plan) => plan.name),
  };
  if (!request || state.selection.entryId !== live.selection.entryId
    || !context.helpers.sharedDeleteCurrent(live, request)) {
    store.dispatch({ type: "result", notice: context.helpers.notice("warning", "v4_notice_shared_schedule_changed", "The shared routine changed. Review plans before trying again.") });
    return;
  }
  const failure = context.helpers.notice("error", "v4_notice_shared_schedule_delete_failed", "Couldn't delete the shared routine. Reload plans and try again.");
  let response: unknown;
  let acknowledged = false;
  let uncertain: { completion?: Promise<unknown> } | null = null;
  const owner = context.projection();
  const sending = serviceMutation(
    { ...context, failure },
    "delete_room_schedule",
    { room_id: action.roomId, expected_token: action.expectedToken },
    context.helpers.notice("success", "v4_notice_shared_schedule_deleted", "Shared routine deleted"),
    (value) => { response = value; acknowledged = true; },
    (error) => {
      const rejected = sharedDeleteFailure(context.helpers, error);
      if (rejected) return rejected;
      uncertain = (error ?? {}) as { completion?: Promise<unknown> };
      return context.helpers.notice("warning", "v4_notice_shared_schedule_delete_unknown", "Home Assistant hasn't confirmed deletion. Reload plans after its reply to resume editing.");
    },
  );
  // serviceMutation dispatches synchronously before its first await. Fence
  // that original wire immediately, including entry changes and remounts.
  store.dispatch({ type: "result", planWriteBlock: "pending" });
  const sent = await sending;
  if (!sent) {
    if (!uncertain && !acknowledged) {
      store.dispatch({ type: "result", planWriteBlock: null });
      return;
    }
    // Timeout and disposal do not cancel a transmitted service request. Stop
    // stays available while the outcome is unknown; no write is sent twice.
    if (uncertain) {
      store.dispatch({ type: "result", notice: context.helpers.notice("warning", "v4_notice_shared_schedule_delete_unknown", "Home Assistant hasn't confirmed deletion. Reload plans after its reply to resume editing.") });
      await (uncertain as { completion?: Promise<unknown> }).completion?.catch(() => {});
    }
    // The store outlives a detached controller. Its replacement can release
    // this fence with a fresh read once the original wire has settled.
    store.dispatch({ type: "result", planWriteBlock: "refresh" });
    if (context.disposed()) return;
    const fresh = await context.effects.loadPlans({ force: true });
    if (fresh && context.projection()?.entryKey === owner?.entryKey
      && context.projection()?.userKey === owner?.userKey) {
      const currentRoom = fresh.rooms.find((candidate) => candidate.roomId === action.roomId);
      const latest = store.value;
      const deleted = Boolean(currentRoom && !currentRoom.sharedDeleteToken && !currentRoom.sharedCadence
        && !sharedRulePlans(fresh, action.roomId).length
        && latest.selection.floorId === state.selection.floorId
        && latest.draftFloorOrdinal === state.draftFloorOrdinal && latest.draftMapSessionKey === state.draftMapSessionKey);
      store.dispatch({ type: "result", notice: deleted
        ? context.helpers.notice("success", "v4_notice_shared_schedule_deleted", "Shared routine deleted")
        : context.helpers.notice("warning", "v4_notice_shared_schedule_delete_not_confirmed", "Deletion wasn't confirmed. Review the refreshed plans before trying again.") });
      context.settled(deleted);
    }
    return;
  }
  let refreshed: import("./backend-contracts").PlansCatalog | null = null;
  store.dispatch({ type: "result", command: "pending", pendingAction: "save-plan", planWriteBlock: "refresh" });
  try {
    const payload = response && typeof response === "object" && !Array.isArray(response)
      ? ((response as { response?: unknown }).response ?? response) : null;
    const result = payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload as { room_id?: unknown; affected_plan_ids?: unknown } : null;
    const affectedIds = result?.affected_plan_ids;
    const consumerPlanIds = consumers.map((plan) => plan.id);
    const exactIds = Array.isArray(affectedIds) && affectedIds.length === consumerPlanIds.length
      && affectedIds.every((id) => typeof id === "string")
      && [...affectedIds].sort().join("\0") === [...consumerPlanIds].sort().join("\0");
    const acknowledged = result?.room_id === action.roomId && exactIds;
    const current = store.value;
    const currentCatalog = current.resources.plans.value;
    if (currentCatalog && current.selection.entryId === state.selection.entryId) {
      const affected = new Set(consumerPlanIds);
      const plans = currentCatalog.plans.map((plan) => affected.has(plan.id)
        ? { ...plan, rooms: plan.rooms.map((savedRoom) => savedRoom.roomId === action.roomId && savedRoom.cadence?.scope === "shared"
          ? withoutRoomCadence(savedRoom) : savedRoom) }
        : plan);
      const rooms = currentCatalog.rooms.map((catalogRoom) => {
        if (catalogRoom.roomId !== action.roomId) return catalogRoom;
        const { sharedCadence: _policy, sharedCadenceProgress: _progress, sharedCadenceReasons: _reasons,
          sharedDeleteToken: _token, ...rest } = catalogRoom;
        return rest;
      });
      store.dispatch({
        type: "transition",
        resources: { plans: { ...current.resources.plans, value: { ...currentCatalog, plans, rooms } } },
        ...(current.planDraft.id === action.planId ? {
          planDraft: { ...current.planDraft, rooms: current.planDraft.rooms.map((draftRoom) =>
            draftRoom.roomId === action.roomId && draftRoom.cadence?.scope === "shared" ? withoutRoomCadence(draftRoom) : draftRoom) },
        } : {}),
        ...(!acknowledged ? {
          notice: context.helpers.notice("error", "v4_notice_shared_schedule_delete_unverified", "Home Assistant accepted the change but couldn't confirm which plans were updated. Reload plans before saving."),
        } : {}),
      });
    } else if (!acknowledged) {
      store.dispatch({ type: "result", notice: context.helpers.notice("error", "v4_notice_shared_schedule_delete_unverified", "Home Assistant accepted the change but couldn't confirm which plans were updated. Reload plans before saving.") });
    }
    refreshed = await refreshPlansAfterWrite(context);
  } finally {
    if (!context.disposed() && !context.signal.aborted
      && store.value.selection.entryId === state.selection.entryId && store.value.command === "pending") {
      store.dispatch({ type: "result", command: "idle" });
    }
  }
  const latest = store.value;
  if (refreshed && latest.resources.plans.value === refreshed && !latest.planDraft.dirty
    && latest.selection.entryId === state.selection.entryId && latest.planDraft.id === action.planId) {
    context.effects.selectPlan(action.planId, true);
  }
};

/**
 * The Run switch. It shows the change at once, reads the catalog
 * in place, then saves the plan as Home Assistant now holds it with only
 * `enabled` changed. A failed read or send puts the switch back.
 */
export const setPlanEnabled = async (context: CatalogWriteContext, enabled: boolean): Promise<void> => {
  const { state, store, effects } = context;
  const { notice, canEditCoordinates, hasStoppableWork, draftForPlan } = context.helpers;
  const id = state.planDraft.id;
  // Admitted when asked for and still now, for the same clean saved plan. A
  // failed or settling command does not hold it; the write gate refuses pending.
  const switchable = (value: WorkspaceState): boolean => value.workflow === "plan" && value.planView === "run"
    && value.planDraft === state.planDraft && !value.planDraft.dirty
    && canEditCoordinates(value) && !hasStoppableWork(value);
  const writer = planWriter(context);
  if (!id || !writer || !switchable(state) || !switchable(store.value)) return;
  const switched = store.dispatch({ type: "set-plan-enabled", enabled }).planDraft;
  store.dispatch({ type: "result", command: "pending", pendingAction: "save-plan", notice: null });
  const catalog = await effects.loadPlans({ force: true, inPlace: true });
  const plan = catalog?.plans.find((candidate) => candidate.id === id);
  // Deleted elsewhere: there is nothing to switch, and the read has already
  // left Run for Plans and said so (effects.ts loadPlans).
  if (catalog && !plan) {
    if (writer.current() && store.value.command === "pending") store.dispatch({ type: "result", command: "idle" });
    return;
  }
  const sent = catalog && plan
    ? await writer.send("save_plan", planSaveRequest({ ...draftForPlan(plan), enabled }))
    : writer.current() ? false : null;
  if (sent === null) return;
  store.dispatch({
    type: "transition",
    ...writeDone(store),
    notice: !sent ? context.failure : enabled
      ? notice("success", "v4_notice_plan_on", "Plan turned on")
      : notice("success", "v4_notice_plan_paused", "Plan paused"),
    ...(!sent && store.value.planDraft === switched ? { planDraft: state.planDraft } : {}),
  });
  if (sent) await refreshPlansAfterWrite(context);
};

// A read failure does not undo an acknowledged write. The loader calls this
// only for a current, non-aborted read; a newer notice belongs to its own action.
const refreshPlansAfterWrite = (context: CatalogWriteContext) => {
  const acknowledged = context.store.value.notice;
  return context.effects.loadPlans({ force: true, inPlace: true, onError: () => {
    if (context.store.value.notice === acknowledged) context.store.dispatch({
      type: "result",
      notice: context.helpers.notice("warning", "v4_notice_plans_refresh_failed", "Home Assistant made the change but couldn't reload your plans, so open Plans again."),
    });
  } });
};

/**
 * The one `save_plan` request shape, for Save and the Run switch. `rooms` is
 * the draft's run order: its rooms, with each custom area after its slot's
 * rooms (plan-copy.ts draftSteps, kept here so this module imports nothing).
 * A save replaces the whole plan, so every area the draft holds is sent, with
 * its settings; parked rooms and areas never are.
 */
const planSaveRequest = (draft: PlanDraft): Record<string, unknown> => ({
  ...(draft.id ? { plan_id: draft.id } : { create_only: true }),
  name: draft.name.trim(),
  enabled: draft.enabled,
  run_behavior: draft.runBehavior,
  rooms: [...draft.rooms, null].flatMap((room, at) => [
    ...draft.areas.filter((area) => Math.min(area.slot, draft.rooms.length) === at).map((area) => ({
      area: area.areaId,
      cleaning_mode: area.cleaningMode,
      coverage_setting: area.coverageSetting,
      smart_stop: area.smartStop ?? false,
    })),
    ...room ? [{
      room: room.roomId,
      cleaning_mode: room.cleaningMode,
      coverage_setting: room.coverageSetting,
      smart_stop: room.smartStop ?? false,
      smart_stop_threshold: room.smartStopThreshold ?? 50,
      ...(room.tiptoe === undefined ? {} : { tiptoe: room.tiptoe }),
      ...(room.cadence ? {
        cadence: {
          scope: room.cadence.scope,
          mop_every_n: room.cadence.mopEveryN,
          coverage_every_n: room.cadence.coverageEveryN,
          periodic_coverage_setting: room.cadence.periodicCoverageSetting,
          do_mop_next: room.cadence.doMopNext,
          do_coverage_next: room.cadence.doCoverageNext,
        },
      } : {}),
    }] : [],
  ]),
  return_to_base: draft.returnToBase,
  occupancy_aware: draft.occupancyAware,
  before_after_photos: draft.beforeAfterPhotos,
  // Overrides for rooms still in the plan; the action drops the rest anyway.
  occupancy_sensors: Object.fromEntries(Object.entries(draft.occupancySensors)
    .filter(([roomId]) => draft.rooms.some((room) => room.roomId === roomId))),
});

/** Save, delete and Reset: refused unless the map is editable, then pending as a plan save. */
const serviceMutation = async (
  context: CatalogWriteContext,
  service: string,
  data: Readonly<Record<string, unknown>>,
  success: WorkspaceNotice,
  onAcknowledged?: (response: unknown) => void,
  failureForError?: (error: unknown) => WorkspaceNotice,
): Promise<boolean> => {
  const { notice, canEditCoordinates } = context.helpers;
  const writer = planWriter(context);
  if (!writer || !canEditCoordinates(context.state)) return false;
  context.store.dispatch({ type: "result", command: "pending", pendingAction: "save-plan", notice: notice("info", "v4_notice_saving", "Saving…") });
  let failure = context.failure;
  const sent = await writer.send(service, data, onAcknowledged, (error) => { failure = failureForError?.(error) ?? context.failure; });
  if (sent !== null) context.store.dispatch({ type: "result", ...writeDone(context.store), notice: sent ? success : failure });
  return sent === true;
};

/**
 * Sends plan-catalog writes for the entry and user of this moment. `send`
 * resolves true once Home Assistant acknowledges, false when the write failed
 * and null when the answer arrives for an older entry or user, which then
 * changes nothing.
 */
const planWriter = (context: CatalogWriteContext) => {
  const projection = context.projection();
  const entityId = projection?.vacuumEntityId;
  if (!entityId) return null;
  const current = (): boolean => !context.disposed() && !context.signal.aborted
    && projection.entryKey === context.projection()?.entryKey && projection.userKey === context.projection()?.userKey;
  const send = async (
    service: string,
    data: Readonly<Record<string, unknown>>,
    onAcknowledged?: (response: unknown) => void,
    onFailure?: (error: unknown) => void,
  ): Promise<boolean | null> => {
    if (!current()) return null;
    try {
      context.markSent();
      const response = await context.backend.service("matic_robot", service, data, entityId, {
        acknowledgementTimeout: "mutation",
        ...(onAcknowledged ? { returnResponse: true } : {}),
      });
      onAcknowledged?.(response);
      return current() ? true : null;
    } catch (error) {
      onFailure?.(error);
      return current() ? false : null;
    } finally {
      // Home Assistant has answered, so the next plan write may start while
      // this one reloads the catalog.
      context.release();
    }
  };
  return { current, send };
};


interface PlanPreflightContext {
  readonly plan: string;
  readonly displayedPreview: NextRunPreview;
  readonly entryId: string;
  readonly generation: number;
  readonly planDraft: PlanDraft;
  readonly signal: AbortSignal;
  readonly disposed: () => boolean;
  readonly store: WorkspaceStore;
  readonly loadPlans: () => Promise<PlansCatalog | null>;
  readonly releaseRead: () => void;
  readonly failure: WorkspaceNotice;
  readonly notice: CatalogWriteHelpers["notice"];
  readonly start: (previewToken: string) => Promise<unknown>;
}

/** Recheck the captured plan before crossing the robot command boundary. */
export const runPlanPreflight = async (context: PlanPreflightContext): Promise<void> => {
  const { plan, store, displayedPreview, notice } = context;
  const current = (): boolean => {
    const latest = store.value;
    return !context.signal.aborted && !context.disposed()
      && latest.selection.entryId === context.entryId && latest.generation === context.generation
      && latest.workflow === "plan" && latest.selection.planId === plan
      && latest.planDraft === context.planDraft;
  };
  let pendingOwned = true;
  const releasePending = (): void => {
    if (!pendingOwned) return;
    pendingOwned = false;
    const latest = store.value;
    if (!context.disposed() && latest.selection.entryId === context.entryId
      && latest.generation === context.generation && latest.command === "pending"
      && latest.pendingAction === "run-plan") store.dispatch({ type: "result", command: "idle" });
  };
  // The module itself can finish loading after a floor, plan or owner change.
  if (!current()) return;
  let catalog: PlansCatalog | null;
  try {
    catalog = await context.loadPlans();
  } finally {
      context.releaseRead();
  }
  if (!current()) return;
  releasePending();
  if (!catalog) {
    store.dispatch({ type: "result", notice: context.failure });
    return;
  }
  const preview = catalog.plans.find((candidate) => candidate.id === plan)?.nextRunPreview;
  const token = preview?.previewToken ?? "";
  if (!preview || preview.blocker || !/^[0-9a-f]{64}$/u.test(token)) {
    store.dispatch({ type: "result", notice: notice("warning", "v4_notice_plan_preview_none", "This plan has no next-run preview; review its rooms and cleaning routines.") });
    return;
  }
  if (JSON.stringify(displayedPreview) !== JSON.stringify(preview)) {
    store.dispatch({ type: "result", notice: notice("info", "v4_notice_plan_preview_changed", "The next run changed; check it before you run the plan.") });
    return;
  }
  await context.start(token);
};
