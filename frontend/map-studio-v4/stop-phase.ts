import type { WorkspaceState } from "./contracts";

export const smartStopEnding = (state: WorkspaceState): boolean =>
  state.smartStop?.phase === "verifying_completion" || state.smartStop?.phase === "returning_to_dock";

export const stopInFlight = (state: WorkspaceState): boolean =>
  state.command === "settling" || state.activity === "stopping" || state.resources.entry?.stopSettlePending === true;
