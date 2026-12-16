/** How long ago an epoch-seconds time was, in the user's language ("2 minutes ago"). */
export const formatAge = (seconds: number, locale: string): string => {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds);
  const [value, unit] = elapsed < 3600 ? [elapsed / 60, "minute"] as const
    : elapsed < 86_400 ? [elapsed / 3600, "hour"] as const : [elapsed / 86_400, "day"] as const;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-Math.round(value), unit);
};
