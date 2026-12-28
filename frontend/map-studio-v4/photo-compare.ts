import type { GalleryPhoto, PhotoGallery } from "./photo-gallery-data";

/** Two poses this close, in metres, are the same spot. */
const SAME_SPOT = 0.5;
/** Two headings this close, in radians (30°), look the same way. */
const SAME_VIEW = Math.PI / 6;

const sameHeading = (a: number | null, b: number | null): boolean =>
  a === null || b === null || Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) <= SAME_VIEW;

/** Whether two photos are of one stop of one saved route, facing the same way in a look-around. A route can visit one room twice, so the name alone is not enough. */
const sameStop = ({ check: a, pose: p }: GalleryPhoto, { check: b, pose: q }: GalleryPhoto): boolean =>
  !!a?.routeId && a.routeId === b?.routeId && a.index === b.index && a.stop === b.stop && a.turn === b.turn
  // A look-around changed from two photos to four turns by less each time.
  && (a.turn === 0 || p?.missionId !== q?.missionId || sameHeading(p?.heading ?? null, q?.heading ?? null));

/** Whether two photos show the same view: one stop of a route, the same spot and direction on one map, or else the same area. */
export function samePlace(a: GalleryPhoto, b: GalleryPhoto): boolean {
  // One photo of each room, before and after one clean.
  if (a.clean && b.clean && a.clean.runId === b.clean.runId) return a.clean.roomId === b.clean.roomId;
  if (sameStop(a, b)) return true;
  const [p, q] = [a.pose, b.pose];
  if (p && q && p.missionId !== null && q.missionId !== null) {
    if (p.missionId !== q.missionId) return false;
    if (Math.hypot(p.x - q.x, p.y - q.y) > SAME_SPOT) return false;
    return sameHeading(p.heading, q.heading);
  }
  return a.area !== null && a.area === b.area;
}

/** The newest photo taken before `photo` of the same place, from a newest-first timeline. */
export function earlierOfSamePlace(timeline: readonly GalleryPhoto[], photo: GalleryPhoto): GalleryPhoto | null {
  const index = timeline.findIndex((item) => item.id === photo.id);
  return index < 0 ? null : timeline.slice(index + 1).find((item) => Date.parse(item.capturedAt) < Date.parse(photo.capturedAt) && samePlace(item, photo)) ?? null;
}

/** The gallery with one photo's star changed. */
export const withStar = (gallery: PhotoGallery, id: string, starred: boolean): PhotoGallery => ({
  ...gallery,
  albums: gallery.albums.map((album) => album.photos.some((photo) => photo.id === id)
    ? { ...album, photos: album.photos.map((photo) => photo.id === id ? { ...photo, starred } : photo) }
    : album),
});

/** A file name for a downloaded photo: its capture time in UTC, sortable, with no characters a file system refuses. */
export const downloadName = (photo: GalleryPhoto): string =>
  `matic-photo-${new Date(photo.capturedAt).toISOString().slice(0, 19).replaceAll(":", "-")}.webp`;
