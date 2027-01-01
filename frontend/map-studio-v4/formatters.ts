/**
 * Rows on a long plan or timeline repeat the same handful of formats.
 * Retain only the formatters, never a name, timestamp or formatted value.
 * Options here are plain records of primitive Intl options.
 */
function reuse<Options, Format>(
  create: (language: string | undefined, options: Options) => Format,
  usesLocalZone?: (options: Options) => boolean,
) {
  const named = new Map<string, Format>();
  const local = new Map<string, Format>();
  return (language: string | undefined, options: Options): Format => {
    // A phone can change its default language or time zone while the panel
    // stays open. Only share implicit defaults during the current render.
    const cache = !language || usesLocalZone?.(options) ? local : named;
    const key = JSON.stringify([language, options]);
    const existing = cache.get(key);
    if (existing) return existing;
    const format = create(language, options);
    if (cache === local && !cache.size) queueMicrotask(() => local.clear());
    if (cache.size === 16) cache.delete(cache.keys().next().value!);
    cache.set(key, format);
    return format;
  };
}

export const dateFormatter = reuse(
  (language, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(language, options),
  options => !options.timeZone,
);
export const numberFormatter = reuse(
  (language, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(language, options),
);
export const listFormatter = reuse(
  (language, _options: void) => new Intl.ListFormat(language, { style: "long", type: "conjunction" }),
);
export const relativeFormatter = reuse(
  (language, _options: void) => new Intl.RelativeTimeFormat(language, { numeric: "auto" }),
);
