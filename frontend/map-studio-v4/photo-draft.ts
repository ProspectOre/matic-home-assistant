import type { GalleryRoute } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";

// Only unsent stops and their saved-route identity transfer across a view change; private questions, consent
// and in-flight commands belong solely to the mounted editor.
export const drafts = new WeakMap<object, { key: string; revision: string; stops: Stop[]; editing: GalleryRoute | null }>();
export const offlineDraftOwners = new WeakSet<object>();

export function setDraftConnection(owner: object, online: boolean): void {
  drafts.delete(owner);
  if (online) offlineDraftOwners.delete(owner);
  else offlineDraftOwners.add(owner);
}
