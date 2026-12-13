import type { DateFormat, Localize, NoticePlaceholders, WorkspaceNotice, WorkspaceState } from "./contracts";
import { translate } from "./localize";
import { liveMapFailed } from "./home-map-status";
import { canStartMotion, hasStoppableWork, heldReasonKey, isReadOnlyWorkspace, isSelectedRobotUnavailable, pausedRunEnded, savedMapPosition } from "./state";

const problemTitle = (state: WorkspaceState, t: (key: string, fallback: string) => string): string =>
  state.robotAlert === "bag_full" ? t("v4_bag_full", "Bag is full")
    : state.robotAlert === "bag_missing" ? t("v4_bag_missing", "Bag is missing")
      : t("v4_needs_attention", "Needs attention");

export interface StatusPresentation {
  readonly batteryPercent?: number | null;
  readonly saved?: boolean;
  readonly title: string;
  readonly detail: string;
  readonly estimate?: string | undefined;
  /** True for the idle "Map limited" row, whose sheet body offers Try again. */
  readonly recheck?: boolean;
  /** Run ID for the last-run row, which links to Cleaning history. */
  readonly history?: string;
}

// Success and error always toast. Info and warning toast only when the inline
// slot is out of view and the status line does not already say the same.
export const shouldToast = (notice: WorkspaceNotice, status: StatusPresentation, slotVisible: boolean, text: string): boolean =>
  notice.tone === "success" || notice.tone === "error" || (!slotVisible && text !== status.title && text !== status.detail);

// The sheet's and the toast's bottom offsets over the map, as style
// declarations. The Now bar's pill takes the sheet's band in Full map, so the
// rail, dock and scale lift above it as they do above the sheet (nothing is
// covered). The toast's bottom edge is the sheet's top edge on narrow screens,
// the map's bottom edge (above the Draw dock) on wide ones, and above the pill
// in Full map.
export const mapOffsets = (fullMap: boolean, narrow: boolean, draw: boolean, sheet: number): [string, string] => {
  const dock = !narrow && draw;
  return [
    `--map-sheet-offset:${fullMap ? "calc(var(--ms-control-lg) + 3 * var(--ms-space-3))" : narrow ? `${sheet}px` : "0px"}`,
    `--ms-toast-offset:${fullMap
      ? `calc(var(--ms-control-lg) + 3 * var(--ms-space-3) + max(var(--ms-space-3), var(--ms-safe-bottom)) + ${narrow ? "52px" : dock ? "5.25rem" : "0px"})`
      : narrow ? `calc(${sheet}px + var(--ms-space-2))` : dock ? "5.25rem" : "4.75rem"}`,
  ];
};

// How managed_executor.py matches a firmware room phrase to a room's ID or
// name: case, spacing and a leading "the" aside.
export const roomKey = (name: string | null): string => name?.toLowerCase().replace(/\s+/gu, " ").trim().replace(/^the /u, "") ?? "";

// A live map that failed to load with no saved map to stand in reads as
// unavailable, like a map Home Assistant holds back.
const noMapToShow = (state: WorkspaceState): boolean =>
  state.coherence === "unavailable" || state.coherence === "blocked"
  || (liveMapFailed(state) && !state.map.available);

export const statusCopy = (state: WorkspaceState, localize?: Localize, dates?: DateFormat): StatusPresentation => {
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(localize, key, fallback, placeholders, dates);
  const confirmedRooms = (run: { completedRoomCount: number; roomCount: number }): string =>
    t("v4_rooms_confirmed", "{completed} of {total} rooms done", { completed: run.completedRoomCount, total: run.roomCount });
  // Home Assistant confirms a mission's rooms from the robot's record of it,
  // which it reads when the mission ends. Until then the queue says what is left.
  const roomsLeft = (run: { runId: string; roomCount: number }): string | undefined => {
    const queue = state.resources.queue.value;
    if (!queue || queue.entryId !== state.selection.entryId || queue.runId !== run.runId
      || (queue.source !== "robot" && queue.source !== "executor")) return undefined;
    const left = new Set(queue.steps.filter((step) => step.kind === "room").map((step) => step.id)).size;
    return left > 0 && left <= run.roomCount
      ? t("v4_rooms_left", "{left} of {total} rooms left", { left, total: run.roomCount }) : undefined;
  };
  const roomProgressEstimate = (): string | undefined => {
    const timing = state.lastRun?.outcome === "running" ? state.lastRun.estimate : undefined;
    const area = roomKey(state.currentArea);
    return state.activity === "cleaning" && state.coherence === "current" && timing && area
      && (area === roomKey(timing.room) || area === roomKey(timing.roomId))
      ? t("v4_room_estimated_time_progress", "Estimated room progress: {percent}% (based on time)", { percent: timing.percent }) : undefined;
  };
  if (!state.host.connected) return { title: t("v4_reconnecting", "Reconnecting"), detail: t("v4_ha_offline", "Home Assistant is offline") };
  if (!state.host.administrator) return { title: t("v4_access_required", "Access required"), detail: t("v4_admin_only", "Administrator only") };
  if (state.host.robotCount === 0) return { title: t("v4_no_robot_short", "No robot"), detail: "" };
  if (isSelectedRobotUnavailable(state)) return { title: t("v4_selected_robot_unavailable", "Selected robot unavailable"), detail: t("v4_choose_another_robot", "Choose another robot to open its map.") };
  if (!state.host.robotConnected) return { title: t("v4_robot_offline", "Robot offline"), detail: t("v4_last_map_read_only", "Last known map · read only") };
  // The alert is the title; Home's line under it says what to do.
  if (state.activity === "problem") return { title: problemTitle(state, t), detail: "" };
  // From the press until the robot or the backend's fence settles.
  if (state.command === "settling" || state.activity === "stopping" || state.resources.entry?.stopSettlePending) {
    return { title: t("v4_stopping", "Stopping"), detail: t("v4_waiting_robot", "Waiting for the robot") };
  }
  if (state.smartStop) {
    const detail = state.smartStop.phase === "returning_to_dock"
      ? t("v4_smart_stop_returning_detail", "Smart Stop is returning to the dock.")
      : state.smartStop.phase === "verifying_completion"
      ? t("v4_smart_stop_checking_reason", "Checking the result before docking.")
      : state.activity === "paused"
      ? t("v4_smart_stop_paused_detail", "Resume to finish this clean, or stop now and dock.")
      : state.smartStop.target
        ? t("v4_smart_stop_named_detail", "Finishing {target}, then returning to the dock.", { target: state.smartStop.target })
        : state.smartStop.kind === "area"
          ? t("v4_smart_stop_area_detail", "Finishing this area, then returning to the dock.")
          : t("v4_smart_stop_room_detail", "Finishing this room, then returning to the dock.");
    return { title: t("v4_smart_stop", "Smart Stop"), detail,
      estimate: state.smartStop.phase === "finishing_room" ? roomProgressEstimate() : undefined };
  }
  // A saved map or a comparison names itself only while the robot is not working.
  const working = hasStoppableWork(state) || state.activity === "starting";
  if (state.comparisonActive && !working) return { title: t("v4_comparison_read_only_status", "Comparing saved maps"), detail: t("v4_comparison_read_only_detail", "Read-only comparison · live map unchanged") };
  if (state.dataMode === "history" && !state.comparisonActive && !working) {
    // The date and place of the saved map, as the chip says.
    const saved = savedMapPosition(state);
    return {
      saved: !!saved && state.map.available,
      title: t("v4_saved_map", "Saved map"),
      detail: saved ? t("v4_saved_map_position", "{date} · {position} of {count}", { date: { date: saved.date }, position: saved.position, count: saved.count }) : "",
    };
  }
  if (!state.comparisonActive && (state.coherence === "verifying" || state.coherence === "booting")) {
    return { title: t("v4_locating", "Locating"), detail: t("v4_finding_map", "Finding the current map") };
  }
  if ((state.resources.entry?.planRunning || state.resources.entry?.runnerLocked || state.resources.entry?.nativeSessionActive)
    && (state.activity === "idle" || state.activity === "docked" || state.activity === "unknown")) {
    return {
      title: t("v4_task_in_progress", "Run in progress"),
      detail: noMapToShow(state)
        ? t("v4_task_map_unavailable", "The live map is unavailable; the current clean continues.")
        : state.activity === "docked"
        ? t("v4_task_docked", "Robot docked; the clean has not finished.")
        : t("v4_task_waiting", "Waiting for the clean to continue or finish."),
    };
  }
  if (state.activity === "starting" || (state.command === "starting" && (state.activity === "idle" || state.activity === "docked" || state.activity === "unknown"))) {
    return { title: t("v4_action_starting", "Starting"), detail: t("v4_action_starting_detail", "Waiting for the robot to begin") };
  }
  const mapUnavailable = noMapToShow(state);
  const battery = state.batteryPercent === null ? "" : t("v4_battery", "{percent}% battery", { percent: state.batteryPercent });
  // Row 11: the room the robot reports, when it is a room on this floor.
  const area = roomKey(state.currentArea);
  const room = state.dataMode === "live" && area && state.resources.scene.value?.metadata.rooms.find((candidate) => roomKey(candidate.name) === area || roomKey(candidate.id) === area)?.name;
  if (state.activity === "cleaning") {
    const progress = state.lastRun?.outcome === "running" ? state.lastRun : null;
    const run = state.robotRun;
    const minutes = run?.remainingSeconds == null ? null : Math.max(1, Math.round(run.remainingSeconds / 60));
    // The robot's whole-run estimate stands in when no room estimate applies.
    const estimate = roomProgressEstimate() ?? (run?.percent != null && minutes !== null
      ? t("v4_run_time_left", "{percent}% done · about {minutes} min left", { percent: run.percent, minutes })
      : undefined);
    // Nothing is confirmed during a run's first mission, so "0 done" would
    // read as no progress: without the queue, say nothing about the count.
    const rooms = progress
      ? roomsLeft(progress) ?? (progress.completedRoomCount ? confirmedRooms(progress) : "") : "";
    const title = run?.phase === "interior" ? t("v4_cleaning_interior", "Cleaning the interior")
      : run?.phase === "edges" ? t("v4_cleaning_edges", "Cleaning edges")
      : run?.phase === "toekicks" ? t("v4_cleaning_toekicks", "Cleaning toekicks")
      : t("v4_cleaning", "Cleaning");
    return {
      title,
      estimate,
      detail: mapUnavailable ? t("v4_active_map_unavailable", "Live map unavailable")
        : [rooms, room ? t("v4_cleaning_room", "In {room}", { room }) : ""].filter(Boolean).join(" · ") || (progress ? "" : battery),
    };
  }
  if (state.activity === "heading_to_sink") return {
    title: t("v4_heading_to_sink", "Heading to the sink"),
    detail: t("v4_heading_to_sink_detail", "Out of water. Cleaning carries on after a refill."),
  };
  if (state.activity === "waiting_for_refill") return {
    title: t("v4_waiting_for_refill", "Waiting for a water refill"),
    detail: t("v4_waiting_for_refill_detail", "Refill the water tank and close the lid. Cleaning carries on after that."),
  };
  if (state.activity === "recharging") return { title: t("v4_recharging", "Charging to resume"), detail: battery || t("v4_recharging_detail", "Will resume automatically when ready") };
  if (state.activity === "paused" && !pausedRunEnded(state)) return {
    title: room ? t("v4_paused_in_room", "Paused in {room}", { room }) : t("v4_paused", "Paused"),
    detail: t("v4_can_resume", "Cleaning can resume"),
  };
  if (state.activity === "returning") return { title: t("v4_returning", "Returning"), detail: t("v4_going_dock", "Going to the dock") };
  if (mapUnavailable) return {
    title: t("v4_map_unavailable", "Map unavailable"),
    detail: t("v4_map_unavailable_status", "Home Assistant can't show the map right now, so cleaning can't start."),
  };
  // A degraded map while idle can persist, so say so and
  // offer the recheck at once rather than a Ready beside "Finding the map".
  if (state.coherence === "degraded") return {
    title: t("v4_map_limited", "Map limited"),
    detail: state.rechecking
      ? t("v4_locating_rechecking", "Checking again")
      : t("v4_cleaning_blocked", "Cleaning can't start"),
    recheck: true,
  };
  if (state.lastRun && state.lastRun.outcome !== "running" && (state.activity === "docked" || state.activity === "idle" || pausedRunEnded(state))) {
    const run = state.lastRun;
    return {
      title: run.outcome === "unverified" ? t("v4_last_run_unverified", "Last run unverified") : t("v4_last_run_partial", "Last run did not finish"),
      detail: run.roomCount ? confirmedRooms(run) : "",
      history: run.runId,
    };
  }
  return {
    title: state.activity === "docked" ? t("v4_docked", "Docked") : t("v4_ready", "Ready"),
    detail: battery,
    batteryPercent: state.batteryPercent,
  };
};

/**
 * Home's one state, checked in the strip's order. It gives Home's one line
 * under the Now bar and decides which cleaning choices show, so nothing is
 * stated twice (MS-HOME-03).
 */
type HomeKind =
  | "ready" | "locating" | "busy" | "paused" | "problem" | "map-unavailable" | "map-limited"
  | "offline" | "reconnecting" | "administrator" | "robot-unavailable" | "read-only" | "setup";

// Home reads the catalog only once it is ready: a read
// in flight or failed keeps the last catalog (loadPlans) but shows as such,
// as the picker's own loading and unavailable lines do.
export const readyPlans = (state: WorkspaceState) => (state.resources.plans.status === "ready" ? state.resources.plans.value : null);

export const homeState = (state: WorkspaceState): HomeKind => {
  const { host } = state;
  if (!host.connected) return "reconnecting";
  if (!host.administrator) return "administrator";
  if (host.robotCount === 0) return "setup";
  if (isSelectedRobotUnavailable(state)) return "robot-unavailable";
  if (!host.robotConnected) return "offline";
  if (isReadOnlyWorkspace(state)) return "read-only";
  if (state.activity === "problem") return "problem";
  if ((hasStoppableWork(state) && state.activity !== "paused")
    || state.activity === "stopping" || state.command === "settling"
    || state.resources.entry?.stopSettlePending === true) return "busy";
  if (state.activity === "paused") return "paused";
  if (noMapToShow(state)) return "map-unavailable";
  if (state.coherence === "degraded") return "map-limited";
  if (state.coherence === "verifying" || state.coherence === "booting") return "locating";
  return "ready";
};

// Home's line under the Now bar, which names the state: why cleaning waits,
// or what to do about it. What the robot is doing, Smart Stop included, is
// the Now bar's.
const homeLine = (kind: HomeKind, state: WorkspaceState, t: (key: string, fallback: string) => string): string => {
  switch (kind) {
    // Ready, a held Clean bar button still says why: no named rooms, or what
    // holds a start (home-root.ts).
    case "ready": {
      if (readyPlans(state)?.rooms.length === 0) return t("v4_no_rooms_reason", "Can't clean rooms until you name them in the Matic app.");
      if (canStartMotion(state)) return "";
      const held = state.command === "failed"
        ? { reason: "Refresh the robot state before trying the action again.", reasonKey: "v4_recheck_robot_reason" }
        : heldReasonKey(state) ?? { reason: "Waiting for the robot to finish what it's doing.", reasonKey: "v4_reason_robot_operation_waiting" };
      return t(held.reasonKey, held.reason);
    }
    case "locating": return t("v4_reason_locating", "Waiting for the robot to confirm which floor it is on.");
    case "busy": return t("v4_home_busy_detail", "You can start a new clean when it's done.");
    case "paused": return t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.");
    case "problem": return t("v4_attention_body", "Check the robot or the Matic app, then start a new clean.");
    case "map-unavailable": return t("v4_map_unavailable_status", "Home Assistant can't show the map right now, so cleaning can't start.");
    case "map-limited": return t("v4_map_limited_body", "Home Assistant can show this map but can't confirm it well enough to start cleaning.");
    case "offline": return t("v4_robot_offline_body", "Check that the robot is on and connected to your network. You can start a clean once it reconnects.");
    case "reconnecting": return t("v4_reconnecting_body", "You can start a clean once Home Assistant reconnects and the robot is ready.");
    case "administrator": return t("v4_admin_body", "Ask a Home Assistant administrator to open this map.");
    case "robot-unavailable": return t("v4_choose_another_robot", "Choose another robot to open its map.");
    // A saved map or another floor is shown; else the live map is recovering.
    case "read-only": return state.dataMode === "history" ? t("v4_reason_clean_everything_floor", "Show the robot's current floor to clean everything.")
      : state.smartStop ? "" : t("v4_map_recovery_automatic", "Cleaning becomes available automatically when the live map is ready.");
    case "setup": return t("v4_no_robot_body", "Open Matic (Unofficial) to add a robot or check its connection.");
  }
};

/** Home's copy: its heading, "Home", is for assistive technology only; the Now bar leads. */
export const homeWorkflowCopy = (state: WorkspaceState, localize?: Localize): {
  readonly title: string;
  readonly description: string;
} => {
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string => translate(localize, key, fallback, placeholders);
  return { title: t("v4_space_home", "Home"), description: homeLine(homeState(state), state, t) };
};

/** The selected robot's name, as its choice is labelled; null when it is not one of the robots. */
export const robotName = (state: WorkspaceState): string | null =>
  state.robots.find((robot) => robot.entryId === state.selection.entryId)?.label ?? null;

/** Home shows nothing to act on, so no space opens: no access, no robot, or the selected one gone. */
export const spacesClosed = (state: WorkspaceState): boolean => {
  const kind = homeState(state);
  return kind === "administrator" || kind === "setup" || kind === "robot-unavailable";
};
