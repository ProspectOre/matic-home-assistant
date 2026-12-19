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
  && state.host.connected
  && state.host.robotConnected;

export const canShowExactPose = (state: WorkspaceState): boolean => canShowPoseFrame(state) && state.map.exactPose;

const hasLiveFollowFrame = (state: WorkspaceState): boolean =>
  state.pageActive && !isMapTask(state.workflow) && canShowPoseFrame(state) && state.resources.scene.value?.source === "live";

export const canFollowRobot = (state: WorkspaceState, mode: "follow" | "ride"): boolean => {
  const pose = state.resources.pose.value;
  return hasLiveFollowFrame(state) && state.map.exactPose && pose !== null
    && pose.position !== null && pose.floorCoherent && pose.mapSessionKey !== null
    && pose.mapSessionKey === state.resources.entry?.mapSessionKey
    && (mode !== "ride" || Number.isFinite(pose.heading));
};

/** Keep camera intent through a transport or pose gap, not across a map or owner change. */
export const followView = (before: WorkspaceState, state: WorkspaceState): WorkspaceState => {
  if (state.followMode === "off") return state;
  const entry = state.resources.entry;
  const previousEntry = before.resources.entry;
  if (state.dataMode !== "live" || isMapTask(state.workflow) || state.comparisonActive
    || !state.host.administrator || state.resources.scene.value?.source !== "live"
    || state.owner?.userKey !== before.owner?.userKey || state.owner?.entryKey !== before.owner?.entryKey
    || !entry?.mapSessionKey || !previousEntry
    || entryCoherenceIdentity(previousEntry) !== entryCoherenceIdentity(entry)) {
    return { ...state, followMode: "off", followOrigin: undefined };
  }
  // The existing pose gate still requires a fresh, verified, writable frame.
  // Keep only the requested camera mode when Home Assistant is revalidating it.
  if (!canFollowRobot(state, "follow")) return state;
  const followMode = state.view === "three" && Number.isFinite(state.resources.pose.value?.heading) ? "ride" : "follow";
  return state.followMode === followMode ? state : { ...state, followMode };
};
