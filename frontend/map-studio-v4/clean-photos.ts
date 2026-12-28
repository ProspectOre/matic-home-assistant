import type { CleanPhoto, GalleryPhoto, PhotoGallery } from "./photo-gallery-data";
import type { Translate } from "./plan-copy";

/** One room's photos around a clean. Either can be missing: not taken, or deleted since. */
export interface RoomPair {
  readonly roomId: string;
  readonly name: string | null;
  readonly before: GalleryPhoto | null;
  readonly after: GalleryPhoto | null;
}

export const momentName = (t: Translate, moment: CleanPhoto["moment"]): string =>
  moment === "before" ? t("v4_photo_before", "Before") : t("v4_photo_after", "After");

/** What a photo trip made for a clean is called. */
export const cleanTripTitle = (t: Translate, moment: CleanPhoto["moment"]): string =>
  moment === "before" ? t("v4_photos_before_clean", "Before a clean") : t("v4_photos_after_clean", "After a clean");

/** A clean's rooms with their photos from before and after it, in the order they were first photographed. */
export function cleanPairs(runId: string, gallery: PhotoGallery | null): readonly RoomPair[] {
  const pairs = new Map<string, RoomPair>();
  const photos = (gallery?.albums ?? []).flatMap((album) => album.photos)
    .filter((photo) => photo.clean?.runId === runId)
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  for (const photo of photos) {
    const { roomId, moment } = photo.clean!;
    const pair = pairs.get(roomId) ?? { roomId, name: null, before: null, after: null };
    pairs.set(roomId, { ...pair, name: pair.name ?? photo.area ?? photo.check?.stop ?? null, [moment]: photo });
  }
  return [...pairs.values()];
}
