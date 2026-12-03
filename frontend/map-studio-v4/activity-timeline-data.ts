import type { HistoryCatalog, HistoryFloor, HistorySnapshot } from "./backend-contracts";
import type { DateFormat } from "./contracts";
import type { GalleryPhoto, PhotoAlbum, PhotoGallery } from "./photo-gallery-data";
import type { RunRecord } from "./run-history-data";

export type ActivityKindFilter = "all" | "cleans" | "photos" | "maps";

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

const dayParts = (value: Date, format: DateFormat): Record<string, string> =>
  Object.fromEntries(new Intl.DateTimeFormat(format.language, {
    calendar: "gregory",
    numberingSystem: "latn",
    timeZone: format.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value).map(({ type, value: part }) => [type, part]));

const dayKey = (epoch: number, format: DateFormat): string => {
  const parts = dayParts(new Date(epoch), format);
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const dayHeading = (key: string | null, format: DateFormat, now: Date): string => {
  if (!key) return "Date not reported";
  const today = dayKey(now.getTime(), format);
  if (key === today) return "Today";
  const [year = 0, month = 1, day = 1] = today.split("-").map(Number);
  const yesterday = Date.UTC(year, month - 1, day - 1, 12);
  if (key === dayKey(yesterday, { ...format, timeZone: "UTC" })) return "Yesterday";
  const [keyYear = 0, keyMonth = 1, keyDay = 1] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(format.language, {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(keyYear, keyMonth - 1, keyDay, 12)));
};

const item = (
  id: string,
  kind: ActivityBase["kind"],
  occurredAt: string | null,
  roomNames: readonly string[],
  format: DateFormat,
  now: Date,
): ActivityBase => {
  const epoch = validTime(occurredAt);
  const key = epoch === null ? null : dayKey(epoch, format);
  return {
    id,
    kind,
    occurredAt,
    epoch,
    dayKey: key,
    dayHeading: dayHeading(key, format, now),
    roomNames: [...new Set(roomNames.filter(Boolean))],
  };
};

const lastPhoto = (album: PhotoAlbum): GalleryPhoto | undefined => album.photos[0];

/** Merge the real run, camera-photo and saved-map records into a stable timeline. */
export const activityTimeline = (
  runs: readonly RunRecord[],
  photos: PhotoGallery | null,
  history: HistoryCatalog | null,
  format: DateFormat,
  now = new Date(),
): readonly ActivityItem[] => {
  const items: ActivityItem[] = [
    ...runs.map((run): CleanActivity => ({
      ...item(`run:${run.id}`, "cleans", run.startedAt ?? run.endedAt,
        [...run.rooms, ...run.areas].map(({ name }) => name), format, now),
      kind: "cleans",
      run,
    })),
    ...(photos?.albums ?? []).map((album): PhotoActivity => {
      const newest = lastPhoto(album);
      return {
        ...item(`album:${album.id}`, "photos", newest?.capturedAt ?? null,
          album.photos.map((photo) => photo.area ?? ""), format, now),
        kind: "photos",
        album,
      };
    }),
    ...(history?.floors ?? []).flatMap((floor) => floor.snapshots.map((snapshot): MapActivity => ({
      ...item(`map:${floor.id}:${snapshot.id}`, "maps", snapshot.createdAt, [], format, now),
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

export const activityRooms = (items: readonly ActivityItem[], language: string): readonly string[] => {
  const names = new Map<string, string>();
  for (const entry of items) {
    for (const name of entry.roomNames) {
      const key = name.toLocaleLowerCase();
      if (!names.has(key)) names.set(key, name);
    }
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
