import type { GalleryRoute } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";

// Only unsent stops and their saved-route identity transfer across a view change; private questions, consent
// and in-flight commands belong solely to the mounted editor.
export interface CheckDraft { readonly key: string; readonly revision: string; readonly stops: Stop[]; readonly editing: GalleryRoute | null }
export const drafts = new WeakMap<object, CheckDraft>();
export const offlineDraftOwners = new WeakSet<object>();

export function setDraftConnection(owner: object, online: boolean): void {
  drafts.delete(owner);
  if (online) offlineDraftOwners.delete(owner);
  else offlineDraftOwners.add(owner);
}

/** The saved route a draft was changing, unless someone removed or changed it meanwhile. */
export const draftRoute = ({ editing }: CheckDraft, routes: readonly GalleryRoute[]): GalleryRoute | null => editing
  ? routes.find((route) => JSON.stringify(route) === JSON.stringify(editing)) ?? null : null;
