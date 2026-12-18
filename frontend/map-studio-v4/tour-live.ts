import { css, html, nothing } from "lit";
import { icon, iconClose, iconDone } from "./icons";

/** A running tour as the photo controls report it (photo_tours.py `progress`). */
export interface TourProgress {
  /** The tour's album, so its photos can be shown as they arrive. */
  id: string;
  phase: "preparing" | "visiting" | "analyzing" | "finishing" | "requesting_dock";
  saved: number;
  total: number;
  current: string | null;
  next: string | null;
}

/** One stop of a tour this browser started: its name and how many photos it takes. */
export interface LiveStop {
  name: string;
  photos: number;
}

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

export const liveStyles = css`
  .live { display:grid; gap:.625rem; padding:1rem; background:var(--ms-surface-card); border-radius:1rem; box-shadow:0 1px 0 var(--ms-line) }
  .live .destination { font:var(--ms-t-title); overflow-wrap:anywhere }
  .live .row { justify-content:space-between }
  .live .label { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .live .track { block-size:.375rem; border-radius:1rem; overflow:hidden; background:var(--ms-line) }
  .live .track span { display:block; block-size:100%; background:var(--ms-accent); border-radius:inherit; transition:inline-size .3s ease }
  .live .stop-tour { flex:none; border-radius:1.5rem }
  /* The card stays pinned over the tour's photos, so a long route scrolls inside it instead of covering them. */
  .live ol { display:grid; gap:.25rem; margin:0; padding:0; list-style:none; max-block-size:min(9rem, 20dvh); overflow-y:auto; overscroll-behavior:contain }
  .live li { display:flex; align-items:center; gap:.625rem; min-block-size:2.25rem; font:var(--ms-t-body); color:var(--ms-text-quiet) }
  .live li bdi { flex:1; min-inline-size:0; overflow-wrap:anywhere }
  .live li .mark { display:grid; place-items:center; flex:none; inline-size:1.75rem; block-size:1.75rem; border-radius:50%;
    border:1.5px solid var(--ms-line); font:var(--ms-t-meta); font-variant-numeric:tabular-nums }
  .live li .mark .ms-icon { inline-size:1rem; block-size:1rem }
  .live li.done { color:var(--ms-text) }
  .live li.done .mark { background:var(--ms-accent); border-color:var(--ms-accent); color:var(--ms-on-accent) }
  .live li[aria-current] { color:var(--ms-text); font-weight:var(--ms-w-medium) }
  .live li[aria-current] .mark { border-color:var(--ms-accent); color:var(--ms-accent); border-width:2px }
  .live li .state { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  @media (prefers-reduced-motion: reduce) { .live .track span { transition:none } }
  .result { display:grid; gap:.5rem; padding:1rem; background:var(--ms-surface-card); border-radius:1rem }
  .result h3 { font:var(--ms-t-title) }
  .result .row { justify-content:space-between }
  .result ul { display:grid; gap:.375rem; margin:0; padding:0; list-style:none }
  @media (forced-colors: active) {
    .live .track span, .live li.done .mark { background:Highlight; border-color:Highlight; color:HighlightText }
    .live li[aria-current] .mark { border-color:Highlight }
  }
`;

/**
 * Where each stop stands, from the count of photos saved so far. A stop is
 * done once all its photos are saved; while visiting, the first stop that is
 * not is the one the robot is on. While a photo is analyzed, the robot is
 * still at the stop that photo belongs to: photo number `saved`. A check that
 * fails partway finishes with stops unsaved, so the phase never marks a stop
 * done, and no stop it has not started is ever current.
 */
export function stopStates(stops: readonly LiveStop[], progress: TourProgress | null): ("done" | "now" | "waiting")[] {
  const saved = progress?.saved ?? 0;
  const analyzing = progress?.phase === "analyzing";
  const active = analyzing || progress?.phase === "visiting";
  let end = 0;
  let current = false;
  return stops.map(stop => {
    const start = end;
    end += stop.photos;
    if (analyzing ? saved > end : saved >= end) return "done";
    if (current || !active || (analyzing && saved <= start)) return "waiting";
    current = true;
    return "now";
  });
}

/**
 * The running tour: where the robot is, photos saved of the total, each stop
 * when this browser knows the route, and Stop tour, which never asks first.
 */
export function tourLive(t: Translate, options: {
  progress: TourProgress | null;
  running: boolean;
  failed: boolean;
  stopping: boolean;
  offline?: boolean;
  stops: readonly LiveStop[] | null;
  stop: () => void;
}) {
  const { running, failed, stopping, stops } = options;
  const p = running && !failed ? options.progress : null;
  const title = failed ? t("v4_live_reconnect", "Reconnecting to the robot…")
    : p?.phase === "requesting_dock" ? t("v4_live_dock", "Requesting return to dock")
    : p?.phase === "finishing" ? t("v4_live_finish", "Finishing check")
    : p?.phase === "analyzing" ? t("v4_live_ai", "Analyzing photo")
    : p?.current || (running ? t("v4_photo_running", "Check in progress") : t("v4_live_start", "Waiting for the robot…"));
  const states = stops ? stopStates(stops, p) : [];
  return html`<section class="live" aria-label=${t("v4_photo_tour", "Photo check")}>
    <div class="row label"><span>${t("v4_photo_tour", "Photo check")}</span>
      ${p ? html`<span>${t("v4_live_count", "{saved} of {total} saved", {saved:p.saved, total:p.total})}</span>` : nothing}</div>
    <div class="row"><p class="destination grow" role="status" dir="auto">${title}</p>
      <button class="ms-btn ms-btn--secondary stop-tour" ?disabled=${stopping || options.offline} @click=${options.stop}>
        ${stopping ? t("v4_live_stopping", "Stopping…") : t("v4_photo_stop", "Stop check")}</button></div>
    ${p ? html`<div class="track" role="progressbar" aria-label=${t("v4_live_saved", "Photos saved")}
      aria-valuemin="0" aria-valuemax=${p.total} aria-valuenow=${p.saved}>
      <span style=${`inline-size:${100 * p.saved / p.total}%`}></span></div>` : nothing}
    ${stops?.length ? html`<ol tabindex="0" aria-label=${t("v4_live_stops", "Stops")}>${stops.map((stop, index) => {
      const state = states[index];
      return html`<li class=${state ?? "waiting"} aria-current=${state === "now" ? "step" : nothing}>
        <span class="mark" aria-hidden="true">${state === "done" ? icon(iconDone) : index + 1}</span>
        <bdi>${stop.name}</bdi>
        ${state === "done" ? html`<span class="state">${t("v4_live_stop_done", "Saved")}</span>`
          : state === "now" ? html`<span class="state">${t("v4_live_stop_now", "Now")}</span>` : nothing}
      </li>`;
    })}</ol>`
      : p?.next ? html`<p class="label">${t("v4_live_next", "Next up · {place}", {place:p.next})}</p>` : nothing}
  </section>`;
}

/**
 * A tour this browser finished: how many photos it saved, any AI answers by
 * place, and View photos, which opens the first one.
 */
export function tourResult(t: Translate, done: { count: number; first: string | null },
  answers: readonly { place: string; summary: string }[], dismiss: () => void, open: (photo: string) => void) {
  const count = done.count === 1 ? t("v4_photo_single", "1 photo") : t("v4_photo_multiple", "{count} photos", {count:done.count});
  return html`<section class="result" aria-labelledby="tour-done">
    <div class="row"><h3 id="tour-done" tabindex="-1">${t("v4_photo_done", "Check finished")}</h3>
      <button class="ms-btn compact tool" aria-label=${t("v4_photo_dismiss", "Dismiss message")} @click=${dismiss}>${icon(iconClose)}</button></div>
    <p role="status">${t("v4_photo_done_detail", "{count} saved in a new album below. Check that the robot returns to the dock.", {count})}</p>
    ${answers.length ? html`<ul>${answers.map(({place, summary}) => html`<li class="summary" dir="auto">
      ${t("v4_photo_answer", "{place}: {summary}", {place, summary})}</li>`)}</ul>` : nothing}
    ${done.first ? html`<button class="ms-btn ms-btn--secondary" @click=${() => open(done.first!)}>${t("v4_photo_view", "View photos")}</button>` : nothing}
  </section>`;
}
