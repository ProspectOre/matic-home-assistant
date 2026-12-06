import { entryCoherenceIdentity, type PoseModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { wentUnseen } from "./trail-path";

export interface PendingLiveTrailRead {
  readonly before: WorkspaceState;
  readonly poses: {
    readonly pose: PoseModel;
    readonly runContext: Pick<WorkspaceState, "activity" | "lastRun">;
  }[];
}

/** The selected live frame and its owner must still agree when a read returns. */
export const liveTrailReadKey = (state: WorkspaceState): string | null => {
  const entry = state.resources.entry;
  if (!entry || !state.pageActive || state.dataMode !== "live" || state.selection.floorId !== "current"
    || state.selection.entryId !== entry.entryId || !entry.mapFloorCoherent || !entry.mapSessionVerified
    || !entry.mapSessionKey || !state.map.floorCoherent || !state.map.sessionVerified) return null;
  return JSON.stringify([entryCoherenceIdentity(entry), entry.mapSessionKey, state.owner?.userKey, state.owner?.entryKey]);
};

export class LiveTrailContinuity {
  #previousPose: PoseModel | null = null;

  /** Catch up from the recorder when the panel moves frames or stops seeing poses. */
  needsRefresh(state: WorkspaceState, pose: PoseModel): boolean {
    const previous = this.#previousPose;
    this.#previousPose = pose;
    const trail = state.trail;
    if (trail?.id !== "live" || !pose.position || !pose.mapSessionKey
      || state.resources.entry?.mapSessionKey !== pose.mapSessionKey || !liveTrailReadKey(state)) return false;
    return trail.mapSessionKey !== pose.mapSessionKey
      || ((state.resources.entry.nativeSessionActive || state.lastRun?.outcome === "running")
        && wentUnseen(previous?.observedAt ?? null, pose.observedAt));
  }

  resumed(pose: PoseModel | null): void {
    this.#previousPose = pose;
  }
}
