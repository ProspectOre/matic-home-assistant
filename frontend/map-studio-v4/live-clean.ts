import { html, nothing } from "lit";
import type { HomeRootHost } from "./home-root";
import { currentRoom, homeState, minutesLeft } from "./shell-presentation";
import { pausedRunEnded } from "./state";

// Rules for this block only; the queue's are with the other workflow rules.
const styles = html`<style>
  .live-clean { display: grid; gap: var(--ms-space-2); margin: 0 0 var(--ms-space-4); }
  .live-clean > .ms-section-heading { margin: 0; }
  .live-card { display: grid; gap: var(--ms-space-3); padding: var(--ms-space-3); border-radius: var(--ms-radius-md); }
  .live-figure { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--ms-space-3); }
  .live-figure strong { font: var(--ms-t-title); font-variant-numeric: tabular-nums; }
  .live-meter { block-size: 0.5rem; border-radius: var(--ms-radius-pill); background: var(--ms-line); overflow: hidden; }
  .live-meter > span { display: block; block-size: 100%; border-radius: inherit;
    background: var(--ms-resolved-accent-fill, var(--ms-accent)); transition: inline-size var(--ms-d2) var(--ms-ease-out); }
  .live-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr)); gap: var(--ms-space-2) var(--ms-space-3); margin: 0; }
  .live-facts div { min-inline-size: 0; }
  .live-facts dd { margin: 0; font: var(--ms-t-body); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .live-card > p { margin: 0; }
  #home-reason.live-reason { margin: 0 0 var(--ms-space-2); }
  @media (forced-colors: active) {
    .live-card { border: 1px solid CanvasText; }
    .live-meter { border: 1px solid CanvasText; background: Canvas; }
    .live-meter > span { forced-color-adjust: none; background: Highlight; }
  }
</style>`;

/**
 * The clean under way, in place of Home's Clean bar: how far it is, as the
 * robot reports it, and this clean's queue. Nothing here is a live region:
 * the shell announces the Now bar's title once when it changes, never
 * progress. A queue is a route, not a completion record (shell-presentation
 * statusCopy), so rooms count as done only from the run's own record.
 */
export const renderLiveClean = (host: HomeRootHost) => {
  const { state, t } = host;
  const ended = pausedRunEnded(state);
  const charging = state.activity === "recharging";
  const cleaning = state.activity === "cleaning";
  const ledger = state.lastRun?.outcome === "running" && state.lastRun.roomCount > 0 ? state.lastRun : null;
  const run = state.robotRun;
  // Charging, the meter is the battery's; the robot reports no time it resumes.
  const percent = charging ? state.batteryPercent : run?.percent ?? null;
  const minutes = charging ? null : minutesLeft(state);
  const room = cleaning || state.activity === "paused" ? currentRoom(state) : undefined;
  const phase = cleaning ? run?.phase : null;
  const heading = t("v4_live_clean_heading", "This clean");
  const label = charging ? t("v4_live_battery", "Battery") : t("v4_live_progress", "Run progress");
  const shown = percent === null || percent === undefined ? null : t("v4_live_percent", "{percent}%", { percent });
  const left = minutes === null ? "" : t("v4_live_time_left", "About {minutes} min left", { minutes });
  const fact = (term: string, detail: unknown) => html`<div><dt class="ms-meta">${term}</dt><dd>${detail}</dd></div>`;
  const facts = [
    phase ? fact(t("v4_live_phase", "Cleaning phase"), phase === "interior" ? t("v4_phase_interior", "Interior")
      : phase === "edges" ? t("v4_phase_edges", "Edges") : t("v4_phase_toekicks", "Toekicks")) : null,
    ledger ? fact(t("v4_live_rooms", "Rooms"), ledger.completedRoomCount
      ? t("v4_live_rooms_done", "{completed} of {total} done", { completed: ledger.completedRoomCount, total: ledger.roomCount })
      : t("v4_live_rooms_total", "{total} in this clean", { total: ledger.roomCount })) : null,
    room ? fact(t("v4_live_room", "Current room"), html`<bdi>${room}</bdi>`) : null,
  ].filter((item) => item !== null);
  return html`${styles}
    ${ended ? nothing : html`<section class="live-clean" aria-labelledby="live-clean-heading">
      <h3 class="ms-section-heading" id="live-clean-heading">${heading}</h3>
      <div class="live-card ms-surface">
        ${shown === null && !left
          ? html`<p class="ms-meta">${charging
            ? t("v4_live_resume_charged", "Cleaning resumes when the battery has charged enough.")
            : t("v4_live_progress_none", "The robot isn't reporting progress right now.")}</p>`
          : html`<div class="live-figure">
            ${shown === null ? nothing : html`<strong>${shown}</strong>`}
            <span class="ms-meta">${charging ? label : left || label}</span>
          </div>`}
        ${shown === null ? nothing : html`<div class="live-meter" role="progressbar" aria-label=${label}
          aria-valuemin="0" aria-valuemax="100" aria-valuenow=${percent!} aria-valuetext=${left ? `${shown}, ${left}` : shown}
          ><span style=${`inline-size:${percent}%`}></span></div>`}
        ${charging && shown !== null ? html`<p class="ms-meta">${t("v4_live_resume_charged", "Cleaning resumes when the battery has charged enough.")}</p>` : nothing}
        ${facts.length ? html`<dl class="live-facts">${facts}</dl>` : nothing}
      </div>
    </section>`}
    ${host.queue()}`;
};

/** Why Home's shortcuts wait while a clean is under way; their buttons point here. */
export const liveCleanReason = (host: HomeRootHost) => html`<p class="ms-meta live-reason" id="home-reason">${homeState(host.state) === "paused"
  ? host.t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
  : host.t("v4_home_busy_detail", "You can start a new clean when it's done.")}</p>`;
