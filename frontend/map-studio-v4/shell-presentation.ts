import type { TemplateResult } from "lit";
import { unconfirmed } from "./robot-motion-controller";
import { smartStopEnding, stopInFlight } from "./stop-phase";
import type { DateFormat, Localize, NoticePlaceholders, WorkspaceNotice, WorkspaceState } from "./contracts";
import { translate } from "./localize";
import { liveMapFailed } from "./home-map-status";
import { canEditCoordinates, canShowLiveMap, canStartMotion, hasKnownWork, hasStoppableWork, heldReasonKey, isReadOnlyWorkspace, isSelectedRobotUnavailable, lastCleanCheck, pausedRunEnded, roomKey, savedMapPosition } from "./state";

export interface StatusPresentation {
  readonly batteryPercent?: number | null;
  readonly meter?: { readonly value: number; readonly label: string; readonly text: string };
  readonly saved?: boolean;
  readonly title: string;
  readonly detail: string;
  readonly estimate?: string | undefined;
  /** Home may add Tiptoe's quiet hours after this detail (homeStatus in home-clean-history.ts). */
  readonly quiet?: boolean;
  /** Home adds how the last clean ended under the status, never in its place. */
  readonly lastClean?: TemplateResult | undefined;
}

// Avoid announcing an uncertain command in two visible places. Other
// errors and successes always toast. Info and warning toast only when the inline
// slot is out of view and the status line does not already say the same.
export const shouldToast = (notice: WorkspaceNotice, status: StatusPresentation, slotVisible: boolean, text: string): boolean =>
  notice.tone === "success" || (notice.tone === "error" && notice.key !== unconfirmed.key) || (!slotVisible && text !== status.title && text !== status.detail);

// The sheet's and the toast's bottom offsets over the map, as style
// declarations. The Now bar's pill takes the sheet's band in Full map, so the
// rail, dock and scale lift above it as they do above the sheet (nothing is
// covered). The toast's bottom edge is the sheet's top edge on narrow screens,
// the map's bottom edge (above the Draw dock) on wide ones, and above the pill
// in Full map.
export const mapOffsets = (fullMap: boolean, narrow: boolean, draw: boolean, sheet: number): [string, string] => [
  `--map-sheet-offset:${fullMap ? "calc(var(--ms-control-lg) + 3 * var(--ms-space-3))" : narrow ? `${sheet}px` : "0px"}`,
  `--ms-toast-offset:${fullMap
    ? `calc(var(--ms-control-lg) + 3 * var(--ms-space-3) + max(var(--ms-space-3), var(--ms-safe-bottom)) + ${narrow ? "52px" : draw ? "5.25rem" : "0px"})`
    : narrow ? `calc(${sheet}px + var(--ms-space-2))` : "calc(5.25rem + var(--ms-safe-bottom))"}`,
];

// A live map that failed to load with no saved map to stand in reads as
// unavailable, like a map Home Assistant holds back.
const noMapToShow = (state: WorkspaceState): boolean =>
  state.coherence === "unavailable" || state.coherence === "blocked"
  || (liveMapFailed(state) && !state.map.available);

/** A command nobody confirmed, on a robot that reports no work: starts wait for its own answer. */
const heldAtRest = (state: WorkspaceState): boolean =>
  state.command === "failed" && !!state.unconfirmedStart && (state.activity === "idle" || state.activity === "docked") && !hasKnownWork(state);

const loadingMap = (state: WorkspaceState) =>
  !state.map.available && state.resources.scene.status === "loading";

// Row 11: the room the robot reports, when it is a room on this floor.
export const currentRoom = (state: WorkspaceState): string | undefined => {
  const area = roomKey(state.currentArea);
  return state.dataMode === "live" && state.coherence === "current" && area
    ? state.resources.scene.value?.metadata.rooms.find((candidate) => roomKey(candidate.name) === area || roomKey(candidate.id) === area)?.name : undefined;
};

// The robot's own time remaining, in whole minutes; null when it reports none.
export const minutesLeft = ({ robotRun: run }: WorkspaceState): number | null =>
  run?.remainingSeconds == null || run.remainingSeconds <= 0 ? null : Math.max(1, Math.round(run.remainingSeconds / 60));

/** A refused change to the running clean shows on its row in Home's list, not as a notice, while that list is there. */
export const showsOnRow = (state: WorkspaceState): boolean =>
  !!(state.notice?.target && state.workflow === "none" && state.activity === "cleaning" && !state.smartStop && !state.fullMap
    && state.map.available && state.resources.queue.value?.steps.length && readyPlans(state));

/** What the robot does with its map; a stage that only waits for map work has no title. */
const mappingTitle = (t: (key: string, fallback: string) => string, stage: string | null): string | undefined => {
  if (stage === "mapping") return t("v4_exploring", "Exploring the floor");
  if (stage === "labeling_rooms") return t("v4_labeling_rooms", "Labeling rooms");
  if (stage === "clearing_map") return t("v4_clearing_map", "Clearing the map");
  return undefined;
};

/** What the Robot alert sensor's state is called and what to do about it; `unknown`, `none` and an unavailable sensor name nothing. */
export const alertCopy = (t: (key: string, fallback: string) => string, alert: string | null): StatusPresentation | undefined => {
  if (alert === "bag_full") return { title: t("v4_bag_full", "Bag is full"), detail: t("v4_bag_replace", "Replace the bag and close the lid.") };
  if (alert === "bag_missing") return { title: t("v4_bag_missing", "Bag not detected"), detail: t("v4_bag_insert", "Insert the bag fully and close the lid.") };
  if (alert === "lid_open") return { title: t("v4_lid_open", "Lid is open"), detail: t("v4_lid_close", "Close the lid to carry on.") };
  return undefined;
};

function connectionProblem(state: WorkspaceState) {
  const { host } = state;
  if (!host.connected) return host.waitingForRobot ? "offline" : "reconnecting";
  if (host.robotCount === 0) return "setup";
  if (isSelectedRobotUnavailable(state)) return "robot-unavailable";
  if (!host.robotConnected) return "offline";
  return undefined;
}

/** `runUnderway`: whether a run goes on while the robot stands still, which the household view reads from Home Assistant instead of the catalog. */
export const statusCopy = (
  state: WorkspaceState, localize?: Localize, dates?: DateFormat,
  runUnderway = !!(state.resources.entry?.planRunning || state.resources.entry?.runnerLocked || state.resources.entry?.nativeSessionActive),
): StatusPresentation => {
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(localize, key, fallback, placeholders, dates);
  const roomProgressEstimate = (): string | undefined => {
    const timing = state.lastRun?.outcome === "running" ? state.lastRun.estimate : undefined;
    const area = roomKey(state.currentArea);
    return state.activity === "cleaning" && state.coherence === "current" && timing && timing.percent < 100 && area
      && (area === roomKey(timing.room) || area === roomKey(timing.roomId))
      ? t("v4_room_estimate", "About {percent}% of this room", { percent: timing.percent }) : undefined;
  };
  const unavailable = connectionProblem(state);
  if (unavailable === "reconnecting") return { title: t("v4_reconnecting", "Reconnecting to Home Assistant"), detail: canShowLiveMap(state) ? t("v4_last_map_read_only", "Last known map · read only") : "" };
  if (unavailable === "setup") return { title: t("v4_no_robot_short", "Connect a robot"), detail: t("v4_no_robot_body", "Add a robot you’ve set up in the Matic app or check its connection.") };
  if (unavailable === "robot-unavailable") return { title: t("v4_selected_robot_unavailable", "Selected robot unavailable"), detail: t("v4_choose_another_robot", "Choose another robot to open its map.") };
  if (unavailable === "offline") return { title: t("v4_robot_offline", "Robot offline"), detail: canShowLiveMap(state)
    ? t("v4_offline_map", "Showing the last map. Check power and Wi-Fi.")
    : t("v4_robot_offline_body", "Check the robot's power and Wi-Fi.") };
  // Nobody confirmed the last command: Matic Map asks the robot by itself (motion-status.ts).
  // At rest that is the status; a robot at work keeps its title.
  const held = state.command === "failed" && state.unconfirmedStart
    && (state.holdReason === "failed" ? t("v4_reload_page", "Reload the page to try again.")
      : state.holdReason ? t(state.holdReason.key, state.holdReason.fallback) : t("v4_waiting_robot", "Waiting for the robot"));
  const alert = alertCopy(t, state.robotAlert);
  if (state.activity === "problem" || (state.activity === "paused" && alert)) {
    if (alert && state.activity === "paused") return { ...alert, detail: held
      || (state.robotAlert === "bag_full" && !pausedRunEnded(state) ? t("v4_bag_resume", "Replace the bag and close the lid. Then press Resume.") : alert.detail) };
    return alert || { title: t("v4_robot_help", "Robot needs help"), detail: t("v4_attention_body", "Check for alerts in the Matic app.") };
  }
  // From the press until the robot turns for home. The backend's fence can hold
  // until just after it docks; the actions it holds say so themselves.
  if (stopInFlight(state) && (state.command === "settling" || state.activity !== "returning" && state.activity !== "docked")) {
    // Home Assistant's Stop and dock both send a robot that stands still home.
    return { title: state.activity === "idle" ? t("v4_stop_return", "Returning to the dock") : t("v4_stopping", "Stopping"),
      detail: t("v4_waiting_robot", "Waiting for the robot") };
  }
  // A photo check drives, stops and drives home like any trip.
  if (state.goingTo === "photo") return { title: t("v4_photo_check_running", "Taking photos"), detail: "" };
  const mapping = mappingTitle(t, state.mapping);
  if (mapping) return { title: mapping, detail: "", quiet: true };
  const pausedTitle = (room?: string | false | null) => room ? t("v4_paused_in_room", "Paused in {room}", { room }) : t("v4_paused", "Paused");
  const stop = state.smartStop;
  if (stop) {
    const detail = t("v4_smart_stop", "Smart Stop");
    if (stop.phase === "returning_to_dock") return { title: t("v4_stop_return", "Returning to the dock"), detail };
    if (stop.phase === "verifying_completion") return { title: t("v4_stop_check", "Checking the result before docking"), detail };
    if (state.activity === "paused") return {
      title: pausedTitle(stop.target), detail: held || t("v4_stop_paused", "Resume to finish, then dock."),
    };
    const title = stop.target
      ? t("v4_stop_target", "Finishing {target}", { target: stop.target })
      : stop.kind === "area" ? t("v4_stop_area", "Finishing this area")
        : t("v4_stop_room", "Finishing this room");
    return { title, detail: held || t("v4_dock_next", "Smart Stop · Docking next"),
      estimate: stop.phase === "finishing_room" && stop.runId === state.lastRun?.runId ? roomProgressEstimate() : undefined };
  }
  // A saved map or a comparison names itself only while the robot is not working.
  const working = hasKnownWork(state) || state.activity === "starting";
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
  if (!working && !state.comparisonActive && (state.coherence === "verifying" || state.coherence === "booting")) {
    return { title: t("v4_locating", "Locating"), detail: state.map.floorCoherent
      ? t("v4_finding_map", "Checking the live map") : t("v4_reason_locating", "Confirming the current floor") };
  }
  const mapUnavailable = noMapToShow(state);
  const idle = state.activity === "idle" || state.activity === "docked" || state.activity === "unknown";
  if (held && heldAtRest(state)) return {
    title: state.holdReason === "failed" ? t("v4_check_failed", "Couldn't check the robot") : t("v4_checking_robot", "Checking the robot"), detail: held };
  // The run is saved before the robot leaves its dock, so a start still says so.
  if (runUnderway && idle && state.command !== "starting") {
    return {
      title: t("v4_task_in_progress", "Run in progress"),
      detail: mapUnavailable
        ? t("v4_task_map_unavailable", "The live map is unavailable. The clean goes on.")
        : state.activity === "docked"
        ? t("v4_task_docked", "The robot is docked. Checking whether the clean is done.")
        : t("v4_task_waiting", "Waiting for the clean to continue or finish."),
    };
  }
  if (state.activity === "starting" || (state.command === "starting" && idle)) {
    return { title: t("v4_action_starting", "Starting"), detail: t("v4_waiting_robot", "Waiting for the robot") };
  }
  const battery = state.batteryPercent === null ? "" : t("v4_battery", "{percent}% battery", { percent: state.batteryPercent });
  const room = currentRoom(state);
  const inRoom = room ? t("v4_cleaning_room", "In {room}", { room }) : "";
  if (state.activity === "cleaning") {
    const progress = state.lastRun?.outcome === "running" ? state.lastRun : null;
    const run = state.robotRun;
    const minutes = minutesLeft(state);
    // Keep one scope as the robot crosses rooms. A room estimate can reach
    // 100% long before the run finishes, and is meaningful only in that room.
    const estimate = run?.percent != null && run.percent < 100 && minutes !== null
      ? t("v4_run_time_left", "{percent}% overall · about {minutes} min left", { percent: run.percent, minutes })
      : run?.percent == null && run?.remainingSeconds == null ? roomProgressEstimate() : undefined;
    // A queue is a changing route, not a completion record. Only the run
    // ledger confirms rooms, sometimes in a batch at the end of a mission.
    const rooms = progress?.completedRoomCount && progress.completedRoomCount < progress.roomCount
      ? t("v4_rooms_confirmed", "{completed} of {total} rooms done", { completed: progress.completedRoomCount, total: progress.roomCount }) : "";
    // The title names the place, and stays put while the robot works through its passes there.
    // A room it only crosses is not its queue's current stop, and is not being cleaned.
    const queue = state.resources.queue.value;
    const place = progress?.target?.kind === "area" ? progress.target.name?.trim()
      : (!queue || queue.steps.some((step) => step.position === "current" && step.name === room)) && room;
    const phase = run?.phase && {
      interior: t("v4_phase_interior", "Interior"),
      edges: t("v4_phase_edges", "Edges"),
      toekicks: t("v4_phase_toekicks", "Toekicks"),
    }[run.phase];
    return {
      title: place ? t("v4_cleaning_place", "Cleaning {place}", { place }) : t("v4_cleaning", "Cleaning"),
      estimate,
      detail: held || (mapUnavailable ? t("v4_active_map_unavailable", "Live map unavailable")
        : [rooms, !place && inRoom, phase].filter(Boolean).join(" · ") || battery),
      quiet: !held && !mapUnavailable,
    };
  }
  if (state.activity === "heading_to_sink") return {
    title: t("v4_heading_to_sink", "Heading to the sink"),
    detail: t("v4_heading_to_sink_detail", "Out of water. Cleaning carries on after a refill."),
  };
  if (state.activity === "waiting_for_refill") return {
    title: t("v4_waiting_for_refill", "Waiting for a water refill"),
    detail: t("v4_waiting_for_refill_detail", "Refill the water tank and close the lid to carry on."),
  };
  if (state.activity === "recharging") return { title: t("v4_recharging", "Charging to resume"), detail: battery || t("v4_recharging_detail", "Will resume automatically when ready"), quiet: true };
  if (state.activity === "paused" && !pausedRunEnded(state)) return {
    title: pausedTitle(room),
    detail: held || battery || t("v4_can_resume", "Cleaning can resume"),
  };
  // The robot reports returning on every drive without a clean, wherever it goes.
  if (state.activity === "returning") return {
    title: !state.goingTo ? t("v4_stop_return", "Returning to the dock")
      : state.goingTo === "sink" ? t("v4_heading_to_sink", "Heading to the sink")
      : state.goingTo === "room" ? t("v4_going_to_room", "Going to the room")
      : t("v4_going_to_spot", "Going to the spot"),
    detail: battery, quiet: true,
  };
  if (loadingMap(state)) return { title: t("v4_loading_verified_map", "Loading the current map"), detail: "" };
  if (mapUnavailable) return {
    title: t("v4_map_unavailable", "Map unavailable"),
    detail: t("v4_map_unavailable_status", "Cleaning needs a live map."),
  };
  // A degraded map while idle can persist, so say so and
  // offer the recheck at once rather than a Ready beside "Finding the map".
  if (state.coherence === "degraded") return {
    title: t("v4_map_limited", "Map is read-only"),
    detail: state.rechecking
      ? t("v4_locating_rechecking", "Checking again")
      : t("v4_map_limited_body", "Wait for the robot to confirm the map before cleaning."),
  };
  return {
    title: state.activity === "docked" ? t("v4_docked", "Docked") : inRoom || t("v4_ready", "Ready"),
    // Docked, the robot reports no problem with a full bag or an open lid, so it is named here.
    detail: [alert?.title, battery].filter(Boolean).join(" · "),
    batteryPercent: state.batteryPercent,
    quiet: true,
  };
};

/**
 * Home's one state, checked in the strip's order. It gives Home's one line
 * under the Now bar and decides which cleaning choices show, so nothing is
 * stated twice (MS-HOME-03).
 */
type HomeKind =
  | "ready" | "locating" | "busy" | "paused" | "problem" | "map-unavailable" | "map-limited"
  | "offline" | "reconnecting" | "robot-unavailable" | "read-only" | "setup";

// Home reads the catalog only once it is ready: a read
// in flight or failed keeps the last catalog (loadPlans) but shows as such,
// as the picker's own loading and unavailable lines do.
export const readyPlans = (state: WorkspaceState) => (state.resources.plans.status === "ready" ? state.resources.plans.value : null);

export const homeState = (state: WorkspaceState): HomeKind => {
  const unavailable = connectionProblem(state);
  if (unavailable) return unavailable;
  if (state.activity === "problem") return "problem";
  if (isReadOnlyWorkspace(state)) return "read-only";
  if (smartStopEnding(state) || (hasStoppableWork(state) && state.activity !== "paused")
    || stopInFlight(state)) return "busy";
  if (state.activity === "paused") return "paused";
  if (loadingMap(state)) return "locating";
  if (noMapToShow(state)) return "map-unavailable";
  if (state.coherence === "degraded") return "map-limited";
  if (state.coherence === "verifying" || state.coherence === "booting") return "locating";
  return "ready";
};

/**
 * A clean under way that Home shows in place of its ways to start one: the
 * robot's own work or a run, not a start that only waits on its command, nor
 * a pause whose run has already ended.
 */
export const showsLiveClean = (state: WorkspaceState): boolean => {
  const kind = homeState(state);
  return (kind === "busy" || kind === "paused") && !pausedRunEnded(state)
    // A trip home once the clean has ended is not a clean.
    && (state.activity !== "returning" || state.lastRun?.outcome === "running")
    // Nor is a photo trip, even one before a clean.
    && state.goingTo !== "photo"
    && hasKnownWork({ ...state, command: "idle" });
};

// Nothing but the command itself shows while it is on its way.
export const motionOnly = (state: WorkspaceState): boolean =>
  state.activity === "starting" || state.command === "starting" || state.command === "settling";

const heldLine = (state: WorkspaceState, t: (key: string, fallback: string) => string): string => {
  if (heldAtRest(state)) return t("v4_check_matic", "Waiting for the robot to answer.");
  const held = heldReasonKey(state) ?? lastCleanCheck(state);
  return held ? t(held.reasonKey, held.reason)
    : canEditCoordinates(state) ? t("v4_reason_robot_operation_waiting", "Waiting for the robot to finish what it's doing.")
      : t("v4_reason_clean_rooms_verification", "Waiting for the map to be ready.");
};

// Home's line under the Now bar, which names the state: why cleaning waits,
// or what to do about it. What the robot is doing, Smart Stop included, is
// the Now bar's. While a clean is under way, Home's live block
// (live-clean.ts) says why its shortcuts wait; otherwise a held Clean bar
// needs this line.
const homeLine = (kind: HomeKind, state: WorkspaceState, t: (key: string, fallback: string) => string): string => {
  switch (kind) {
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
      : t("v4_map_recovery_automatic", "The live map will return automatically.");
    default: return ""; // The status bar already explains these states.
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
  return kind === "setup" || kind === "robot-unavailable";
};

/** Whether the selected robot's confirmed queue names a custom area. */
export const queueHasAreas = (state: WorkspaceState): boolean => {
  const queue = state.resources.queue.value;
  return queue?.entryId === state.selection.entryId
    && (queue.areas.length > 0 || queue.steps.some((step) => step.kind === "area"));
};
