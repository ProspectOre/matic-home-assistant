import type { DateFormat } from "./contracts";
import { formatList } from "./localize";
import type { Translate } from "./plan-copy";

// When the robot's own schedules run, in words. A schedule holds weekdays and
// a wall-clock time in its own time zone, so nothing here needs a UTC offset.

export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export const WORKDAYS: readonly string[] = WEEKDAYS.slice(0, 5);
export const WEEKEND: readonly string[] = WEEKDAYS.slice(5);

const DAY = 1_440;

export interface WeeklyRun {
  readonly weekdays: readonly string[];
  readonly minute: number | null;
  readonly timezone: string | null;
}

export const sameDays = (days: readonly string[], others: readonly string[]): boolean =>
  days.length === others.length && others.every((day) => days.includes(day));

/** A weekday's name; January 1, 2024 was a Monday. */
export const weekdayName = (language: string | undefined, day: string, weekday: "short" | "long"): string =>
  new Intl.DateTimeFormat(language, { weekday, timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day as never)));

const clock = (language?: string) => new Intl.DateTimeFormat(language, { timeStyle: "short", timeZone: "UTC" });

/** A wall-clock time; `zone` names the time zone when it isn't the one Home Assistant shows. */
export const timeText = (language: string | undefined, minute: number, zone: string | null = null): string => {
  const time = clock(language).format(minute * 60_000);
  return zone ? `${time} (${zone})` : time;
};

/** The same time in two parts, for a narrow column: "9:00" and "AM". */
export const timeParts = (language: string | undefined, minute: number): readonly [string, string] => {
  const parts = clock(language).formatToParts(minute * 60_000);
  const join = (period: boolean) => parts.filter(({ type }) => (type === "dayPeriod") === period).map(({ value }) => value).join("").trim();
  return [join(false), join(true)];
};

/** "Weekdays at 9:00 AM". */
export const whenText = (t: Translate, { weekdays, minute, timezone }: WeeklyRun, dates?: DateFormat): string => {
  const language = dates?.language;
  if (minute === null || !weekdays.length) return "";
  const time = timeText(language, minute, otherZone(timezone, dates));
  if (weekdays.length === WEEKDAYS.length) return t("v4_schedule_every_day_at", "Every day at {time}", { time });
  if (sameDays(weekdays, WORKDAYS)) return t("v4_schedule_weekdays_at", "Weekdays at {time}", { time });
  if (sameDays(weekdays, WEEKEND)) return t("v4_schedule_weekends_at", "Weekends at {time}", { time });
  const days = weekdays.map((day) => weekdayName(language, day, weekdays.length === 1 ? "long" : "short"));
  return t("v4_schedule_days_at", "{days} at {time}", { days: formatList(language ?? "en", days), time });
};

/** The weekday (0 is Monday) and minute of the day it is now in a time zone. */
const wallClock = (now: Date, timezone: string | null | undefined): { readonly day: number; readonly minute: number; readonly known: boolean; readonly zone: string | undefined } => {
  const read = (timeZone?: string) => new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  let parts: Intl.DateTimeFormatPart[];
  let known = true;
  try {
    parts = read(timezone ?? undefined);
  } catch {
    // A zone this browser doesn't know.
    parts = read();
    known = false;
  }
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(part("weekday").toLowerCase() as never), minute: Number(part("hour")) * 60 + Number(part("minute")), known, zone: known ? timezone ?? undefined : undefined };
};

/**
 * The time zone to name beside a schedule's time: none when its clock is the
 * one Home Assistant shows, also under another name, such as US/Pacific.
 */
export const otherZone = (timezone: string | null, dates?: DateFormat, now = new Date()): string | null => {
  if (!timezone || timezone === dates?.timeZone) return null;
  // Half a year apart, so that a shared winter doesn't hide a different summer.
  const same = [now, new Date(now.getTime() + 182 * DAY * 60_000)].every((date) => {
    const [here, there] = [wallClock(date, dates?.timeZone), wallClock(date, timezone)];
    return there.known && here.day === there.day && here.minute === there.minute;
  });
  return same ? null : timezone;
};

export const todayName = (dates?: DateFormat, now = new Date()): string => WEEKDAYS[wallClock(now, dates?.timeZone).day]!;

/** Convert a local calendar minute to an instant in the schedule's zone.
 * A repeated minute uses its first occurrence. A missing minute moves forward
 * by the clock change, matching the server's weekly recurrence.
 */
const localMinute = (day: number, minute: number, formatter: Intl.DateTimeFormat): number => {
  const target = day + minute * 60_000;
  const wall = (instant: number): number => {
    const parts = formatter.formatToParts(instant);
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    return Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"));
  };
  const offsets = [target - DAY * 60_000, target + DAY * 60_000].map((sample) => wall(sample) - sample);
  const candidates = [...new Set(offsets.map((offset) => target - offset))];
  const exact = candidates.filter((instant) => wall(instant) === target);
  if (exact.length) return Math.min(...exact);
  const later = candidates.filter((instant) => wall(instant) > target);
  return Math.min(...later);
};

/** The next run by actual time, including changes of UTC offset. */
export const nextRun = <Run extends WeeklyRun>(runs: readonly Run[], dates?: DateFormat, now = new Date()): { readonly run: Run; readonly days: number } | null => {
  let first: { run: Run; days: number; instant: number } | null = null;
  for (const run of runs) {
    if (run.minute === null) continue;
    const zone = wallClock(now, run.timezone ?? dates?.timeZone).zone;
    const options: Intl.DateTimeFormatOptions = {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    };
    const formatter = new Intl.DateTimeFormat("en-US", options);
    const parts = formatter.formatToParts(now);
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const today = Date.UTC(value("year"), value("month") - 1, value("day"));
    for (let days = 0; days <= 7; days++) {
      const day = today + days * DAY * 60_000;
      const weekday = WEEKDAYS[(new Date(day).getUTCDay() + 6) % 7]!;
      if (!run.weekdays.includes(weekday)) continue;
      const instant = localMinute(day, run.minute, formatter);
      if (instant <= Math.floor(now.getTime() / 60_000) * 60_000) continue;
      if (!first || instant < first.instant) first = { run, days, instant };
    }
  }
  return first && { run: first.run, days: first.days };
};

/** "Tomorrow at 9:00 AM", for a run `days` from today. */
export const nextText = (t: Translate, run: WeeklyRun, days: number, dates?: DateFormat, now = new Date()): string => {
  const language = dates?.language;
  const time = timeText(language, run.minute!, otherZone(run.timezone, dates));
  if (days === 0) return t("v4_schedule_today_at", "Today at {time}", { time });
  if (days === 1) return t("v4_schedule_tomorrow_at", "Tomorrow at {time}", { time });
  const { day: today, zone } = wallClock(now, run.timezone ?? dates?.timeZone);
  // A week from today has today's weekday, so its date tells them apart.
  const name = days < 7 ? weekdayName(language, WEEKDAYS[(today + days) % 7]!, "long")
    : new Intl.DateTimeFormat(language, { weekday: "long", month: "short", day: "numeric", timeZone: zone }).format(now.getTime() + 7 * DAY * 60_000);
  return t("v4_schedule_days_at", "{days} at {time}", { days: name, time });
};
