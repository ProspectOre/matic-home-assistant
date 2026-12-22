import type { WorkspaceState } from "./contracts";
import { isMapTask } from "./task-presentation";

export const canShowLiveMap = (state: WorkspaceState): boolean =>
  state.dataMode === "live"
  && state.map.available
  && (state.coherence === "current" || state.coherence === "degraded" || state.coherence === "verifying")
  && state.host.administrator;

export const canShowPoseFrame = (state: WorkspaceState): boolean =>
  canShowLiveMap(state)
  && !state.floor.readOnly
  // A degraded map stream can still have an independently verified floor,
  // session, and exact pose. Keep that marker only on a verified live scene;
  // a read-only snapshot must wait for its replacement even if pose arrives
  // first. Coordinate editing and motion require fully current coherence.
  && state.coherence !== "verifying"
  && state.map.floorCoherent
  && state.map.sessionVerified
  && state.host.connected && state.host.robotConnected;

export const canShowExactPose = (state: WorkspaceState): boolean => canShowPoseFrame(state) && state.map.exactPose;

export const canFollowRobot = (state: WorkspaceState, mode: "follow" | "ride"): boolean => {
  const pose = state.resources.pose.value;
  return state.pageActive && !state.comparisonActive && !isMapTask(state.workflow) && state.workflow !== "rooms"
    && state.resources.scene.value?.source === "live" && canShowExactPose(state) && pose !== null
    && pose.position !== null && pose.floorCoherent && pose.mapSessionKey !== null
    && pose.mapSessionKey === state.resources.entry?.mapSessionKey
    && (mode !== "ride" || Number.isFinite(pose.heading));
};

export const workspaceOwnerChanged = (before: WorkspaceState, after: WorkspaceState): boolean =>
  before.owner?.userKey !== after.owner?.userKey || before.owner?.entryKey !== after.owner?.entryKey;

/** Pause the camera through revalidation; only a verified replacement ends the intent. */
export const followView = (before: WorkspaceState, state: WorkspaceState): WorkspaceState => {
  if (state.followMode === "off") return state;
  if (!before.draftMapSessionKey || !state.host.administrator || state.comparisonActive || state.dataMode !== "live"
    || state.draftMapSessionKey !== before.draftMapSessionKey
    || state.draftFloorOrdinal !== before.draftFloorOrdinal
    || workspaceOwnerChanged(before, state)
    || state.resources.entry?.entryId !== before.resources.entry?.entryId
    || state.resources.entry?.mapSceneEpoch !== before.resources.entry?.mapSceneEpoch) {
    return { ...state, followMode: "off" };
  }
  if (!canFollowRobot(state, "follow")) return state;
  const followMode = state.view === "three" && Number.isFinite(state.resources.pose.value?.heading) ? "ride" : "follow";
  return state.followMode === followMode ? state : { ...state, followMode };
};
