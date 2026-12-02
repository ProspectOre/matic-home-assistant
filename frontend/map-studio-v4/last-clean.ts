import type { RunRecord } from "./run-history-data";
import type { DateFormat } from "./contracts";
import { formatRelativeDate, translate } from "./localize";

export const repeatableRun = (runs: readonly RunRecord[]): RunRecord | null =>
  runs.find((run) => !!run.endedAt && !!run.thumbnail) ?? null;

export const lastFinishedRun = (runs: readonly RunRecord[]): RunRecord | null =>
  runs.find((run) => !!run.endedAt) ?? null;

export const roomsSummary = (run: RunRecord, t: (key: string, placeholders?: Record<string, unknown>) => string): string => {
  const items = [...run.rooms, ...run.areas].map(({ name }) => name);
  if (items.length) return items.length > 1 ? `${items[0]} + ${items.length - 1}` : items[0]!;
  return run.planName ?? translate(t, "v4_run_clean", "Clean");
};

export const runOutcomeLabel = (run: RunRecord, t: (key: string, placeholders?: Record<string, unknown>) => string): string => {
  if (run.outcome === "not_finished") return translate(t, "v4_run_not_finished", "Didn't finish; the reason wasn't reported");
  if (run.ending === "unknown") return translate(t, "v4_run_unknown", "Result not reported");
  const copy: Record<string, [string, string]> = {
    running: ["v4_run_running", "In progress"],
    finished: ["v4_run_finished", "Finished"],
    stopped: ["v4_run_stopped", "Stopped before it finished"],
    smart_stop: ["v4_run_smart_stop", "Smart Stop ended it after the current room"],
    replaced: ["v4_run_replaced", "Another clean took over"],
    low_battery: ["v4_run_low_battery", "Stopped because the battery was low"],
    robot_problem: ["v4_run_robot_problem", "The robot reported a problem"],
    taken_over: ["v4_run_taken_over", "The robot started a different task"],
    connection_lost: ["v4_run_connection_lost", "Home Assistant lost contact with the robot"],
    home_assistant: ["v4_run_home_assistant", "Home Assistant restarted during the clean"],
    interrupted: ["v4_run_interrupted", "Interrupted before it finished"],
    unknown: ["v4_run_unknown", "Result not reported"],
  };
  const [key, fallback] = copy[run.ending] ?? copy.unknown!;
  return translate(t, key, fallback);
};

export const lastCleanLine = (run: RunRecord, t: (key: string, placeholders?: Record<string, unknown>) => string, dates?: DateFormat): string => {
  const total = run.rooms.length + run.areas.length;
  const completed = [...run.rooms, ...run.areas].filter(({ result }) => result === "completed").length;
  const progress = total ? `${completed} of ${total} ${translate(t, "v4_run_rooms", "rooms")}` : "";
  const ending = runOutcomeLabel(run, t);
  const when = run.endedAt ? formatRelativeDate(run.endedAt, dates) : "";
  return [progress, ending, when].filter(Boolean).join(" · ");
};
