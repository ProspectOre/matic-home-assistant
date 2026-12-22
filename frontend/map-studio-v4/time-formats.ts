import type { DateFormat } from "./contracts";
import { DATE_TIME, formatDateTime } from "./localize";

// Only views that load after the panel use these, so they stay out of
// localize.ts, which ships in the startup bundle.

/** Format a duration as localized day, hour, and minute parts. */
export const formatDuration = (language: string, seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const minutes = seconds === 0 ? 0 : Math.max(1, Math.round(seconds / 60));
  const units: [number, "day" | "hour" | "minute"][] = [
    [Math.floor(minutes / 1_440), "day"],
    [Math.floor((minutes % 1_440) / 60), "hour"],
    [minutes % 60, "minute"],
  ];
  const parts = units.filter(([count]) => count > 0).map(([count, unit]) =>
    new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 0 }).format(count));
  if (parts.length === 0) {
    return new Intl.NumberFormat(language, { style: "unit", unit: "minute", unitDisplay: "short", maximumFractionDigits: 0 }).format(0);
  }
  return parts.length === 1
    ? parts[0]!
    : new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(parts);
};

/** Compare calendar days in Home Assistant's display time zone, including DST changes. */
export const formatRelativeDate = (value: string, dates?: DateFormat, options = DATE_TIME): string => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    const dayFormat = new Intl.DateTimeFormat("en", {
      timeZone: dates?.timeZone, year: "numeric", month: "numeric", day: "numeric",
    });
    const dayNumber = (instant: Date) => {
      const parts = Object.fromEntries(dayFormat.formatToParts(instant).map((part) => [part.type, part.value]));
      return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86_400_000;
    };
    const days = dayNumber(date) - dayNumber(new Date());
    if (days === -1 || days === 0) {
      return new Intl.RelativeTimeFormat(dates?.language, { numeric: "auto" }).format(days, "day");
    }
  } catch {
    // Home Assistant may supply a locale or time zone this browser cannot format.
  }
  return formatDateTime(value, dates, options);
};
