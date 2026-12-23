import { html, nothing } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { GalleryPhoto, PhotoGallery } from "./photo-gallery-data";

type Text = (key: string, fallback: string) => string;

/** Deletes a photo from the robot and Home Assistant; one that is already gone counts as deleted. */
export const deletePhoto = async (backend: MaticBackend, entryId: string, photoId: string, signal: AbortSignal): Promise<void> => {
  try {
    await backend.photoChange(
      `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/photos/${encodeURIComponent(photoId)}`, { method: "DELETE" }, signal);
  } catch (error) {
    if (!(error instanceof BackendError) || error.status !== 404) throw error;
  }
};

/** The gallery without one photo, and without its album when that was the last one. */
export const withoutPhoto = (gallery: PhotoGallery, id: string): PhotoGallery => ({
  ...gallery,
  albums: gallery.albums.map((album) => album.photos.some((photo) => photo.id === id)
    ? { ...album, photos: album.photos.filter((photo) => photo.id !== id) } : album).filter(({ photos }) => photos.length),
});

/** The photo to show after `photo` is deleted: the next older one, else the next newer one. */
export const neighbor = (photos: readonly GalleryPhoto[], photo: GalleryPhoto): GalleryPhoto | null => {
  const index = photos.findIndex(({ id }) => id === photo.id);
  return photos[index + 1] ?? photos[index - 1] ?? null;
};

/** The question in place of the viewer's tools: deleting can't be undone. */
export const deleteQuestion = (t: Text, busy: boolean, failed: boolean, keep: () => void, remove: () => void) => html`
  <section class="ask" role="group" aria-labelledby="delete-title" aria-describedby="delete-detail">
    <h3 id="delete-title">${t("v4_photo_delete_title", "Delete photo?")}</h3>
    <p id="delete-detail">${t("v4_photo_delete_detail", "This deletes the photo from the robot, so the Matic app loses it too, and from Home Assistant. It can't be undone.")}</p>
    ${failed ? html`<p role="alert">${t("v4_photo_delete_failed", "Home Assistant can't confirm the photo was deleted, so it stays here. Check that the robot is online, then try again.")}</p>` : nothing}
    <div class="tools">
      <button class="ms-btn keep" type="button" aria-disabled=${String(busy)} @click=${() => { if (!busy) keep(); }}>${t("v4_photo_keep", "Keep photo")}</button>
      <button class="ms-btn delete" type="button" aria-disabled=${String(busy)} @click=${() => { if (!busy) remove(); }}>
        ${busy ? t("v4_photo_deleting", "Deleting…") : t("v4_delete", "Delete")}</button>
    </div>
  </section>`;
