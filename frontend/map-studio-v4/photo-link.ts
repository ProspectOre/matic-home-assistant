import type { WorkspaceIntent } from "./contracts";
import type { WorkspaceStore } from "./state";

/**
 * A link to one photo, /matic-map?entry=<entry id>&photo=<photo id>, such as
 * a photo check's notification opens. It stays in the address until Photos
 * shows the photo, so a link that arrives before the map is in still opens it.
 */
export interface PhotoLink {
  readonly entryId: string;
  readonly photoId: string;
}

export const photoLink = (): PhotoLink | null => {
  const query = new URLSearchParams(location.search);
  const entryId = query.get("entry");
  const photoId = query.get("photo");
  return entryId && photoId ? { entryId, photoId } : null;
};

/** Opens one known gallery item through the same private deep link used by notifications. */
export const setPhotoLink = (entryId: string, photoId: string): void => {
  if (!entryId || !photoId) return;
  const url = new URL(location.href);
  url.searchParams.set("entry", entryId);
  url.searchParams.set("photo", photoId);
  history.replaceState(history.state, "", url);
};

/** Drops the link from the address, so Back or a reload doesn't open the photo again. */
export const forgetPhotoLink = (): void => {
  const url = new URL(location.href);
  url.searchParams.delete("entry");
  url.searchParams.delete("photo");
  history.replaceState(history.state, "", url);
};

/**
 * Opens Photos for the linked robot once its map is in or Matic Map stops
 * waiting for it; Photos then opens the photo, including a link that arrives
 * while it is open. Home Assistant can navigate an open panel to a new link,
 * so `check` runs on each route change too.
 */
export class PhotoLinkOpener {
  readonly #store: WorkspaceStore;
  readonly #route: (intent: WorkspaceIntent) => void;
  readonly #unsubscribe: () => void;

  constructor(store: WorkspaceStore, route: (intent: WorkspaceIntent) => void) {
    this.#store = store;
    this.#route = route;
    this.#unsubscribe = store.subscribe(() => this.check());
  }

  check(): void {
    const link = photoLink();
    const state = this.#store.value;
    if (!link || !state.owner || !state.optionalUiReady) return;
    if (!state.robots.some((robot) => robot.entryId === link.entryId)) {
      // A removed robot's photos are gone with it.
      if (state.robots.length) {
        forgetPhotoLink();
        if (!state.notice || state.notice.tone === "success") {
          this.#route({ type: "set-notice", notice: {
            tone: "info", key: "v4_photo_robot_missing", fallback: "Can’t open this photo. Its robot is no longer connected to Home Assistant.",
          } });
        }
      }
      return;
    }
    if (state.selection.entryId !== link.entryId) return this.#route({ type: "select-entry", entryId: link.entryId });
    // Open Photos reads the link itself.
    if (state.resources.entry?.entryId !== link.entryId || state.workflow === "photos") return;
    this.#route({ type: "open-workflow", workflow: "photos" });
  }

  dispose(): void {
    this.#unsubscribe();
  }
}
