import { html, type TemplateResult } from "lit";
import { runOutcomeLabel, runProgress, smartStopTargetName } from "./last-clean";
import { formatDateTime, formatList } from "./localize";
import type { DateFormat } from "./contracts";
import type { Translate } from "./plan-copy";
import type { RunItem, RunItemResult, RunRecord } from "./run-history-data";
import { formatDuration, formatRelativeDate } from "./time-formats";

// What Activity's list and a clean's own page both say about a clean.

const languageOf = (dates: DateFormat | undefined): string => dates?.language || "en";

export const runItems = (run: RunRecord): readonly RunItem[] => [...run.rooms, ...run.areas];

export const runTitle = (run: RunRecord, t: Translate, dates?: DateFormat): string =>
  run.planName || formatList(languageOf(dates), runItems(run).map(({ name }) => name)) || t("v4_run_clean", "Clean");

/** The rooms of a plan's run, which its title (the plan name) leaves out. */
export const runRooms = (run: RunRecord, t: Translate, dates?: DateFormat): string => {
  if (!run.planName) return "";
  const names = runItems(run).map(({ name }) => name);
  return names.length <= 2 ? formatList(languageOf(dates), names)
    : t("v4_run_rooms_more", "{first}, {second} + {count}", { first: names[0]!, second: names[1]!, count: names.length - 2 });
};

/** Seconds a clean took; null unless both ends are known and in order. */
export const runSeconds = (run: RunRecord): number | null => {
  const seconds = (Date.parse(run.endedAt ?? "") - Date.parse(run.startedAt ?? "")) / 1000;
  return seconds >= 0 ? seconds : null;
};

const withDuration = (when: string, run: RunRecord, dates?: DateFormat): string => {
  const seconds = runSeconds(run);
  return seconds === null ? when : `${when} · ${formatDuration(languageOf(dates), seconds)}`;
};

/** "7:27 AM · 9 min": the list's day headings hold the date. */
export const runTime = (run: RunRecord, t: Translate, dates?: DateFormat): string => run.startedAt
  ? withDuration(formatDateTime(run.startedAt, dates, { timeStyle: "short" }), run, dates)
  : t("v4_run_time_unknown", "Time not reported");

/** "Today · 7:27 AM to 7:36 AM · 9 min", with the end's date when it is another day. */
export const runWhen = (run: RunRecord, t: Translate, dates?: DateFormat): string => {
  if (!run.startedAt) return t("v4_run_time_unknown", "Time not reported");
  const day = (value: string) => formatDateTime(value, dates, { dateStyle: "medium" });
  const relative = formatRelativeDate(run.startedAt, dates, { weekday: "short", month: "short", day: "numeric" });
  const heading = relative.charAt(0).toLocaleUpperCase(languageOf(dates)) + relative.slice(1);
  const start = formatDateTime(run.startedAt, dates, { timeStyle: "short" });
  if (runSeconds(run) === null) return `${heading} · ${start}`;
  const end = formatDateTime(run.endedAt!, dates, day(run.startedAt) === day(run.endedAt!) ? { timeStyle: "short" } : undefined);
  return withDuration(`${heading} · ${start === end ? start : t("v4_run_interval", "{start} to {end}", { start, end })}`, run, dates);
};

const runEnding = (run: RunRecord, t: Translate): string | TemplateResult => {
  if (run.ending === "low_battery") return t("v4_run_battery_short", "Stopped early · Low battery");
  if (run.ending !== "smart_stop" || !run.smartStopTarget) return runOutcomeLabel(run, t);
  const marker = "\uE000";
  const [before, after] = runOutcomeLabel(run, t, marker).split(marker);
  return after === undefined ? before! : html`${before}<bdi>${smartStopTargetName(run.smartStopTarget, t)}</bdi>${after}`;
};

/** How a clean ended and, when it stopped short, how much of it was done. */
export const runOutcome = (run: RunRecord, t: Translate, dates?: DateFormat): string | TemplateResult => {
  const ending = runEnding(run, t);
  if (run.outcome !== "not_finished") return ending;
  const items = runItems(run);
  const left = items.filter(({ result }) => result !== "completed");
  const progress = left.length && left.length < Math.min(items.length, 3) && !left.some(({ result }) => result === "unknown")
    ? t("v4_run_left", "{rooms} not finished", { rooms: formatList(languageOf(dates), left.map(({ name }) => name)) })
    : runProgress(run, t);
  return progress ? html`${ending} · ${progress}` : ending;
};

/** What to do about a clean that stopped short, when something helps. */
export const runNextStep = (run: RunRecord, t: Translate): string | null => {
  if (run.ending === "low_battery" || run.ending === "smart_stop") return null;
  if (run.smartStopTarget && ["connection_lost", "home_assistant", "unknown"].includes(run.ending)) {
    return t("v4_run_check_dock", "Check whether the robot docked before starting another clean.");
  }
  if (run.ending === "robot_problem") return t("v4_run_next_problem", "Check the robot, then clean the rest.");
  return run.source === "home_assistant" && run.outcome === "not_finished" && runItems(run).some(({ result }) => result !== "completed")
    ? t("v4_run_next_unfinished", "Rooms and areas that didn't finish weren't marked as cleaned.")
    : null;
};

const ITEM_RESULTS: Record<RunItemResult, [string, string]> = {
  completed: ["v4_run_item_completed", "Done"],
  partial: ["v4_run_item_partial", "Partly done"],
  stopped: ["v4_run_item_stopped", "Stopped"],
  interrupted: ["v4_run_item_interrupted", "Interrupted"],
  problem: ["v4_run_item_problem", "Problem"],
  unconfirmed: ["v4_run_item_unconfirmed", "Not confirmed"],
  skipped: ["v4_run_item_skipped", "Skipped"],
  unreachable: ["v4_run_item_unreachable", "Couldn't reach"],
  running: ["v4_run_item_running", "In progress"],
  not_started: ["v4_run_item_not_started", "Not started"],
  unknown: ["v4_run_item_unknown", "Not reported"],
};

export const runItemResult = (result: RunItemResult, t: Translate): string => t(...ITEM_RESULTS[result]);
