import { mdiImageOutline } from "@mdi/js";
import { css, html, nothing } from "lit";
import { cleanTripTitle } from "./clean-photos";
import { icon, iconClose } from "./icons";
import { iconDone } from "./workflow-icons";
import { deletedPhotos } from "./photo-deletions";
import type { CleanPhoto } from "./photo-gallery-data";

/** A running tour as the photo controls report it (photo_tours.py `progress`). */
export interface TourProgress {
  /** The tour's album, so its photos can be shown as they arrive. */
  id: string;
  phase: "preparing" | "visiting" | "analyzing" | "finishing" | "requesting_dock";
  saved: number;
  total: number;
  current: string | null;
  next: string | null;
  /** The saved trip it runs, if any. */
  route: string | null;
  /** Whether its photos show the rooms before or after a clean. */
  clean?: CleanPhoto["moment"] | null;
  stops: readonly LiveStop[];
}

/** One spot of the running trip. A missed one could not be reached or photographed. */
export interface LiveStop {
  name: string;
  state: "saved" | "now" | "waiting" | "missed";
  /** Its photos so far, oldest first. */
  photos: readonly string[];
}

/** What a trip this browser started brought back: a row for each photo, then each stop it missed. */
type Place = { room: string; viewpoint?: string };

/** One robot's answer to a photo trip. */
export type CheckResult = { entity_id: string; error?: { reason: string }; missed?: (Place & { reason: string })[];
  photos: (Place & { photo_id?: string; analysis?: { summary: string }; analysis_error?: string })[] };

export interface TourDone {
  route: string | null;
  rows: readonly { place: string; photo: string | null; note: string | null }[];
  ended: string | null;
}

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** A finished trip's spots: each photo with the AI task's answer, then what each missed spot lacked. */
export const checkRows = (t: Translate, { photos, missed = [] }: CheckResult): TourDone["rows"] => {
  const place = (stop: Place) => stop.viewpoint || stop.room;
  return [...photos.map((photo) => ({ place: place(photo), photo: photo.photo_id ?? null, note: photo.analysis?.summary
    || (photo.analysis_error ? t("v4_photo_no_answer", "No answer from the AI task.") : null) })),
  ...missed.map((stop) => ({ place: place(stop), photo: null, note: stop.reason === "photo_tour_no_arrival"
    ? t("v4_photo_missed_arrival", "The robot couldn't get there.") : t("v4_photo_missed_photo", "No photo arrived.") }))];
};

/** A finished trip without the deleted photos, or null when that leaves nothing to say. */
export const withoutDeleted = (done: TourDone): TourDone | null => {
  const rows = done.rows.filter(({ photo }) => !photo || !deletedPhotos.has(photo));
  return rows.length || done.ended ? { ...done, rows } : null;
};

/** How a card shows and opens a photo: its preview, once read, and the viewer. */
export interface PhotoOpener {
  previews: Readonly<Record<string, string | null>>;
  open: (photo: string, opener: HTMLElement) => void;
}

export const liveStyles = css`
  .live, .result { display:grid; gap:.625rem; padding:1rem; background:var(--ms-surface-card); border-radius:var(--ms-radius-md) }
  .live { box-shadow:0 1px 0 var(--ms-line) }
  .live .row, .result .row { justify-content:space-between }
  .live .destination, .result h3 { font:var(--ms-t-title); overflow-wrap:anywhere }
  .live .label, .result .label { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .live .track { block-size:.375rem; border-radius:1rem; overflow:hidden; background:var(--ms-line) }
  .live .track span { display:block; block-size:100%; background:var(--ms-accent); border-radius:inherit; transition:inline-size .3s ease }
  .live .row > .stop-tour { flex:none }
  .stops { display:grid; gap:.375rem; margin:0; padding:0; list-style:none }
  /* The card stays pinned while the photos below scroll, so a long route scrolls inside it instead of covering them. */
  .live .stops { max-block-size:min(16rem, 32dvh); overflow-y:auto; overscroll-behavior:contain }
  .stops li { display:flex; align-items:center; gap:.75rem; min-block-size:var(--ms-control); font:var(--ms-t-body); color:var(--ms-text-quiet) }
  .stops .text { flex:1; min-inline-size:0; display:grid; gap:.125rem; overflow-wrap:anywhere }
  .stops .text p { font:var(--ms-t-meta); color:var(--ms-text-quiet); margin:0 }
  .result .stops .text p { font:var(--ms-t-body); color:var(--ms-text) }
  .result .stops bdi { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .result .stops .missed bdi { font:var(--ms-t-body); font-weight:var(--ms-w-medium); color:var(--ms-text) }
  .stops .mark, .thumb { display:grid; place-items:center; flex:none; inline-size:4rem; aspect-ratio:4/3; border-radius:var(--ms-radius-sm); overflow:hidden }
  .stops .mark { border:1.5px dashed var(--ms-line); font:var(--ms-t-meta); font-variant-numeric:tabular-nums }
  .stops .mark .ms-icon, .thumb .ms-icon { inline-size:1.25rem; block-size:1.25rem }
  .thumb { min-block-size:44px; padding:0; border:0; background:var(--ms-surface-sunken); color:var(--ms-text-quiet); cursor:pointer }
  .thumb img { inline-size:100%; block-size:100%; object-fit:cover }
  .thumb:focus-visible { outline:2px solid var(--ms-accent); outline-offset:2px }
  .result .thumb, .result .mark { inline-size:6rem }
  .result .stops { gap:.75rem }
  .result { gap:.25rem }
  .result .stops { margin-block-start:.5rem }
  .stops .saved, .stops [aria-current] { color:var(--ms-text) }
  .stops [aria-current] { font-weight:var(--ms-w-medium) }
  .stops [aria-current] .mark { border:2px solid var(--ms-accent); color:var(--ms-accent) }
  @media (prefers-reduced-motion: no-preference) {
    .stops [aria-current] .mark { animation:here 1.6s ease-in-out infinite alternate }
    .thumb img { animation:arrive .3s ease-out }
    @keyframes here { to { background:color-mix(in srgb, var(--ms-accent) 18%, transparent) } }
    @keyframes arrive { from { opacity:0; scale:.94 } }
  }
  @media (prefers-reduced-motion: reduce) { .live .track span { transition:none } }
  @media (forced-colors: active) {
    .live .track span { background:Highlight }
    .stops [aria-current] .mark { border-color:Highlight }
  }
`;

/** A photo as a small button that opens it. */
export function photoThumb(photo: string, label: string, { previews, open }: PhotoOpener) {
  const url = previews[photo];
  return html`<button type="button" class="thumb" aria-label=${label} data-photo=${photo}
    @click=${(event: Event) => open(photo, event.currentTarget as HTMLElement)}>${url ? html`<img src=${url} alt="">` : icon(mdiImageOutline)}</button>`;
}

/**
 * The running trip: where the robot is, photos saved of the total, each spot
 * with its photo once it is taken, and Stop trip, which never asks first.
 */
export function tourLive(t: Translate, options: {
  progress: TourProgress | null;
  running: boolean;
  failed: boolean;
  stopping: boolean;
  offline?: boolean;
  stop: () => void;
} & PhotoOpener) {
  const { running, failed, stopping } = options;
  const p = running && !failed ? options.progress : null;
  const title = failed ? t("v4_live_reconnect", "Reconnecting to the robot…")
    : p?.phase === "requesting_dock" ? t("v4_live_dock", "Requesting return to dock")
    : p?.phase === "finishing" ? t("v4_live_finish", "Finishing trip")
    : p?.phase === "analyzing" ? t("v4_live_ai", "Analyzing photo")
    : p?.current || (running ? t("v4_photo_running", "Trip in progress") : t("v4_live_start", "Waiting for the robot…"));
  return html`<section class="live" aria-label=${t("v4_photo_tour", "Photo trip")}>
    <div class="row label"><bdi>${p?.route ?? (p?.clean ? cleanTripTitle(t, p.clean) : t("v4_photo_tour", "Photo trip"))}</bdi>
      ${p ? html`<span>${t("v4_live_count", "{saved} of {total} saved", {saved:p.saved, total:p.total})}</span>` : nothing}</div>
    <div class="row"><p class="destination grow" role="status" dir="auto">${title}</p>
      <button class="ms-btn ms-btn--secondary stop-tour" ?disabled=${stopping || options.offline} @click=${options.stop}>
        ${stopping ? t("v4_live_stopping", "Stopping…") : t("v4_photo_stop", "Stop trip")}</button></div>
    ${p ? html`<div class="track" role="progressbar" aria-label=${t("v4_live_saved", "Photos saved")}
      aria-valuemin="0" aria-valuemax=${p.total} aria-valuenow=${p.saved}>
      <span style=${`inline-size:${100 * p.saved / p.total}%`}></span></div>` : nothing}
    ${p?.stops.length ? html`<ol class="stops" tabindex="0" aria-label=${t("v4_live_stops", "Spots")}>${p.stops.map(({name, state, photos}, index) => {
      const photo = photos.filter(id => !deletedPhotos.has(id)).at(-1);
      return html`<li
        class=${state} aria-current=${state === "now" ? "step" : nothing}>
        ${photo ? photoThumb(photo, t("v4_live_open", "Open the photo of {place}", {place:name}), options)
          : html`<span class="mark" aria-hidden="true">${state === "saved" ? icon(iconDone) : state === "missed" ? icon(iconClose) : index + 1}</span>`}
        <div class="text"><bdi>${name}</bdi>
        ${state === "waiting" ? nothing : html`<p>${state === "saved" ? t("v4_live_stop_done", "Saved")
          : state === "now" ? t("v4_live_stop_now", "Now") : t("v4_live_stop_missed", "Missed")}</p>`}</div>
      </li>`; })}</ol>` : nothing}
  </section>`;
}

/** A trip this browser finished: each photo with its AI answer, and what was missed and why. */
export function tourResult(t: Translate, done: TourDone, dismiss: () => void, photos: PhotoOpener) {
  const count = done.rows.filter(row => row.photo).length;
  return html`<section class="result" aria-labelledby="tour-done">
    <div class="row"><h3 id="tour-done" class="grow" tabindex="-1">${done.ended ? t("v4_photo_ended", "Trip ended early") : count === 1 && done.rows.length === 1 ? t("v4_photo_taken", "Photo taken") : t("v4_photo_done", "Trip finished")}</h3>
      <button class="ms-btn compact tool" aria-label=${t("v4_photo_dismiss", "Dismiss message")} @click=${dismiss}>${icon(iconClose)}</button></div>
    <p class="label" role="status">${done.route ? html`<bdi>${done.route}</bdi> · ` : nothing}${count === 1
      ? t("v4_photo_single", "1 photo") : t("v4_photo_multiple", "{count} photos", {count})}</p>
    ${done.ended ? html`<p>${done.ended}</p>` : nothing}
    <ul class="stops">${done.rows.map(({place, photo, note}) => html`<li class=${photo ? "saved" : "missed"}>
      ${photo ? photoThumb(photo, t("v4_live_open", "Open the photo of {place}", {place}), photos)
        : html`<span class="mark" aria-hidden="true">${icon(iconClose)}</span>`}
      <div class="text"><bdi>${place}</bdi> ${note ? html`<p dir="auto">${note}</p>` : nothing}</div></li>`)}</ul>
  </section>`;
}
