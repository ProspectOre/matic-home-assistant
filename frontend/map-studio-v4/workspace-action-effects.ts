import { cleanAdmittedRooms } from "./room-clean-admission";
import type { CatalogWriteContext, CatalogWriteHelpers } from "./catalog-writes";
import type {
  AcknowledgeQueueUncertainAction,
  DeleteSharedCadenceAction,
  HassProjection,
  PlanOrigin,
  QueueChangeAction,
  ResetCadenceAction,
  SaveSettled,
  WorkspaceIntent,
  WorkspaceNotice,
} from "./contracts";
import { notice } from "./contracts";
import type { MaticBackend } from "./backend";
import type { AreasCatalog, PlansCatalog } from "./backend-contracts";
import type { RobotMotionController } from "./robot-motion-controller";
import type { RoomPreviewController } from "./room-preview-controller";
import type { ResourceRequests } from "./resource-requests";
import type { WorkspaceStore } from "./state";
import {
  canChangeRobotSetting,
  canEditCoordinates,
  canStartMotion,
} from "./state";

type CatalogWrites = typeof import("./catalog-writes");
type PlansEffects = InstanceType<typeof import("./plans-effects").PlansEffects>;

const planSaveFailedNotice = notice("error", "v4_notice_plan_save_failed", "Home Assistant can't confirm the plan was saved, so check your plans, then try again.");
const planDeleteFailedNotice = notice("error", "v4_notice_plan_delete_failed", "The plan wasn't deleted; try again.");
const areaSaveFailedNotice = notice("error", "v4_notice_area_save_failed", "Home Assistant can't confirm the area was saved, so try again.");
const areaDeleteFailedNotice = notice("error", "v4_notice_area_delete_failed", "Home Assistant can't confirm the area was deleted, so try again.");
const deepMopFailedNotice = notice("error", "v4_deep_mop_failed", "Couldn't confirm double-pass mopping. Try again.");
const statusRefreshedNotice = notice("info", "v4_notice_status_refreshed", "Status refreshed, so check the robot before trying again.");

interface WorkflowOperations {
  loadPlans(options?: { force?: boolean; inPlace?: boolean; onError?: () => void }): Promise<PlansCatalog | null>;
  loadAreas(options?: { reconcileDraft?: boolean }): Promise<AreasCatalog | null>;
  selectPlan(planId: string | null, preserveNotice?: boolean, origin?: PlanOrigin): void;
  selectArea(areaId: string | null): void;
}

export interface WorkspaceActionCallbacks {
  readonly store: WorkspaceStore;
  readonly backend: MaticBackend;
  readonly requests: ResourceRequests;
  readonly unsentWrites: Map<string, AbortController>;
  readonly helpers: CatalogWriteHelpers;
  readonly workflow: WorkflowOperations;
  readonly motion: Pick<RobotMotionController, "dispatch">;
  readonly projection: () => HassProjection | null;
  readonly disposed: () => boolean;
  readonly accessDenied: () => boolean;
  readonly setAccessDenied: (value: boolean) => void;
  readonly refreshCatalog: (force?: boolean) => Promise<void>;
  readonly retryWorkspace: () => void;
  readonly sync: (projection: HassProjection) => void;
  readonly startPinsAdmission: () => void;
  readonly clearPinImportFailure: () => void;
  readonly loadHomePins: () => Promise<void>;
  readonly loadRuns: () => Promise<void>;
  readonly plansEffects: () => Promise<PlansEffects | null>;
  readonly catalogWritesModule: () => Promise<CatalogWrites | null>;
  readonly loadRoomPreview: () => Promise<RoomPreviewController | null> | null;
  readonly changeQueue: (action: QueueChangeAction) => Promise<void>;
  readonly recoverQueue: (action: AcknowledgeQueueUncertainAction) => void;
}

/** Owns user actions and the catalog write admission loaded only on demand. */
export class WorkspaceActionEffects {
  readonly #callbacks: WorkspaceActionCallbacks;

  constructor(callbacks: WorkspaceActionCallbacks) {
    this.#callbacks = callbacks;
  }

  setPlanEnabled(enabled: boolean): Promise<void> {
    return this.#write("plan-mutation", planSaveFailedNotice,
      (writes, context) => writes.setPlanEnabled(context, enabled));
  }

  setDailyRoomLimit(roomId: string, limit: number | null): Promise<void> {
    const failure = notice("error", "v4_daily_limit_save_failed", "The daily limit wasn't confirmed. Reload the rooms and try again.");
    return this.#write("plan-mutation", failure,
      (writes, context) => writes.setDailyRoomLimit(context, roomId, limit));
  }

  saveArea(settled?: SaveSettled): Promise<void> {
    return this.#write("area-mutation", areaSaveFailedNotice,
      (writes, context) => writes.saveArea(context), settled);
  }

  deleteArea(): Promise<void> {
    return this.#write("area-mutation", areaDeleteFailedNotice,
      (writes, context) => writes.deleteArea(context));
  }

  savePlan(settled?: SaveSettled): Promise<void> {
    return this.#write("plan-mutation", planSaveFailedNotice,
      (writes, context) => writes.savePlan(context), settled);
  }

  deletePlan(): Promise<void> {
    return this.#write("plan-mutation", planDeleteFailedNotice,
      (writes, context) => writes.deletePlan(context));
  }

  async actOnInspectedRoom(intent: Extract<WorkspaceIntent, { type: "clean-inspected-room" | "go-to-inspected-room" }>): Promise<void> {
    const { store, motion, loadRoomPreview, accessDenied } = this.#callbacks;
    const state = store.value;
    if (accessDenied() || state.workflow !== "none" || !canStartMotion(state)
      || !state.resources.plans.value?.rooms.some((room) => room.roomId === intent.roomId)) return;
    if (intent.type === "go-to-inspected-room") {
      await motion.dispatch("matic_robot", "go_to_room", { room: intent.roomId });
      return;
    }
    const preview = await loadRoomPreview();
    if (store.value.generation === state.generation) await preview?.cleanInspectedRoom(intent.roomId);
  }

  async executeAction(
    idOrAction: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction,
    settled?: SaveSettled,
  ): Promise<void> {
    const c = this.#callbacks;
    const id = typeof idOrAction === "string" ? idOrAction : idOrAction.id;
    if (c.accessDenied() && id !== "recheck-status") return;
    switch (id) {
      case "toggle-deep-mop":
        await this.#write("setting-mutation", deepMopFailedNotice,
          (writes, context) => writes.setDeepMop(context));
        return;
      case "recheck-status": {
        if (c.store.value.rechecking) return;
        const entryId = c.store.value.selection.entryId;
        c.store.dispatch({ type: "result", rechecking: true });
        try {
          await c.refreshCatalog(true);
        } finally {
          if (!c.disposed()) c.store.dispatch({ type: "result", rechecking: false });
        }
        const state = c.store.value;
        const projection = c.projection();
        if (c.accessDenied() && !c.disposed() && state.selection.entryId === entryId
          && state.resources.catalog.status === "ready" && projection?.host.administrator
          && projection.host.connected) {
          c.setAccessDenied(false);
          c.clearPinImportFailure();
          c.startPinsAdmission();
          c.sync(projection);
          void c.loadHomePins();
        }
        if (!c.accessDenied() && state.resources.catalog.status === "ready") c.retryWorkspace();
        if (!c.disposed() && state.selection.entryId === entryId
          && state.resources.catalog.status === "ready"
          && state.host.connected && state.host.robotConnected
          && state.coherence === "current" && state.command === "failed") {
          c.store.dispatch({ type: "result", command: "idle", notice: statusRefreshedNotice });
        }
        return;
      }
      case "stop":
        await c.motion.dispatch("matic_robot", "stop_intelligent_cleaning", { include_unmanaged: true });
        return;
      case "stop-now": {
        const smartStop = c.store.value.smartStop;
        if (smartStop && (smartStop.phase === "finishing_room" || smartStop.phase === "finishing_area")) {
          await c.motion.dispatch("matic_robot", "stop_intelligent_cleaning", {
            stop_now: true,
            expected_run_id: smartStop.runId,
          });
        }
        return;
      }
      case "pause":
        await c.motion.dispatch("vacuum", "pause", {});
        return;
      case "resume":
        await c.motion.dispatch("vacuum", "send_command", { command: "resume" });
        return;
      case "load-runs":
        await c.loadRuns();
        return;
      case "repeat-clean":
        await c.motion.dispatch("vacuum", "send_command", { command: "redo_last_clean" });
        return;
      case "run-plan":
        await (await c.plansEffects())?.runPlan(c.catalogWritesModule,
          (plan, token) => c.motion.dispatch("matic_robot", "run_selected_plan", { plan, preview_token: token }));
        return;
      case "clean-rooms":
        await cleanAdmittedRooms(c.store, {
          disposed: c.disposed,
          vacuumEntityId: () => c.projection()?.vacuumEntityId,
          loadPreview: c.loadRoomPreview,
        });
        return;
      case "clean-area-once": {
        await (await c.loadRoomPreview())?.cleanAreaOnce();
        return;
      }
      case "clean-everything": {
        const { generation, workflow } = c.store.value;
        const rooms = (await c.workflow.loadPlans({ force: true, inPlace: true }))?.rooms.map(({ roomId }) => roomId);
        const preview = rooms?.length ? await c.loadRoomPreview() : null;
        const state = c.store.value;
        if (rooms && state.generation === generation && state.workflow === workflow) await preview?.clean(rooms);
        return;
      }
      case "go-to-room": {
        const roomIds = c.store.value.selection.roomIds;
        if (roomIds.length === 1) await c.motion.dispatch("matic_robot", "go_to_room", { room: roomIds[0] });
        return;
      }
      case "run-area": {
        const state = c.store.value;
        const area = state.resources.areas.value?.areas.find((saved) => saved.id === state.selection.areaId);
        if (area) await c.motion.dispatch("matic_robot", "clean_area", {
          area: area.id,
          cleaning_mode: area.cleaningMode,
          coverage_setting: area.coverageSetting,
        });
        return;
      }
      case "review-area":
        c.store.dispatch({ type: "open-workflow", workflow: "areaReview" });
        return;
      case "save-area":
        await this.saveArea(settled);
        return;
      case "save-plan":
        if (c.store.value.planDraft.id && !c.store.value.planDraft.dirty) {
          c.store.dispatch({ type: "set-plan-view", view: "run" });
          settled?.(true);
        } else await this.savePlan(settled);
        return;
      case "delete-plan":
        await this.deletePlan();
        return;
      case "delete-area":
        await this.deleteArea();
        return;
      case "reset-room-cadence":
        if (typeof idOrAction === "string" || idOrAction.id !== "reset-room-cadence") return;
        await this.#write("plan-mutation", {
          mop: notice("error", "v4_notice_reset_mop_failed", "Mopping progress wasn't reset; try again."),
          coverage: notice("error", "v4_notice_reset_vacuum_failed", "Vacuum rotation progress wasn't reset; try again."),
          both: notice("error", "v4_notice_reset_schedule_failed", "Schedule progress wasn't reset; try again."),
        }[idOrAction.mode], (writes, context) => writes.resetRoomCadence(context, idOrAction));
        return;
      case "change-queue":
        if (typeof idOrAction !== "string" && idOrAction.id === "change-queue") await c.changeQueue(idOrAction);
        return;
      case "acknowledge-queue-uncertain":
        if (typeof idOrAction !== "string" && idOrAction.id === "acknowledge-queue-uncertain") c.recoverQueue(idOrAction);
        return;
      case "delete-schedule":
        if (typeof idOrAction === "string" || idOrAction.id !== "delete-schedule") return;
        await this.#write("plan-mutation",
          notice("error", "v4_notice_shared_schedule_delete_failed", "The shared schedule wasn't deleted; reload plans, then try again."),
          (writes, context) => writes.deleteSharedCadence(context, idOrAction));
        return;
    }
  }

  async #write(
    resource: "plan-mutation" | "area-mutation" | "setting-mutation",
    failure: WorkspaceNotice,
    run: (writes: CatalogWrites, context: CatalogWriteContext) => Promise<void>,
    settled?: SaveSettled,
  ): Promise<void> {
    const c = this.#callbacks;
    let answer = settled;
    const settle = (saved: boolean): void => {
      const once = answer;
      answer = undefined;
      once?.(saved);
    };
    const state = c.store.value;
    if (state.command === "pending" || c.requests.has(resource)) return settle(false);
    const controller = c.requests.begin(resource);
    c.unsentWrites.set(resource, controller);
    controller.signal.addEventListener("abort", () => settle(false), { once: true });
    try {
      const writes = await c.catalogWritesModule();
      const live = c.store.value;
      const admitted = resource === "setting-mutation" ? canChangeRobotSetting(live) : canEditCoordinates(live);
      if (controller.signal.aborted || !admitted || live.command === "pending") return;
      if (!writes) {
        c.store.dispatch({ type: "result", notice: failure });
        return;
      }
      await run(writes, {
        state,
        signal: controller.signal,
        store: c.store,
        backend: c.backend,
        effects: c.workflow,
        helpers: c.helpers,
        failure,
        projection: c.projection,
        disposed: c.disposed,
        markSent: () => {
          if (c.unsentWrites.get(resource) === controller) c.unsentWrites.delete(resource);
        },
        release: () => c.requests.release(resource, controller),
        settled: settle,
      });
    } finally {
      if (c.unsentWrites.get(resource) === controller) c.unsentWrites.delete(resource);
      c.requests.release(resource, controller);
      settle(false);
    }
  }
}
