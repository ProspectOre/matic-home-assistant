import { mdiBroom, mdiFaucet } from "@mdi/js";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import type { DateFormat } from "./contracts";
import { iconPlan } from "./icons";
import { formatDateTime } from "./localize";
import type { Translate } from "./plan-copy";
import type { WeeklyRun } from "./schedule-times";

/** A saved plan Home Assistant starts, or rooms or a refill the robot starts by itself. */
export type ScheduleKind = "plan" | "cleaning" | "refill";

interface Common extends WeeklyRun {
  readonly id: string;
  readonly revision: string;
  readonly enabled: boolean | null;
  readonly name?: string | null;
}

/** One of the robot's schedules, as schedule_edit_view.py lists it. */
export interface RobotSchedule extends Common {
  readonly kind: "cleaning" | "refill";
  readonly editable: boolean;
  /** Only proposed: it is off, and using it makes it a schedule like the others. */
  readonly suggested?: boolean;
  // Only a cleaning schedule has these.
  readonly cleaning_mode?: CleaningMode | null;
  readonly rooms?: readonly string[];
  readonly room_count?: number;
  // Only one whose rooms and settings are all known here.
  readonly room_ids?: readonly string[];
  readonly coverage_setting?: CoverageSetting;
}

/** A scheduled plan, as plan_schedule_view.py lists it. */
export interface PlanSchedule extends Common {
  readonly kind: "plan";
  readonly name: string;
  readonly plan_id: string;
  readonly plan_enabled: boolean;
  /** Why a start that is due hasn't been made yet. */
  readonly waiting: string | null;
  readonly last: { readonly at: string; readonly result: "starting" | "started" | "skipped"; readonly reason: string | null } | null;
}

export type Schedule = RobotSchedule | PlanSchedule;

/** A room or a plan a new schedule can have. */
export interface Choice {
  readonly id: string;
  readonly name: string;
}

export interface RobotList {
  readonly schedules: readonly RobotSchedule[];
  /** Those of the floor the robot is on. */
  readonly rooms: readonly Choice[];
  readonly can_add_refill: boolean;
}

export interface PlanList {
  readonly schedules: readonly PlanSchedule[];
  readonly plans: readonly Choice[];
}

export const robotList = (reply: unknown): RobotList => {
  const list = reply as RobotList | null;
  if (!Array.isArray(list?.schedules) || !Array.isArray(list.rooms)) throw new Error("invalid-schedules");
  return list;
};

export const planList = (reply: unknown): PlanList => {
  const list = reply as PlanList | null;
  if (!Array.isArray(list?.schedules) || !Array.isArray(list.plans)) throw new Error("invalid-schedules");
  return { plans: list.plans, schedules: list.schedules.map((schedule) => ({ ...schedule, kind: "plan" })) };
};

export const scheduleIcon = (kind: ScheduleKind): string =>
  kind === "plan" ? iconPlan : kind === "refill" ? mdiFaucet : mdiBroom;

export const isSuggested = (schedule: Schedule): boolean => schedule.kind !== "plan" && schedule.suggested === true;

/** Whether it starts anything. One whose state is unknown counts, as in the calendar. */
export const runs = (schedule: Schedule): boolean =>
  schedule.enabled !== false && (schedule.kind !== "plan" || schedule.plan_enabled);

const WAITING: Readonly<Record<string, readonly [string, string]>> = {
  robot_unavailable: ["v4_schedule_waits_offline", "Waiting: the robot is offline or its schedules can't be read."],
  robot_busy: ["v4_schedule_waits_busy", "Waiting: the robot is busy."],
  robot_problem: ["v4_schedule_waits_problem", "Waiting: the robot needs attention."],
  map_unavailable: ["v4_schedule_waits_map", "Waiting: the robot's map isn't ready."],
  rooms_occupied: ["v4_schedule_waits_occupied", "Waiting: its rooms are occupied."],
};

const SKIPPED: Readonly<Record<string, readonly [string, string]>> = {
  missed: ["v4_schedule_skipped_missed", "Home Assistant wasn't running."],
  robot_unavailable: ["v4_schedule_skipped_offline", "The robot was offline or its schedules couldn't be read."],
  robot_busy: ["v4_schedule_skipped_busy", "The robot was busy."],
  robot_problem: ["v4_schedule_skipped_problem", "The robot needed attention."],
  map_unavailable: ["v4_schedule_skipped_map", "The robot's map wasn't ready."],
  rooms_occupied: ["v4_schedule_skipped_occupied", "Its rooms were occupied."],
  plan_off: ["v4_schedule_skipped_off", "The plan was paused."],
  plan_blocked: ["v4_schedule_skipped_blocked", "The plan needs attention."],
  daily_limit: ["v4_schedule_skipped_limit", "Its rooms had reached their daily limit."],
  not_started: ["v4_schedule_skipped_other", "The plan couldn't start."],
};

/** What keeps a scheduled plan from starting, or why its last start was skipped. */
export const trouble = (t: Translate, schedule: Schedule, dates?: DateFormat): string => {
  if (schedule.kind !== "plan") return "";
  if (schedule.last?.reason === "plan_replaced") return t("v4_schedule_plan_replaced", "Turned off: an older version saved this plan again. Check the plan, then turn this on.");
  if (!schedule.enabled) return "";
  if (!schedule.plan_enabled) return t("v4_schedule_plan_off", "This plan is paused, so it won't start.");
  const waiting = schedule.waiting && WAITING[schedule.waiting];
  if (waiting) return t(...waiting);
  if (schedule.last?.result !== "skipped") return "";
  const { at, reason } = schedule.last;
  const when = formatDateTime(at, dates, { weekday: "short", hour: "numeric", minute: "2-digit" });
  if (reason === "unconfirmed") return t("v4_schedule_start_unconfirmed", "Home Assistant couldn't confirm the start at {when}. Activity shows if it ran.", { when });
  if (reason === "interrupted") return t("v4_schedule_skipped_restart", "Home Assistant restarted while starting this {when}. Activity shows if it ran.", { when });
  return `${t("v4_schedule_skipped", "Skipped {when}.", { when })} ${t(...(SKIPPED[reason ?? ""] ?? SKIPPED.not_started!))}`;
};
