import type { RunRecord, RunStarter } from "./run-history-data";
import type { Translate } from "./plan-copy";

const STARTED_BY: Record<RunStarter, [string, string]> = {
  home_assistant: ["v4_run_started_ha", "Started from Home Assistant"],
  app: ["v4_run_started_app", "Started from the Matic app"],
  schedule: ["v4_run_started_schedule", "Started by a schedule set in the Matic app"],
  button: ["v4_run_started_button", "Started with the robot's button"],
  voice: ["v4_run_started_voice", "Started by voice"],
  gesture: ["v4_run_started_gesture", "Started with a gesture"],
  matter: ["v4_run_started_matter", "Started through Matter"],
};

/** What started a clean, by the history it is from. */
export const runStarterLabel = (run: RunRecord, t: Translate): string => run.source === "home_assistant"
  ? run.startedBy === "schedule" ? t("v4_run_started_plan_schedule", "Started by its schedule") : ""
  : run.startedBy
  ? t(...STARTED_BY[run.startedBy])
  : t("v4_run_from_robot", "Started from the Matic app or the robot");
