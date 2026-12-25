import { mdiCameraOutline, mdiReplay, mdiTrashCanOutline } from "@mdi/js";
import { css, html, nothing } from "lit";
import { icon, iconClose } from "./icons";
import type { GalleryPhoto, PhotoGallery } from "./photo-gallery-data";
import { photoThumb, type PhotoOpener } from "./tour-live";

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** One row: a saved trip or spot, or the last trip run without saving it. */
export interface RouteRow {
  readonly name: string;
  readonly detail: string;
  /** Its newest photo, and when that was taken. */
  readonly last: { readonly photo: string; readonly when: string } | null;
  readonly ready: boolean;
  readonly openable: boolean;
  readonly edit: () => void;
  readonly start: () => void;
  readonly forget: (() => void) | null;
  /** Deletes a trip or spot that can't be opened, in place of Start. */
  readonly remove: (() => void) | null;
}

export const routeListStyles = css`
  .library { display:grid; background:var(--ms-surface-card); border-radius:var(--ms-radius-md); overflow:hidden }
  .library > * + * { border-block-start:1px solid var(--ms-line) }
  .library .saved-route { display:flex; align-items:center; gap:.75rem; padding:.625rem .75rem; min-inline-size:0 }
  .library .no-photo { display:grid; place-items:center; flex:none; inline-size:4rem; aspect-ratio:4/3; border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken); color:var(--ms-text-quiet) }
  .library .no-photo .ms-icon { inline-size:1.25rem }
  .library .review { flex:1; min-inline-size:0; display:grid; gap:.125rem; justify-content:stretch; justify-items:start; text-align:start; padding:.125rem 0; border:0; background:transparent }
  .library .review bdi { font-weight:var(--ms-w-medium); overflow-wrap:anywhere }
  .library .review .ms-meta { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-inline-size:100% }
  .library .review .when { white-space:normal }
  .library .start { flex:none; min-block-size:var(--ms-control); padding-inline:var(--ms-space-4); background:color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local)) }
  .library .tool { flex:none; padding:0; inline-size:var(--ms-control); background:transparent; color:var(--ms-text-quiet) }
  .library .tool .ms-icon { inline-size:1.125rem }
  .library > p { padding:.625rem .75rem }
`;

/** The newest photo of a saved trip: the first spot's, from its latest run. */
export function lastOfRoute({ albums }: PhotoGallery, routeId: string): GalleryPhoto | null {
  for (const { photos } of albums) {
    // An album is newest first, so its last photo is the trip's first.
    const first = photos.filter(({ check }) => check?.routeId === routeId).at(-1);
    if (first) return first;
  }
  return null;
}

/** Saved trips and spots, each with a Start button and its latest photo if known, then the last trip that wasn't saved. */
export function routeList(t: Translate, rows: readonly RouteRow[], photos: PhotoOpener, options: { busy: boolean; note: string | null }) {
  if (!rows.length) return nothing;
  return html`<section class="library" aria-label=${t("v4_route_title", "Saved spots and trips")}>
    ${rows.map(({ name, detail, last, ready, openable, edit, start, forget, remove }) => html`<div class="saved-route">
      ${last ? photoThumb(last.photo, t("v4_route_last", "Open the latest photo from {name}, {when}", { name, when:last.when }), photos)
        : html`<span class="no-photo">${icon(forget ? mdiReplay : mdiCameraOutline)}</span>`}
      <button class="ms-btn review" ?disabled=${options.busy || !openable} aria-label=${forget ? nothing : t("v4_route_edit", "Edit {name}", { name })} @click=${edit}>
        <bdi>${name}</bdi><span class="ms-meta" dir="auto">${detail}</span>
        ${last ? html`<span class="ms-meta when">${last.when}</span>` : nothing}</button>
      ${forget ? html`<button class="ms-btn tool" ?disabled=${options.busy} aria-label=${t("v4_tours_forget", "Remove {name}", { name:t("v4_tours_recent", "Last trip") })} @click=${forget}>${icon(iconClose)}</button>`
        : remove ? html`<button class="ms-btn tool" ?disabled=${options.busy} aria-label=${t("v4_route_delete_named", "Delete {name}", { name })} @click=${remove}>${icon(mdiTrashCanOutline)}</button>`
        : html`<button class="ms-btn start" aria-label=${t("v4_route_start", "Start {name}", { name })} ?disabled=${options.busy || !ready}
          @click=${start}>${t("v4_route_run", "Start")}</button>`}
    </div>`)}
    ${options.note ? html`<p class="ms-meta" role="status">${options.note}</p>` : nothing}
  </section>`;
}

export const confirmDelete = (t: Translate, name: string, trip: boolean, options: { busy: boolean; connected: boolean; keep: () => void; remove: () => void }) =>
  html`<div class="row confirm-delete"><p class="grow">${trip ? t("v4_route_delete_confirm", "Delete {name}? Its button in Home Assistant goes too, and automations that use it stop working.", { name })
    : t("v4_viewpoint_delete_confirm", "Delete {name}? Trips and automations that use this spot stop working.", { name })}</p>
    <button class="ms-btn" ?disabled=${options.busy} @click=${options.keep}>${t("v4_keep", "Keep")}</button>
    <button class="ms-btn ms-btn--primary ms-btn--danger" ?disabled=${options.busy || !options.connected} @click=${options.remove}>${t("v4_delete", "Delete")}</button></div>`;
