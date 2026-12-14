import type { HistoryCatalog, HistoryFloor, HistorySnapshot } from "./backend-contracts";
import type { DateFormat } from "./contracts";
import type { GalleryPhoto, PhotoAlbum, PhotoGallery } from "./photo-gallery-data";
import type { RunRecord } from "./run-history-data";

export type ActivityKindFilter = "all" | "cleans" | "photos" | "maps";

// Only compare absolute capture times. A shared time window does not establish
// that cleaning triggered the camera.
const instant = (value: string | null) =>
  value && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;

export function photosInRunWindow(run: RunRecord, library: PhotoGallery | null): GalleryPhoto[] {
  const start = instant(run.startedAt);
  const end = instant(run.endedAt);
  if (!library || !(start < end)) return [];
  return library.albums.flatMap(album => album.photos).filter(photo => {
    const captured = instant(photo.capturedAt);
    return captured >= start && captured < end;
  }).sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
}

interface ActivityBase {
  readonly id: string;
  readonly kind: Exclude<ActivityKindFilter, "all">;
  readonly occurredAt: string | null;
  readonly epoch: number | null;
  readonly dayKey: string | null;
  readonly dayHeading: string;
  readonly roomNames: readonly string[];
}

export interface CleanActivity extends ActivityBase {
  readonly kind: "cleans";
  readonly run: RunRecord;
}

export interface PhotoActivity extends ActivityBase {
  readonly kind: "photos";
  readonly album: PhotoAlbum;
}

export interface MapActivity extends ActivityBase {
  readonly kind: "maps";
  readonly floor: HistoryFloor;
  readonly snapshot: HistorySnapshot;
}

export type ActivityItem = CleanActivity | PhotoActivity | MapActivity;

export interface ActivityDay {
  readonly id: string;
  readonly heading: string;
  readonly items: readonly ActivityItem[];
}

const validTime = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// One calendar per timeline. A photo preview update can redraw many records
// on the same day, so format each heading only once.
const calendar = (format: DateFormat, now: Date, unknown: string) => {
  const parts = new Intl.DateTimeFormat(format.language, {
    calendar: "gregory", numberingSystem: "latn", timeZone: format.timeZone,
    year: "numeric", month: "2-digit", day: "2-digit",
  });
  const keyFor = (epoch: number) => {
    const { year, month, day } = Object.fromEntries(parts.formatToParts(epoch).map(({ type, value }) => [type, value]));
    return `${year}-${month}-${day}`;
  };
  const absolute = new Intl.DateTimeFormat(format.language, {
    timeZone: format.timeZone, weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
  const relative = new Intl.RelativeTimeFormat(format.language, { numeric: "auto" });
  const label = (offset: number) => {
    const value = relative.format(offset, "day");
    return value.charAt(0).toLocaleUpperCase(format.language) + value.slice(1);
  };
  const today = keyFor(now.getTime());
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const headings = new Map([[today, label(0)], [yesterday, label(-1)]]);
  return (epoch: number | null) => {
    if (epoch === null) return { dayKey: null, dayHeading: unknown };
    const dayKey = keyFor(epoch);
    const dayHeading = headings.get(dayKey) ?? absolute.format(epoch);
    headings.set(dayKey, dayHeading);
    return { dayKey, dayHeading };
  };
};

const item = (
  id: string,
  kind: ActivityBase["kind"],
  occurredAt: string | null,
  roomNames: readonly string[],
  day: ReturnType<typeof calendar>,
): ActivityBase => {
  const epoch = validTime(occurredAt);
  return {
    id,
    kind,
    occurredAt,
    epoch,
    ...day(epoch),
    roomNames: [...new Set(roomNames.filter(Boolean))],
  };
};

// A single album can span many days, including a tour crossing local midnight.
const byDay = (album: PhotoAlbum, day: ReturnType<typeof calendar>): PhotoActivity[] => {
  const groups = new Map<string, GalleryPhoto[]>();
  for (const photo of album.photos) {
    const key = day(validTime(photo.capturedAt)).dayKey ?? "unknown";
    const group = groups.get(key);
    if (group) group.push(photo);
    else groups.set(key, [photo]);
  }
  return [...groups].map(([key, photos]) => ({
    ...item(`album:${album.id}:${key}`, "photos", photos[0]!.capturedAt, photos.map(photo => photo.area ?? ""), day),
    kind:"photos",
    album:{ ...album, photos },
  }));
};

/** Merge the real run, camera-photo and saved-map records into a stable timeline. */
export const activityTimeline = (
  runs: readonly RunRecord[],
  photos: PhotoGallery | null,
  history: HistoryCatalog | null,
  format: DateFormat,
  now = new Date(),
  unknown = "Date not reported",
): readonly ActivityItem[] => {
  const day = calendar(format, now, unknown);
  const items: ActivityItem[] = [
    ...runs.map((run): CleanActivity => ({
      ...item(`run:${run.id}`, "cleans", run.startedAt ?? run.endedAt,
        [...run.rooms, ...run.areas].map(({ name }) => name), day),
      kind: "cleans",
      run,
    })),
    ...(photos?.albums ?? []).flatMap(album => byDay(album, day)),
    ...(history?.floors ?? []).flatMap((floor) => floor.snapshots.map((snapshot): MapActivity => ({
      ...item(`map:${floor.id}:${snapshot.id}`, "maps", snapshot.createdAt, [], day),
      kind: "maps",
      floor,
      snapshot,
    }))),
  ];
  return items.sort((left, right) =>
    (right.epoch ?? Number.NEGATIVE_INFINITY) - (left.epoch ?? Number.NEGATIVE_INFINITY)
      || left.id.localeCompare(right.id));
};

export const filterActivityTimeline = (
  items: readonly ActivityItem[],
  kind: ActivityKindFilter,
  room: string | null,
  day: string | null = null,
): readonly ActivityItem[] => items.filter((entry) =>
  (kind === "all" || entry.kind === kind)
    && (!room || entry.roomNames.some((name) => name.toLocaleLowerCase() === room.toLocaleLowerCase()))
    && (!day || (day === "unknown" ? entry.dayKey === null : entry.dayKey === day)));

export const activityRooms = (
  items: readonly ActivityItem[], language: string, selected: string | null = null,
): readonly string[] => {
  const names = new Map<string, string>();
  for (const entry of items) {
    for (const name of entry.roomNames) {
      const key = name.toLocaleLowerCase();
      if (!names.has(key)) names.set(key, name);
    }
  }
  if (selected) {
    const key = selected.toLocaleLowerCase();
    if (!names.has(key)) names.set(key, selected);
  }
  return [...names.values()].sort((left, right) => left.localeCompare(right, language, { sensitivity: "base" }));
};

export const groupActivityDays = (items: readonly ActivityItem[]): readonly ActivityDay[] => {
  const days = new Map<string, { heading: string; items: ActivityItem[] }>();
  for (const entry of items) {
    const key = entry.dayKey ?? "unknown";
    const day = days.get(key) ?? { heading: entry.dayHeading, items: [] };
    day.items.push(entry);
    days.set(key, day);
  }
  return [...days].map(([id, day]) => ({ id, heading: day.heading, items: day.items }));
};
