import { GALLERY_TAG } from "./map_studio_v4_gallery.mjs";

// Merges `patch` (a function source over the snapshot) into the gallery's state.
export const patchState = (page, source) => page.evaluate(({ tag, source }) => {
  const element = document.querySelector(tag);
  element.replaceWorkspaceState(new Function("s", `return (${source})`)(element.getWorkspaceSnapshot()));
}, { tag: GALLERY_TAG, source });
