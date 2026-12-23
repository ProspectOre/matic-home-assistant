import type { RunRecord, RunStarter } from "./run-history-data";
import type { DateFormat, WorkspaceState } from "./contracts";
import { formatRelativeDate } from "./time-formats";
import type { Translate } from "./plan-copy";

export const roomsSummary = (rooms: readonly string[], t: Translate): string => rooms.length > 1
  ? t("v4_repeat_rooms_more", "{name} + {count}", { name: rooms[0]!, count: rooms.length - 1 })
  : rooms[0] ?? "";

export const smartStopTargetName = (target: NonNullable<RunRecord["smartStopTarget"]>, t: Translate): string =>
  target.name || (target.kind === "room"
    ? t("v4_smart_stop_room", "the room")
    : t("v4_smart_stop_custom_area", "the custom area"));

const STARTED_BY: Record<RunStarter, [string, string]> = {
  app: ["v4_run_started_app", "Started from the Matic app"],
  schedule: ["v4_run_started_schedule", "Started by a schedule set in the Matic app"],
  button: ["v4_run_started_button", "Started with the robot's button"],
  voice: ["v4_run_started_voice", "Started by voice"],
  gesture: ["v4_run_started_gesture", "Started with a gesture"],
  matter: ["v4_run_started_matter", "Started through Matter"],
};

const TAKEN_OVER_BY: Record<RunStarter, [string, string]> = {
  app: ["v4_run_taken_over_app", "A clean started from the Matic app took over"],
  schedule: ["v4_run_taken_over_schedule", "A schedule set in the Matic app took over"],
  button: ["v4_run_taken_over_button", "A clean started with the robot's button took over"],
  voice: ["v4_run_taken_over_voice", "A clean started by voice took over"],
  gesture: ["v4_run_taken_over_gesture", "A clean started with a gesture took over"],
  matter: ["v4_run_taken_over_matter", "A clean started through Matter took over"],
};

/** What started a clean read from the robot's history, as the robot recorded it. */
export const runStarterLabel = (run: RunRecord, t: Translate): string => run.startedBy
  ? t(...STARTED_BY[run.startedBy])
  : t("v4_run_from_robot", "Started from the Matic app or the robot");

export const runOutcomeLabel = (run: RunRecord, t: Translate, targetDisplay?: string): string => {
  if (run.ending === "taken_over" && run.takenOverBy) return t(...TAKEN_OVER_BY[run.takenOverBy]);
  if (run.ending === "smart_stop" && run.smartStopTarget) {
    return t("v4_run_smart_stop_target", "Smart Stop · Finished {target} and docked", {
      target: targetDisplay ?? smartStopTargetName(run.smartStopTarget, t),
    });
  }
  if (run.smartStopTarget && run.ending === "connection_lost") return t("v4_run_stop_lost", "Connection lost during Smart Stop");
  if (run.smartStopTarget && run.ending === "unknown") return t("v4_run_stop_unknown", "Smart Stop result unknown");
  if (run.ending === "unknown") return run.outcome === "not_finished"
    ? t("v4_run_not_finished", "Didn't finish; the reason wasn't reported")
    : t("v4_run_unknown", "Result not reported");
  // Home Assistant records that it was asked to stop, not by whom: a person or an automation.
  if (run.ending === "stopped" && run.source === "home_assistant") return t("v4_run_stopped_ha", "Stopped from Home Assistant");
  const copy: Record<string, [string, string]> = {
    running: ["v4_run_running", "In progress"],
    finished: ["v4_run_finished", "Finished"],
    stopped: ["v4_run_stopped", "Stopped before it finished"],
    smart_stop: ["v4_run_smart_stop", "Smart Stop · Docked"],
    replaced: ["v4_run_replaced", "Another clean took over"],
    low_battery: ["v4_run_low_battery", "Stopped because the battery was low"],
    robot_problem: ["v4_run_robot_problem", "The robot reported a problem"],
    taken_over: ["v4_run_taken_over", "The robot started a different task"],
    connection_lost: ["v4_run_connection_lost", "Home Assistant lost contact with the robot"],
    home_assistant: ["v4_run_home_assistant", "Home Assistant disconnected during the clean"],
    interrupted: ["v4_run_interrupted", "Interrupted before it finished"],
    not_cleaned: ["v4_run_not_cleaned", "The robot couldn't clean there"],
  };
  const label = copy[run.ending];
  if (label) return t(...label);
  return run.outcome === "not_finished"
    ? t("v4_run_not_finished", "Didn't finish; the reason wasn't reported")
    : t("v4_run_unknown", "Result not reported");
};

/** The rooms and areas a clean finished, of those it was given; empty when none were reported. */
export const runProgress = (run: RunRecord, t: Translate): string => {
  const total = run.rooms.length + run.areas.length;
  const completed = [...run.rooms, ...run.areas].filter(({ result }) => result === "completed").length;
  if (!total) return "";
  if (!run.areas.length) return total === 1
    ? t("v4_run_single_room_progress", "{completed} of 1 room", { completed })
    : t("v4_run_room_progress", "{completed} of {total} rooms", { completed, total });
  if (!run.rooms.length) return total === 1
    ? t("v4_run_single_area_progress", "{completed} of 1 custom area", { completed })
    : t("v4_run_area_progress", "{completed} of {total} custom areas", { completed, total });
  return t("v4_run_mixed_progress", "{completed} of {total} rooms and custom areas", { completed, total });
};

/**
 * The robot may have cleaned since, from the Matic app or a schedule. Unless
 * its own history was read, a clean Home Assistant knows is only the last of its own.
 */
export const endedCleanLine = (detail: string, robotHistory: boolean, t: Translate): string =>
  `${robotHistory ? t("v4_last_clean", "Last clean") : t("v4_last_clean_ha", "Last clean from Home Assistant")} · ${detail}`;

/** How Home Assistant's own record says a clean ended, for when the cleaning history doesn't list it. */
export const recordedCleanLine = (run: NonNullable<WorkspaceState["lastRun"]>, t: Translate): string => [
  run.outcome === "unverified" ? t("v4_run_unknown", "Result not reported") : t("v4_last_clean_partial", "Didn't finish"),
  run.roomCount ? t("v4_rooms_confirmed", "{completed} of {total} rooms done", { completed: run.completedRoomCount, total: run.roomCount }) : "",
].filter(Boolean).join(" · ");

/** How a clean ended, what it finished and which day, on one line. */
export const lastCleanLine = (run: RunRecord, t: Translate, dates?: DateFormat): string => {
  const ending = run.ending === "low_battery" ? t("v4_last_clean_low_battery", "Low battery") : runOutcomeLabel(run, t);
  const when = run.endedAt ? formatRelativeDate(run.endedAt, dates, { month: "short", day: "numeric" }).replaceAll(" ", "\u00a0") : "";
  return [ending, runProgress(run, t), when].filter(Boolean).join(" · ");
};
