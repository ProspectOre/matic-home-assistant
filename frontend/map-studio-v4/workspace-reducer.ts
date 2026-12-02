import { clamp } from "./shared-primitives";
import { normalizeCamera, liveCameraKey, cameraPreferences } from "./camera-preferences";
import { isMapTask } from "./task-presentation";
import { needsDraftConfirmation } from "./draft-navigation";
import { parentOf, settleSpaces, spaceTarget } from "./spaces";
import {
  MAP_ZOOM_MIN, MAX_ROOM_SEQUENCE_SIZE, MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE,
  type PlanDraftArea, type PlanOrigin, type AdmittedManualRoomPreview, type WorkspaceIntent, type WorkspaceState,
} from "./contracts";
import type { AreaCircle, SavedPlan } from "./backend-contracts";
import { notice } from "./contracts";
import { applyResult, type WorkspaceResult } from "./workspace-result";
import { relinkPlanRoom, togglePlanRoom } from "./plan-draft-rooms";
import { areaSelection, emptyResource, initialWorkspaceState, normalizeBrush, normalizeZoom, sharedCadenceDeleteRequestIsCurrent } from "./workspace-values";
import { canFollowRobot, canSelectRooms, hasCoordinateEditAdmission } from "./workspace-capabilities";

const updateDraw = (
  state: WorkspaceState,
  draw: Partial<WorkspaceState["draw"]>,
): WorkspaceState => ({
  ...state,
  draw: { ...state.draw, ...draw },
});

export const isLegacyPlanReduction = (
  state: WorkspaceState,
  rooms: WorkspaceState["planDraft"]["rooms"],
): boolean => {
  const savedPlan = state.resources.plans.value?.plans.find(
    (candidate) => candidate.id === state.planDraft.id,
  );
  if (!savedPlan
    || savedPlan.rooms.length <= MAX_ROOM_SEQUENCE_SIZE
    || savedPlan.rooms.length > MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE
    || rooms.length <= MAX_ROOM_SEQUENCE_SIZE
    || rooms.length >= savedPlan.rooms.length) return false;
  const savedRoomIds = new Set(savedPlan.rooms.map((room) => room.roomId));
  const draftRoomIds = new Set(rooms.map((room) => room.roomId));
  return draftRoomIds.size === rooms.length
    && [...draftRoomIds].every((roomId) => savedRoomIds.has(roomId));
};

export const draftForPlan = (plan: SavedPlan): WorkspaceState["planDraft"] => {
  let slot = 0;
  return {
    id: plan.id,
    name: plan.name,
    enabled: plan.enabled,
    runBehavior: plan.runBehavior,
    rooms: (plan.roomOrder.length
      ? plan.roomOrder.flatMap((roomId) => {
        const room = plan.rooms.find((candidate) => candidate.roomId === roomId);
        return room ? [room] : [];
      })
      : plan.rooms).map((room) => ({ ...room })),
    returnToBase: plan.returnToBase,
    occupancyAware: plan.occupancyAware,
    occupancySensors: plan.occupancySensors,
    dirty: false,
    parkedRooms: [],
    // The entries as sent: each custom area after the rooms before it. One
    // Matic Map can't read is left out, as the plan views leave it out.
    areas: (plan.entries ?? []).flatMap((entry) => {
      if (entry.kind !== "area") {
        slot += 1;
        return [];
      }
      return [{
        areaId: entry.areaId,
        name: entry.name,
        cleaningMode: entry.cleaningMode,
        coverageSetting: entry.coverageSetting,
        smartStop: entry.smartStop,
        slot,
      } satisfies PlanDraftArea];
    }),
  };
};

/**
 * Opens a plan: Create opens in Edit; another saved plan,
 * or entering the plan workflow, opens in Run. Reselecting the open plan, as a
 * reload after a write does, keeps the view, the open row and the origin.
 * The home plan card passes origin "home"; Back and Escape from Run return
 * there.
 */
export const planSelection = (
  state: WorkspaceState,
  planId: string | null,
  preserveNotice: boolean,
  origin: PlanOrigin = "plans",
): Partial<WorkspaceState> => {
  const plan = state.resources.plans.value?.plans.find((candidate) => candidate.id === planId);
  const reselect = planId !== null && state.workflow === "plan" && state.selection.planId === planId;
  return {
    workflow: "plan",
    notice: !preserveNotice && state.notice?.tone === "success" ? null : state.notice,
    selection: { ...state.selection, planId },
    planDraft: plan ? draftForPlan(plan) : initialWorkspaceState().planDraft,
    planView: reselect ? state.planView : planId === null ? "edit" : "run",
    planOrigin: reselect ? state.planOrigin : origin,
    expandedRoom: reselect ? state.expandedRoom : null,
  };
};

// Discarding a saved plan's edits returns to its Run view; a new plan has
// none, so it returns to the picker.
const discardPlanDraft = (state: WorkspaceState): WorkspaceState => {
  const saved = state.resources.plans.value?.plans.find((plan) => plan.id === state.planDraft.id);
  return saved
    ? { ...state, planDraft: draftForPlan(saved), planView: "run", expandedRoom: null, dialog: null, precisionOpen: false }
    : {
      ...state,
      planDraft: initialWorkspaceState().planDraft,
      selection: { ...state.selection, planId: null },
      dialog: null,
      workflow: "plans",
      precisionOpen: false,
    };
};


export const reduceWorkspace = (
  state: WorkspaceState,
  intent: WorkspaceIntent | WorkspaceResult,
): WorkspaceState => settleSpaces(state, reduceIntent(state, intent));

const reduceIntent = (
  state: WorkspaceState,
  intent: WorkspaceIntent | WorkspaceResult,
): WorkspaceState => {
  switch (intent.type) {
    case "result":
    case "transition":
      return applyResult(state, intent);
    case "set-host":
      return {
        ...state,
        host: intent.host,
        fullMap: intent.host.administrator && intent.host.robotCount > 0
          ? state.fullMap
          : false,
      };
    case "set-operational-state":
      return {
        ...state,
        coherence: intent.coherence,
        activity: intent.activity,
        command: intent.command ?? state.command,
      };
    case "set-narrow-hint":
      return { ...state, narrowHint: intent.value };
    case "set-view":
      return state.homePresentation
        ? { ...state, view: intent.view, homePresentation: { ...state.homePresentation, view: intent.view } }
        : { ...state, view: intent.view };
    case "set-appearance":
      return state.homePresentation
        ? { ...state, homePresentation: { ...state.homePresentation, appearance: intent.appearance } }
        : { ...state, appearance: intent.appearance };
    case "set-quality":
      return { ...state, quality: intent.quality };
    case "set-camera": {
      const camera = normalizeCamera(intent.camera);
      if (state.dataMode === "history") return {
        ...state,
        historyCameras: { ...state.historyCameras, [intent.view]: camera },
      };
      const cameraKey = liveCameraKey(state);
      if (!cameraKey) return state;
      if (isMapTask(state.workflow)) return {
        ...state,
        taskCameraKey: cameraKey,
        taskCameras: { ...cameraPreferences(state), [intent.view]: camera },
      };
      return {
        ...state,
        cameraKey,
        cameras: { ...cameraPreferences(state), [intent.view]: camera },
      };
    }
    case "toggle-labels":
      return { ...state, labelsVisible: !state.labelsVisible };
    case "toggle-zones":
      return { ...state, zonesVisible: !state.zonesVisible };
    case "toggle-wifi-signal":
      return { ...state, wifiSignal: state.wifiSignal ? null : { status: "loading", surveying: false, cells: [], rooms: [] } };
    case "set-follow-mode":
      if (intent.mode !== "off" && !canFollowRobot(state, intent.mode)) return state;
      return state.followMode === intent.mode ? state : {
        ...state,
        followMode: intent.mode,
        ...(intent.mode === "ride" ? { view: "three" as const } : {}),
      };
    case "show-room-candidates": {
      const rooms = [...(state.resources.plans.value?.rooms ?? []), ...(state.resources.areas.value?.rooms ?? [])];
      const ids = new Set(rooms.map((room) => room.roomId));
      return { ...state, roomCandidates: [...new Set(intent.roomIds)].filter((id) => ids.has(id)).slice(0, 100) };
    }
    case "set-room-daily-limit":
    case "refresh-history":
    case "invalidate-history":
    case "archive-access-denied":
    case "set-comparison-active":
      return state;
    case "toggle-floor-types":
      return { ...state, floorTypes: state.floorTypes ? null : { status: "loading", carpet: [], vent: [] } };
    case "open-space":
    case "open-robot-settings":
    case "open-run":
      if (needsDraftConfirmation(state, intent)) return { ...state, dialog: "discardDraft" };
      // Asking for the place already open still leaves Full map, which hides it.
      if (intent.type !== "open-run" && spaceTarget(state, intent) === state.workflow) {
        return state.fullMap ? { ...state, fullMap: false, precisionOpen: false } : state;
      }
      return {
        ...state,
        workflow: spaceTarget(state, intent),
        ...(intent.type === "open-run" ? { selection: { ...state.selection, runId: intent.runId } } : {}),
        notice: state.notice?.tone === "success" ? null : state.notice,
        // The place opens in the panel, which Full map hides. One transition
        // leaves both, so layer history steps back once (layer-history.ts).
        fullMap: false,
        precisionOpen: false,
      };
    case "open-workflow":
      return {
        ...state,
        workflow: intent.workflow,
        ...(intent.workflow === "rooms" && state.workflow !== "rooms" && !state.selection.roomIds.length
          ? { selection: { ...state.selection, ...state.resources.plans.value?.cleaningDefaults } } : {}),
        notice: state.notice?.tone === "success" ? null : state.notice,
        precisionOpen: false,
      };
    case "enter-full-map":
      return state.host.administrator
        && state.host.robotCount > 0
        && state.map.available
        ? { ...state, fullMap: true, precisionOpen: false }
        : state;
    case "exit-full-map":
      return { ...state, fullMap: false, precisionOpen: false };
    case "set-precision-open":
      return { ...state, precisionOpen: intent.value };
    case "set-zoom":
      return updateDraw(state, {
        zoomPercent: normalizeZoom(intent.value),
        ...(intent.originX === undefined
          ? {}
          : { zoomOriginX: clamp(intent.originX, 0, 100) }),
        ...(intent.originY === undefined
          ? {}
          : { zoomOriginY: clamp(intent.originY, 0, 100) }),
      });
    case "step-zoom":
      return updateDraw(state, {
        zoomPercent: normalizeZoom(state.draw.zoomPercent * intent.factor),
      });
    case "fit-map":
      return updateDraw(state, {
        zoomPercent: MAP_ZOOM_MIN,
        zoomOriginX: 50,
        zoomOriginY: 50,
      });
    case "set-brush":
      return updateDraw(state, { brushMeters: normalizeBrush(intent.value) });
    case "set-draw-tool":
      return updateDraw(state, { tool: intent.tool });
    case "mark-draft": {
      const strokeCount = Math.max(0, state.draw.strokeCount + intent.strokeDelta);
      return updateDraw(state, { dirty: strokeCount > 0, strokeCount });
    }
    case "undo-draft": {
      const previous = state.draw.undo.at(-1);
      if (!previous) return state;
      return updateDraw(state, {
        circles: previous,
        outline: state.draw.outlineUndo?.at(-1) ?? null,
        outlineUndo: state.draw.outlineUndo?.slice(0, -1) ?? [],
        outlineRedo: [...(state.draw.outlineRedo ?? []), state.draw.outline ?? null],
        undo: state.draw.undo.slice(0, -1),
        redo: [...state.draw.redo, state.draw.circles],
        dirty: true,
        strokeCount: Math.max(0, state.draw.strokeCount - 1),
      });
    }
    case "clear-draft":
      if (!state.draw.circles.length && !state.draw.outline?.points.length) return state;
      return updateDraw(state, {
        circles: [],
        outline: null,
        outlineUndo: [...(state.draw.outlineUndo ?? []).slice(-99), state.draw.outline ?? null],
        outlineRedo: [],
        undo: [...state.draw.undo.slice(-99), state.draw.circles],
        redo: [],
        dirty: true,
        strokeCount: state.draw.strokeCount + 1,
      });
    case "redo-draft": {
      const next = state.draw.redo.at(-1);
      if (!next) return state;
      return updateDraw(state, {
        circles: next,
        outline: state.draw.outlineRedo?.at(-1) ?? null,
        outlineUndo: [...(state.draw.outlineUndo ?? []), state.draw.outline ?? null],
        outlineRedo: state.draw.outlineRedo?.slice(0, -1) ?? [],
        undo: [...state.draw.undo, state.draw.circles],
        redo: state.draw.redo.slice(0, -1),
        dirty: true,
        strokeCount: state.draw.strokeCount + 1,
      });
    }
    case "set-draft-circles": {
      if (!hasCoordinateEditAdmission(state, intent.coordinateEdit)) return state;
      const circles: readonly AreaCircle[] = intent.circles.slice(0, 512).map((circle) => ({ ...circle }));
      return updateDraw(state, {
        circles,
        outline: intent.outline ?? null,
        outlineUndo: [...(state.draw.outlineUndo ?? []).slice(-99), state.draw.outline ?? null],
        outlineRedo: [],
        undo: [...state.draw.undo.slice(-99), state.draw.circles],
        redo: [],
        dirty: true,
        strokeCount: state.draw.strokeCount + 1,
      });
    }
    case "discard-draft":
      if (state.workflow === "plan") return discardPlanDraft(state);
      // A redraw's discard keeps the saved area and returns to its screen.
      if (state.workflow === "draw" && state.areaDraft.id !== null) {
        return { ...state, ...areaSelection(state, state.areaDraft.id), dialog: null, workflow: "areaReview", precisionOpen: false };
      }
      return {
        ...updateDraw(state, {
          dirty: false,
          strokeCount: 0,
          circles: [],
          outline: null, outlineUndo: [], outlineRedo: [],
          undo: [],
          redo: [],
        }),
        areaDraft: initialWorkspaceState().areaDraft,
        selection: { ...state.selection, areaId: null },
        dialog: null,
        // A discarded area draft returns to the saved areas (owner, 2026-10-13).
        workflow: "areas",
        precisionOpen: false,
      };
    case "relink-room":
      return relinkPlanRoom(state, intent.roomId, intent.toRoomId);
    case "toggle-room": {
      if (state.workflow === "plan") return togglePlanRoom(state, intent.roomId);
      if (state.workflow === "rooms" && !canSelectRooms(state)) return state;
      const selected = state.selection.roomIds.includes(intent.roomId);
      // A refused add says why in the slot; the list's rows are described by
      // the same line.
      if (!selected && state.selection.roomIds.length >= MAX_ROOM_SEQUENCE_SIZE) {
        return state.workflow === "rooms"
          ? {
            ...state,
            notice: notice("info", "v4_room_limit_reached", "Up to {limit} rooms fit in one clean, so remove one to add another.", { limit: MAX_ROOM_SEQUENCE_SIZE }),
          }
          : state;
      }
      // A new room takes the whole-clean setting.
      return {
        ...state,
        selection: {
          ...state.selection,
          roomIds: selected
            ? state.selection.roomIds.filter((roomId) => roomId !== intent.roomId)
            : [...state.selection.roomIds, intent.roomId],
          roomSettings: selected
            ? state.selection.roomSettings.filter((room) => room.roomId !== intent.roomId)
            : [
              ...state.selection.roomSettings,
              {
                roomId: intent.roomId,
                cleaningMode: state.selection.cleaningMode,
                coverageSetting: state.selection.coverageSetting,
                smartStop: false,
                smartStopThreshold: 50,
              },
            ],
        },
      };
    }
    // The rooms selection is locked while a clean runs or the map is not
    // ready: every change to it is refused, and Clear keeps the whole-clean
    // default.
    case "clear-selection":
      if (state.workflow !== "rooms" || !canSelectRooms(state)
        || (state.selection.roomIds.length === 0 && state.selection.roomSettings.length === 0)) {
        return state;
      }
      return {
        ...state,
        selection: {
          ...state.selection,
          roomIds: [],
          roomSettings: [],
        },
        manualRoomPreview: emptyResource<AdmittedManualRoomPreview>(),
      };
    case "patch-room-settings":
      if (state.workflow === "rooms" && !canSelectRooms(state)) return state;
      return {
        ...state,
        selection: {
          ...state.selection,
          roomSettings: state.selection.roomSettings.map((room) =>
            room.roomId === intent.roomId
              ? {
                ...room,
                ...(intent.cleaningMode ? { cleaningMode: intent.cleaningMode } : {}),
                ...(intent.coverageSetting ? { coverageSetting: intent.coverageSetting } : {}),
                ...(intent.smartStop === undefined ? {} : { smartStop: intent.smartStop }),
                ...(intent.smartStopThreshold === undefined ? {} : { smartStopThreshold: intent.smartStopThreshold }),
              }
              : room),
        },
      };
    case "set-clean-settings": {
      if (state.workflow !== "rooms" || !canSelectRooms(state)) return state;
      const cleaningMode = intent.cleaningMode ?? state.selection.cleaningMode;
      const coverageSetting = intent.coverageSetting ?? state.selection.coverageSetting;
      return {
        ...state,
        selection: {
          ...state.selection,
          cleaningMode,
          coverageSetting,
          roomSettings: state.selection.roomSettings.map((room) => ({ ...room, cleaningMode, coverageSetting })),
        },
      };
    }
    case "set-use-room-schedule":
      if (state.workflow === "rooms" && !canSelectRooms(state)) return state;
      return {
        ...state,
        selection: { ...state.selection, useRoomSchedule: intent.value },
      };
    case "retry-room-preview":
      return { ...state, manualRoomPreviewRetry: state.manualRoomPreviewRetry + 1 };
    case "request-room-cadence-reset":
      if (state.planDraft.id !== intent.planId || state.planDraft.dirty) return state;
      return {
        ...state,
        dialog: "confirmResetCadence",
        cadenceResetRequest: { planId: intent.planId, roomId: intent.roomId, mode: intent.mode },
      };
    case "request-schedule-delete": {
      const catalog = state.resources.plans.value;
      const consumers = catalog?.plans.filter((plan) =>
        plan.rooms.some((room) => room.roomId === intent.roomId && room.cadence?.scope === "shared")) ?? [];
      const request = {
        planId: intent.planId, roomId: intent.roomId, expectedToken: intent.expectedToken,
        roomName: catalog?.rooms.find((room) => room.roomId === intent.roomId)?.name ?? "",
        planNames: consumers.map((plan) => plan.name),
      };
      if (!sharedCadenceDeleteRequestIsCurrent(state, request)) return state;
      return { ...state, dialog: "confirmDeleteSchedule", scheduleDeleteRequest: request };
    }
    // A saved map is a detail of History, so choosing one opens it.
    case "set-floor":
      return {
        ...state,
        dataMode: intent.floorId === "current" ? "live" : "history",
        ...(intent.floorId === "current" ? {} : { workflow: "history" as const }),
        selection: {
          ...state.selection,
          floorId: intent.floorId,
          historyId: null,
        },
      };
    case "select-entry":
      return (state.selection.entryId === intent.entryId && state.selection.entrySource === "user")
        || !state.robots.some((robot) => robot.entryId === intent.entryId)
        ? state
        : { ...state, wifiSignal: null, floorTypes: null, selection: { ...state.selection, entryId: intent.entryId, entrySource: "user" } };
    case "set-history":
      return {
        ...state,
        dataMode: intent.historyId ? "history" : "live",
        ...(intent.historyId ? { workflow: "history" as const } : {}),
        selection: { ...state.selection, historyId: intent.historyId },
      };
    case "select-plan":
      return { ...state, ...planSelection(state, intent.planId, false, intent.origin ?? "plans") };
    case "set-plan-view":
      if (state.workflow !== "plan") return state;
      if (intent.view === "edit") return {
        ...state,
        planView: "edit",
        expandedRoom: intent.roomId === undefined ? state.expandedRoom : intent.roomId,
      };
      // Run never shows a dirty or unsaved draft: Save or discard first.
      return state.planDraft.id !== null && !state.planDraft.dirty
        ? { ...state, planView: "run", expandedRoom: null }
        : state;
    case "set-plan-enabled":
      // Reflects the Run switch; the effect owns the request.
      return state.workflow === "plan" && state.planView === "run"
        && state.planDraft.id !== null && !state.planDraft.dirty
        ? { ...state, planDraft: { ...state.planDraft, enabled: intent.enabled, dirty: false } }
        : state;
    case "select-area":
      return {
        ...state,
        selection: { ...state.selection, areaId: intent.areaId },
        workflow: intent.workflow === "areaReview" ? "areaReview" : state.workflow,
      };
    case "patch-plan-draft":
      if (state.planWriteBlock) return state;
      if (intent.patch.rooms && intent.patch.rooms.length > MAX_ROOM_SEQUENCE_SIZE
        && !isLegacyPlanReduction(state, intent.patch.rooms)) return state;
      return {
        ...state,
        planDraft: {
          ...state.planDraft,
          ...intent.patch,
          dirty: intent.patch.dirty ?? true,
        },
      };
    case "patch-area-draft":
      return {
        ...state,
        areaDraft: {
          ...state.areaDraft,
          ...intent.patch,
          dirty: intent.patch.dirty ?? true,
        },
      };
    case "set-notice":
      // Validated where every notice is committed (WorkspaceStore.replace).
      return { ...state, notice: intent.notice };
    case "open-dialog":
      return { ...state, dialog: intent.dialog };
    case "dismiss-top-layer": {
      if (state.dialog === "confirmResetCadence" || state.dialog === "confirmDeleteSchedule") {
        return { ...state, dialog: null, cadenceResetRequest: null, scheduleDeleteRequest: null };
      }
      if (needsDraftConfirmation(state, intent)) return { ...state, dialog: "discardDraft" };
      if (state.dialog) return { ...state, dialog: null };
      if (state.precisionOpen) return { ...state, precisionOpen: false };
      if (state.fullMap) return { ...state, fullMap: false };
      // A saved plan's Edit steps back to its Run view; every other workflow
      // steps back to its parent (spaces.ts), and a space's root stays.
      if (state.workflow === "plan" && state.planView === "edit" && state.planDraft.id !== null) {
        return { ...state, planView: "run", expandedRoom: null };
      }
      const parent = parentOf(state);
      return parent === null ? state : { ...state, workflow: parent, precisionOpen: false };
    }
    case "set-home-pin": {
      // Shown at once; the effects write it and put it back if the write fails.
      if (state.homePins.status !== "ready") return state;
      const { kind, id } = intent.pin;
      if (state.homePins.pins.some((pin) => pin.kind === kind && pin.id === id) === intent.pinned) return state;
      const pins = state.homePins.pins.filter((pin) => pin.kind !== kind || pin.id !== id);
      return { ...state, homePins: { ...state.homePins, pins: intent.pinned ? [...pins, { kind, id }] : pins } };
    }
    default:
      // DOM events can come from outside the typed component graph.
      return state;
  }
};
