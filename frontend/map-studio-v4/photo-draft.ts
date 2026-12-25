import type { GalleryRoute, GalleryViewpoint } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";

// Only unsent spots and the saved trip or spot they change transfer across a view change; private questions, consent
// and in-flight commands belong solely to the mounted editor.
export interface CheckDraft { readonly key: string; readonly revision: string; readonly stops: Stop[]; readonly editing: GalleryRoute | GalleryViewpoint | null }
export const drafts = new WeakMap<object, CheckDraft>();
export const offlineDraftOwners = new WeakSet<object>();

export function setDraftConnection(owner: object, online: boolean): void {
  drafts.delete(owner);
  if (online) offlineDraftOwners.delete(owner);
  else offlineDraftOwners.add(owner);
}

/** The saved trip or spot a draft was changing, unless someone removed or changed it meanwhile. */
export const draftRoute = ({ editing }: CheckDraft, saved: readonly (GalleryRoute | GalleryViewpoint)[]): GalleryRoute | GalleryViewpoint | null => editing
  ? saved.find((item) => JSON.stringify(item) === JSON.stringify(editing)) ?? null : null;
