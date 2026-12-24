import type { WorkspaceState } from "./contracts";
import { homeState, motionOnly, readyPlans, showsLiveClean } from "./shell-presentation";
import { canEditCoordinates, canStartMotion, heldReasonKey } from "./state";

const heldLine = (state: WorkspaceState, t: (key: string, fallback: string) => string): string => {
  if (state.command === "failed") return t("v4_recheck_robot_reason", "Check the robot, then try again.");
  const held = heldReasonKey(state);
  return held ? t(held.reasonKey, held.reason)
    : canEditCoordinates(state) ? t("v4_reason_robot_operation_waiting", "Waiting for the robot to finish what it's doing.")
      : t("v4_reason_clean_rooms_verification", "Waiting for the map to be ready.");
};

// Home's line under the Now bar, which names the state: why cleaning waits,
// or what to do about it. What the robot is doing, Smart Stop included, is
// the Now bar's. While a clean is under way, Home's live block
// (live-clean.ts) says why its shortcuts wait; otherwise a held Clean bar
// needs this line.
export const homeLine = (state: WorkspaceState, t: (key: string, fallback: string) => string): string => {
  switch (homeState(state)) {
    // Explain how to enable room cleaning or why a start is on hold.
    case "ready":
      if (motionOnly(state)) return "";
      if (readyPlans(state)?.rooms.length === 0) return t("v4_no_rooms_reason", "Name rooms in the Matic app to clean by room.");
      return canStartMotion(state) ? "" : heldLine(state, t);
    // The status bar above names what is disconnected.
    case "reconnecting": case "offline": return t("v4_home_reconnect", "You can clean once it's connected again.");
    case "busy": case "paused": return showsLiveClean(state) || motionOnly(state) ? "" : heldLine(state, t);
    case "robot-unavailable": return t("v4_choose_another_robot", "Choose another robot to open its map.");
    // A saved map or another floor is shown; else the live map is recovering.
    case "read-only": return state.dataMode === "history" ? t("v4_reason_clean_everything_floor", "Show the robot's current floor to clean everything.")
      : state.smartStop ? "" : t("v4_map_recovery_automatic", "The live map will return automatically.");
    default: return ""; // The status bar already explains these states.
  }
};
