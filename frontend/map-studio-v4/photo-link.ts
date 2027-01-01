/**
 * A link to one photo, /matic-map?entry=<entry id>&photo=<photo id>, such as
 * a photo check's notification opens. It stays in the address until Photos
 * takes the request, so a link that arrives before the map is in still opens it.
 */
export interface PhotoLink {
  readonly entryId: string;
  readonly photoId: string;
  /** Restore the notification address if loading its gallery needs a reload. */
  readonly href: string;
}

/** Only the linked gallery can acknowledge a request, including a missing photo. */
export const PHOTO_LINK_HANDLED = "matic-photo-link-handled";

export const photoLink = (): PhotoLink | null => {
  if (!location.search) return null;
  const query = new URLSearchParams(location.search);
  const entryId = query.get("entry");
  const photoId = query.get("photo");
  return entryId && photoId ? { entryId, photoId, href: location.href } : null;
};

/** Drops the link from the address, so Back or a reload doesn't open the photo again. */
export const forgetPhotoLink = (): void => {
  const url = new URL(location.href);
  url.searchParams.delete("entry");
  url.searchParams.delete("photo");
  history.replaceState(history.state, "", url);
};
