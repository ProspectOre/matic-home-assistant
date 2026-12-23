import type { ReactiveControllerHost } from "lit";
import type { PhotoGallery } from "./photo-gallery-data";

const PHOTO_DELETED = "matic-photo-deleted";

const deleted = new Set<string>();

/** Photos deleted since the page loaded: a photo check still reports the ones it took. */
export const deletedPhotos: ReadonlySet<string> = deleted;

/** Tells every open view that a photo is gone; the view that asked may be closed by now. */
export const announceDeletedPhoto = (id: string): void => {
  deleted.add(id);
  window.dispatchEvent(new CustomEvent(PHOTO_DELETED, { detail: id }));
};

/** Calls `deleted` with the ID of each photo deleted while `host` is on the page. */
export const onPhotoDeleted = (host: ReactiveControllerHost, deleted: (id: string) => void): void => {
  const listener = (event: Event) => deleted((event as CustomEvent<string>).detail);
  host.addController({
    hostConnected: () => window.addEventListener(PHOTO_DELETED, listener),
    hostDisconnected: () => window.removeEventListener(PHOTO_DELETED, listener),
  });
};

/** The gallery without one photo, and without its album when that was the last one. */
export const withoutPhoto = (gallery: PhotoGallery, id: string): PhotoGallery => ({
  ...gallery,
  albums: gallery.albums.map((album) => album.photos.some((photo) => photo.id === id)
    ? { ...album, photos: album.photos.filter((photo) => photo.id !== id) } : album).filter(({ photos }) => photos.length),
});
