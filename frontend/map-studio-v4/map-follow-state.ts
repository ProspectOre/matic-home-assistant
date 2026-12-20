import type { WorkspaceState } from "./contracts";
import { entryCoherenceIdentity } from "./backend-contracts";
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

const liveFollowView = (state: WorkspaceState): boolean =>
  !state.comparisonActive && state.resources.scene.value?.source === "live";

export const canFollowRobot = (state: WorkspaceState, mode: "follow" | "ride"): boolean => {
  const pose = state.resources.pose.value;
  return state.pageActive && !isMapTask(state.workflow) && liveFollowView(state) && canShowExactPose(state) && pose !== null
    && pose.position !== null && pose.floorCoherent && pose.mapSessionKey !== null
    && pose.mapSessionKey === state.resources.entry?.mapSessionKey
    && (mode !== "ride" || Number.isFinite(pose.heading));
};

const verifiedFollowFrame = (state: WorkspaceState): string | undefined => {
  const entry = state.resources.entry;
  if (entry?.mapSessionKey && entry.mapFloorCoherent && entry.mapSessionVerified) {
    return entryCoherenceIdentity(entry);
  }
  return undefined;
};

/** Retain camera intent during revalidation, without following an unverified frame. */
export const followView = (before: WorkspaceState, state: WorkspaceState): WorkspaceState => {
  let followMode = state.followMode;
  if (followMode === "off") return state.followFrame ? { ...state, followFrame: undefined } : state;

  const entry = state.resources.entry;
  const verifiedFrame = verifiedFollowFrame(state);
  const requestedFrame = before.followMode === "off" ? verifiedFrame : before.followFrame;
  if (!requestedFrame || !state.host.administrator
    || state.dataMode !== "live" || state.selection.floorId !== "current" || state.comparisonActive
    || state.owner?.userKey !== before.owner?.userKey || state.owner?.entryKey !== before.owner?.entryKey
    || entry?.entryId !== before.resources.entry?.entryId
    || (verifiedFrame !== undefined && verifiedFrame !== requestedFrame)) {
    return { ...state, followMode: "off", followFrame: undefined };
  }
  if (verifiedFrame === requestedFrame && canFollowRobot(state, "follow")) {
    followMode = state.view === "three" && Number.isFinite(state.resources.pose.value?.heading) ? "ride" : "follow";
  }
  return state.followMode === followMode && state.followFrame === requestedFrame
    ? state : { ...state, followMode, followFrame: requestedFrame };
};
