import { html, nothing } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import { announceDeletedPhoto } from "./photo-deletions";
import type { GalleryPhoto } from "./photo-gallery-data";

type Text = (key: string, fallback: string) => string;

/**
 * Deletes a photo from the robot and Home Assistant, then tells every open
 * view. It takes no abort signal: closing the viewer must not cut off a
 * deletion the robot may already have received.
 */
export const deletePhoto = async (backend: MaticBackend, entryId: string, photoId: string): Promise<void> => {
  await backend.photoChange(
    `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/photos/${encodeURIComponent(photoId)}`, { method: "DELETE" });
  announceDeletedPhoto(photoId);
};

/** Tracks outstanding and confirmed deletions within each account and robot. */
export class PhotoDeletions {
  #states = new WeakMap<MaticBackend, Map<string, { confirmed: boolean; pending: boolean }>>();

  #key(user: string | null, entry: string, photo: string): string {
    return JSON.stringify([user, entry, photo]);
  }

  state(backend: MaticBackend | null, user: string | null, entry: string | null, photo: string) {
    return backend && entry ? this.#states.get(backend)?.get(this.#key(user, entry, photo)) : undefined;
  }

  async delete(backend: MaticBackend, user: string | null, entry: string, photo: string): Promise<void> {
    let states = this.#states.get(backend);
    if (!states) this.#states.set(backend, states = new Map());
    const key = this.#key(user, entry, photo);
    const state = states.get(key) ?? { confirmed: false, pending: false };
    if (state.pending) return;
    states.set(key, state);
    state.pending = true;
    try {
      await deletePhoto(backend, entry, photo);
      state.confirmed = false;
    } catch (error) {
      if (error instanceof BackendError && error.status === 503 && error.code === "local_cleanup_failed") state.confirmed = true;
      throw error;
    } finally {
      state.pending = false;
      if (!state.confirmed) states.delete(key);
    }
  }
}

/** The photo to show after `photo` is deleted: the next older one, else the next newer one. */
export const neighbor = (photos: readonly GalleryPhoto[], photo: GalleryPhoto): GalleryPhoto | null => {
  const index = photos.findIndex(({ id }) => id === photo.id);
  return photos[index + 1] ?? photos[index - 1] ?? null;
};

/** The question in place of the viewer's tools: deleting can't be undone. */
export const deleteQuestion = (t: Text, busy: boolean, failure: "failed" | "local-failed" | null, keep: () => void, remove: () => void) => html`
  <section class="ask" role="group" aria-labelledby="delete-title" aria-describedby="delete-detail">
    <h3 id="delete-title">${failure === "local-failed" ? t("v4_photo_alt", "Photo") : t("v4_photo_delete_title", "Delete photo?")}</h3>
    ${failure === "local-failed" ? html`<p id="delete-detail" role="alert">${t("v4_photo_delete_local_failed", "The robot deleted the photo. Home Assistant will retry local cleanup. Check local storage.")}</p>`
      : html`<p id="delete-detail">${t("v4_photo_delete_detail", "This deletes the photo from the robot, so the Matic app loses it too, and from Home Assistant. It can't be undone.")}</p>
        ${failure ? html`<p role="alert">${t("v4_photo_delete_failed", "Home Assistant can't confirm the photo was deleted, so it stays here. Check that the robot is online, then try again.")}</p>` : nothing}`}
    <div class="tools">
      <button class="ms-btn keep" type="button" aria-disabled=${String(busy)} @click=${() => { if (!busy) keep(); }}>${failure === "local-failed" ? t("v4_close", "Close") : t("v4_photo_keep", "Keep photo")}</button>
      <button class="ms-btn delete" type="button" aria-disabled=${String(busy)} @click=${() => { if (!busy) remove(); }}>
        ${busy ? t("v4_photo_deleting", "Deleting…") : failure === "local-failed" ? t("v4_retry", "Try again") : t("v4_delete", "Delete")}</button>
    </div>
  </section>`;
