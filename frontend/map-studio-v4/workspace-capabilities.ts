import type {
  CoordinateEditCapture, CoordinateEditTool, NoButtonAction, PrimaryAction, WorkspaceState,
} from "./contracts";
import { forcesTop } from "./workspace-values";
import { entryCoherenceIdentity } from "./backend-contracts";

/** Saved plans load for their editor, room selector, or pinned home shortcuts. */
export const needsPlanCatalog = (state: WorkspaceState): boolean =>
  state.workflow === "plan" || state.workflow === "plans" || state.workflow === "rooms"
  || state.homePins.pins.some((pin) => pin.kind === "plan")
  || (state.activity === "cleaning" && state.optionalUiReady && state.resources.plans.status !== "error"
    && canReadFloorResources(state));

/** History loads only when the user opens History or selects a saved floor. */
export const needsHistoryCatalog = (state: WorkspaceState): boolean =>
  state.workflow === "history" || state.dataMode === "history"
  || state.selection.floorId !== "current";

/** Admit only known floors when no unsaved area drawing blocks navigation. */
export const floorSelectionAllowed = (state: WorkspaceState, floorId: string): boolean => {
  const history = state.resources.history.value;
  if (!history || !state.resources.entry) return false;
  if (floorId !== "current" && !history.floors.some((floor) => floor.id === floorId)) return false;
  return !((state.workflow === "draw" || state.workflow === "areaReview")
    && (state.draw.dirty || state.areaDraft.dirty));
};

/** Admit a known saved observation, or a valid return to the live floor. */
export const historySelectionAllowed = (state: WorkspaceState, snapshotId: string | null): boolean => {
  if (!snapshotId) return floorSelectionAllowed(state, "current");
  const floor = state.resources.history.value?.floors.find((candidate) =>
    candidate.snapshots.some((snapshot) => snapshot.id === snapshotId));
  return Boolean(floor && floorSelectionAllowed(state, floor.id));
};

export const canShowLiveMap = (state: WorkspaceState): boolean =>
  state.dataMode === "live"
  && state.map.available
  && (state.coherence === "current" || state.coherence === "degraded" || state.coherence === "verifying")
  && state.host.administrator;

export const isSelectedRobotUnavailable = (state: WorkspaceState): boolean =>
  state.selection.entryId !== null && state.robots.length > 0
  && !state.robots.some((robot) => robot.entryId === state.selection.entryId);

const canShowPoseFrame = (state: WorkspaceState): boolean =>
  canShowLiveMap(state)
  && !state.floor.readOnly
  // A degraded map stream can still have an independently verified floor,
  // session, and exact pose. Keep that marker only on a verified live scene;
  // a read-only snapshot must wait for its replacement even if pose arrives
  // first. Coordinate editing and motion require fully current coherence.
  && (state.coherence === "current" || state.coherence === "degraded")
  && state.map.floorCoherent
  && state.map.sessionVerified
  && state.host.connected
  && state.host.robotConnected;

export const canShowExactPose = (state: WorkspaceState): boolean => canShowPoseFrame(state) && state.map.exactPose;

export const canFollowRobot = (state: WorkspaceState, mode: "follow" | "ride"): boolean => {
  const pose = state.resources.pose.value;
  return state.pageActive && !forcesTop(state) && canShowExactPose(state)
    && state.resources.scene.value?.source === "live" && pose !== null
    && pose.position !== null && pose.floorCoherent && pose.mapSessionKey !== null
    && pose.mapSessionKey === state.resources.entry?.mapSessionKey
    && (mode !== "ride" || (typeof pose.heading === "number" && Number.isFinite(pose.heading)));
};

/** Following pauses, rather than ends, while the same robot's live map waits for its next pose. */
export const followWaitsForPose = (before: WorkspaceState, state: WorkspaceState): boolean => {
  const entry = state.resources.entry;
  return state.followMode !== "off" && state.followMode === before.followMode
    && state.pageActive && !forcesTop(state) && canShowPoseFrame(state)
    && state.resources.scene.value?.source === "live" && Boolean(entry?.mapSessionKey && before.resources.entry)
    && entryCoherenceIdentity(before.resources.entry!) === entryCoherenceIdentity(entry!);
};

/** Robot-wide settings do not depend on the selected map or floor. */
export const canChangeRobotSetting = (state: WorkspaceState): boolean =>
  state.pageActive && state.host.administrator && state.host.connected
  && state.host.robotConnected && state.command === "idle"
  && state.deepMop != null && state.deepMop.enabled !== null
  && !state.managedLock && !hasStoppableWork(state);

export const canEditCoordinates = (state: WorkspaceState): boolean =>
  !state.planWriteBlock && state.map.complete && canReadFloorResources(state);

const coordinateEditAllowed = (state: WorkspaceState, tool: CoordinateEditTool): boolean =>
  state.workflow === "draw"
  && state.draw.tool === tool
  && state.dialog === null
  && (state.command === "idle" || state.command === "failed")
  && canEditCoordinates(state);

export const captureCoordinateEdit = (
  state: WorkspaceState,
  tool: CoordinateEditTool,
): CoordinateEditCapture | null => coordinateEditAllowed(state, tool)
  ? {
    generation: state.generation,
    tool,
    baselineCircles: state.draw.circles,
    baselineOutline: state.draw.outline ?? null,
  }
  : null;

export const hasCoordinateEditAdmission = (
  state: WorkspaceState,
  capture: CoordinateEditCapture | null,
): capture is CoordinateEditCapture => capture !== null
  && state.generation === capture.generation
  && state.draw.circles === capture.baselineCircles
  && (state.draw.outline ?? null) === capture.baselineOutline
  && coordinateEditAllowed(state, capture.tool);

/**
 * Floor-scoped metadata is safe to fetch before the rendered scene is fully
 * complete. Keep this read capability separate from coordinate edits and
 * motion, which continue to require canEditCoordinates/canStartMotion.
 */
export const canReadFloorResources = (state: WorkspaceState): boolean =>
  state.pageActive && canShowLiveMap(state)
  && state.coherence === "current"
  && state.map.floorCoherent
  && state.map.sessionVerified
  && state.host.connected
  && state.host.robotConnected
  && !state.floor.readOnly;

export const robotReadyToStart = (state: WorkspaceState): boolean =>
  canEditCoordinates(state)
  && !state.managedLock
  && (state.activity === "idle" || state.activity === "docked");

export const canStartMotion = (state: WorkspaceState): boolean =>
  state.command === "idle" && robotReadyToStart(state);

type Reason = { readonly reason: string; readonly reasonKey: string };

// While a command runs, the edits that would race it are held and say why;
// choosing a tool stays open, since painting is refused anyway.
export const heldReasonKey = (state: WorkspaceState): Reason | null =>
  state.command === "pending" || state.planWriteBlock ? { reason: "Waiting for the current change to finish.", reasonKey: "v4_reason_stop_busy" }
    : state.command === "starting" ? { reason: "Waiting for the robot to begin.", reasonKey: "v4_reason_starting" }
      : state.command === "settling" ? { reason: "Waiting for the robot to stop.", reasonKey: "v4_reason_stop" }
        : null;

/**
 * A plan run the robot was paused in that Home Assistant has since ended, as
 * when the hold outlasts the plan's completion timeout: the robot may still
 * report paused, but there is no run left to resume.
 */
export const pausedRunEnded = (state: WorkspaceState): boolean =>
  state.activity === "paused" && state.heldRunId !== null
  && state.lastRun?.runId === state.heldRunId && state.lastRun.outcome !== "running";

/** Someone allowed to move the robot, on a page that can reach it. */
export const hostCanMove = (state: WorkspaceState): boolean =>
  state.pageActive && state.host.connected && state.host.administrator && state.host.robotConnected;

// A catalog write in flight (pending) never holds Stop, Pause or Resume: they
// move a robot that is already out, and need no current map.
const motionFree = (state: WorkspaceState): boolean => state.command === "idle" || state.command === "pending";

export const canResumeMotion = (state: WorkspaceState): boolean =>
  hostCanMove(state) && motionFree(state)
  && state.activity === "paused"
  && state.resources.entry?.stopSettlePending !== true
  && !pausedRunEnded(state);

/** Pause holds the clean in place; a Smart Stop already ending it offers Stop now instead. */
export const canPauseMotion = (state: WorkspaceState): boolean =>
  hostCanMove(state) && motionFree(state) && state.activity === "cleaning" && state.smartStop === null;

export const disabledAction = (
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

export const noButton = (id: string): NoButtonAction => ({ id, enabled: false });

export const hasStoppableWork = (state: WorkspaceState): boolean =>
  state.command === "starting"
  || state.smartStop !== null
  || state.activity === "cleaning" || state.activity === "paused"
  || state.activity === "returning" || state.activity === "recharging"
  || (state.resources.entry?.entryId === state.selection.entryId
    && (state.resources.entry?.runnerLocked === true
      || state.resources.entry?.planRunning === true
      || state.resources.entry?.nativeSessionActive === true));

/** Rooms can be picked only on an editable map with no robot work to stop. */
export const canSelectRooms = (state: WorkspaceState): boolean => canEditCoordinates(state) && !hasStoppableWork(state);

export const canStopMotion = (state: WorkspaceState): boolean =>
  hostCanMove(state) && (motionFree(state) || state.command === "failed" || state.command === "starting")
  && hasStoppableWork(state);

/**
 * Motion, account and map decisions stay available without the workflow UI
 * chunk. Stop, Pause and Resume are the Now bar's (now-bar.ts), never a
 * screen's primary.
 */
export const selectGlobalPrimaryAction = (state: WorkspaceState): PrimaryAction | NoButtonAction | null => {
  const editingDraft = (state.workflow === "plan" && state.planDraft.dirty)
    || ((state.workflow === "draw" || state.workflow === "areaReview")
      && (state.draw.dirty || state.areaDraft.dirty));
  if (state.command === "failed" && !editingDraft) {
    return {
      id: "recheck-status",
      label: "Check robot status",
      labelKey: "v4_recheck_robot",
      kind: "primary",
      enabled: state.host.connected && state.host.administrator && state.host.robotConnected,
      reason: "Refresh the robot state before trying the action again.",
      reasonKey: "v4_recheck_robot_reason",
    };
  }
  if (state.activity === "stopping" || state.command === "settling") {
    return noButton("stopping");
  }
  // A Pause or Resume in flight is not a start: the space keeps its own action.
  if (state.command === "starting" && state.activity !== "cleaning" && state.activity !== "paused") {
    return disabledAction("starting", "Starting", "Waiting for the robot to begin.", "v4_action_starting", "v4_reason_starting");
  }
  if (!state.host.connected) {
    return noButton("reconnecting");
  }
  if (!state.host.administrator) {
    return noButton("administrator");
  }
  if (state.host.robotCount === 0) {
    // The one primary that is a link: it opens the integration page, so the
    // view renders an anchor and never dispatches it.
    return {
      id: "setup",
      label: "Open integration",
      labelKey: "v4_open_integration",
      kind: "link",
      href: "/config/integrations/integration/matic_robot",
      enabled: true,
    };
  }
  if (isSelectedRobotUnavailable(state)) {
    return noButton("choose-robot");
  }
  if (state.activity === "problem") {
    return noButton("problem");
  }
  if (!state.host.robotConnected) {
    return noButton("robot-offline");
  }
  if (state.coherence === "unavailable" || state.coherence === "blocked") {
    return noButton("map-unavailable");
  }
  if (state.coherence !== "current") {
    return noButton("locating");
  }
  if (state.workflow === "none") return noButton("choose-cleaning");
  return null;
};

/** The saved map on show: its time and place among the floor's snapshots. */
export const savedMapPosition = (state: WorkspaceState): { readonly date: string; readonly position: number; readonly count: number } | null => {
  if (state.dataMode !== "history") return null;
  const snapshots = state.resources.history.value?.floors.find((floor) => floor.id === state.selection.floorId)?.snapshots ?? [];
  const index = snapshots.findIndex((snapshot) => snapshot.id === state.selection.historyId);
  return index < 0 ? null : { date: snapshots[index]!.createdAt, position: index + 1, count: snapshots.length };
};

/** Go to room sits beside Clean when one room is picked and the robot can move. */
export const selectGoToRoomAction = (state: WorkspaceState): PrimaryAction | null =>
  state.workflow === "rooms" && state.dataMode === "live" && !state.floor.readOnly
  && state.selection.roomIds.length === 1 && canStartMotion(state)
    ? { id: "go-to-room", label: "Go to room", labelKey: "v4_action_go_to_room", kind: "neutral", enabled: true }
    : null;

const SCALE_OPTIONS_METERS = [2, 1, 0.5, 0.25, 0.1, 0.05] as const;

export const mapScale = (
  pixelsPerMeter: number,
): { readonly meters: number; readonly pixels: number; readonly label: string } | null => {
  if (!Number.isFinite(pixelsPerMeter) || pixelsPerMeter <= 0) return null;
  const meters = SCALE_OPTIONS_METERS.reduce((best, candidate) => {
    const distance = Math.abs(candidate * pixelsPerMeter - 64);
    const bestDistance = Math.abs(best * pixelsPerMeter - 64);
    return distance < bestDistance ? candidate : best;
  });
  return {
    meters,
    pixels: meters * pixelsPerMeter,
    label: meters < 1 ? `${Math.round(meters * 100)} cm` : `${meters} m`,
  };
};
