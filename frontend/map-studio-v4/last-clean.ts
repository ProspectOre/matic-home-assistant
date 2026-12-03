import type { RunRecord } from "./run-history-data";
import type { DateFormat } from "./contracts";
import { formatRelativeDate } from "./localize";
import type { Translate } from "./plan-copy";

export const repeatableRun = (runs: readonly RunRecord[]): RunRecord | null =>
  runs.find((run) => !!run.endedAt && !!run.thumbnail) ?? null;

export const lastFinishedRun = (runs: readonly RunRecord[]): RunRecord | null =>
  runs.find((run) => !!run.endedAt) ?? null;

export const roomsSummary = (run: RunRecord, t: Translate): string => {
  const items = [...run.rooms, ...run.areas].map(({ name }) => name);
  if (items.length > 1) return t("v4_repeat_rooms_more", "{name} + {count}", { name: items[0]!, count: items.length - 1 });
  if (items.length === 1) return items[0]!;
  return run.planName ?? t("v4_run_clean", "Clean");
};

export const smartStopTargetName = (target: NonNullable<RunRecord["smartStopTarget"]>, t: Translate): string =>
  target.name || (target.kind === "room"
    ? t("v4_smart_stop_room", "the room")
    : t("v4_smart_stop_custom_area", "the custom area"));

export const runOutcomeLabel = (run: RunRecord, t: Translate, targetDisplay?: string): string => {
  if (run.ending === "smart_stop" && run.smartStopTarget) {
    return t("v4_run_smart_stop_target", "Smart Stop finished {target}, then docked.", {
      target: targetDisplay ?? smartStopTargetName(run.smartStopTarget, t),
    });
  }
  if (run.ending === "unknown") return run.outcome === "not_finished"
    ? t("v4_run_not_finished", "Didn't finish; the reason wasn't reported")
    : t("v4_run_unknown", "Result not reported");
  const copy: Record<string, [string, string]> = {
    running: ["v4_run_running", "In progress"],
    finished: ["v4_run_finished", "Finished"],
    stopped: ["v4_run_stopped", "Stopped before it finished"],
    smart_stop: ["v4_run_smart_stop", "Smart Stop finished the room, then docked."],
    replaced: ["v4_run_replaced", "Another clean took over"],
    low_battery: ["v4_run_low_battery", "Stopped because the battery was low"],
    robot_problem: ["v4_run_robot_problem", "The robot reported a problem"],
    taken_over: ["v4_run_taken_over", "The robot started a different task"],
    connection_lost: ["v4_run_connection_lost", "Home Assistant lost contact with the robot"],
    home_assistant: ["v4_run_home_assistant", "Home Assistant restarted during the clean"],
    interrupted: ["v4_run_interrupted", "Interrupted before it finished"],
  };
  const label = copy[run.ending];
  if (label) return t(...label);
  return run.outcome === "not_finished"
    ? t("v4_run_not_finished", "Didn't finish; the reason wasn't reported")
    : t("v4_run_unknown", "Result not reported");
};

export const lastCleanLine = (run: RunRecord, t: Translate, dates?: DateFormat): string => {
  const total = run.rooms.length + run.areas.length;
  const completed = [...run.rooms, ...run.areas].filter(({ result }) => result === "completed").length;
  let progress = "";
  if (total) {
    if (!run.areas.length) progress = total === 1
      ? t("v4_run_single_room_progress", "{completed} of 1 room", { completed })
      : t("v4_run_room_progress", "{completed} of {total} rooms", { completed, total });
    else if (!run.rooms.length) progress = total === 1
      ? t("v4_run_single_area_progress", "{completed} of 1 custom area", { completed })
      : t("v4_run_area_progress", "{completed} of {total} custom areas", { completed, total });
    else progress = t("v4_run_mixed_progress", "{completed} of {total} rooms and custom areas", { completed, total });
  }
  const ending = runOutcomeLabel(run, t);
  const when = run.endedAt ? formatRelativeDate(run.endedAt, dates) : "";
  return [progress, ending, when].filter(Boolean).join(" · ");
};
