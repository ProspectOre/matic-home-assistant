import { html, nothing } from "lit";
import type { HomeRootHost } from "./home-root";
import { liveMapFailed } from "./home-map-status";
import { homeState } from "./shell-presentation";
import { canStartMotion } from "./state";
import { lastCleanParts, lastFinishedRun, roomsSummary } from "./last-clean";
import { rowContentStyles } from "./list-styles";
import { homeRetry } from "./home-retry";
import { icon, iconChevronRight, iconHistory } from "./icons";
import { formatDateTime, formatRelativeDate } from "./localize";

/** Render the optional Home actions after the map's first frame. */
export const renderHomeExtras = (host: HomeRootHost, repeatOnly: boolean, held: boolean) => {
  const { state, t, dates } = host;
  const history = state.resources.runs.value;
  const runs = history && history.entryId === state.resources.entry?.entryId ? history.runs : null;
  if (repeatOnly) {
    if (!runs || !history?.robotHistory || !history.repeatTarget || state.resources.runs.status === "error") return nothing;
    const repeat = history.repeatTarget;
    const disabled = !canStartMotion(state);
    const rooms = roomsSummary(repeat.rooms, t);
    const date = formatRelativeDate(repeat.endedAt, dates, { dateStyle: "medium" });
    return html`<button class="ms-btn ms-btn--secondary" type="button" data-repeat-clean
      aria-label=${t("v4_repeat_clean", "Repeat")}
      aria-describedby=${disabled ? "home-repeat-description home-reason" : "home-repeat-description"}
      aria-disabled=${disabled ? "true" : nothing}
      @click=${() => {
        if (!disabled) host.dispatchAction({ id: "repeat-clean", token: repeat.id, entryId: history.entryId });
      }}>${icon(iconHistory)}<span>${t("v4_repeat_clean", "Repeat")}<small id="home-repeat-description">${rooms}${rooms && date ? " · " : ""}<span>${date}</span></small></span></button>`;
  }
  const last = lastFinishedRun(runs ?? []);
  const parts = last && lastCleanParts(last, t, dates);
  const kind = homeState(state);
  const failed = liveMapFailed(state);
  const { pins, status } = state.homePins;
  const waiting = (value: string) => value === "idle" || value === "loading";
  const pending = !failed && (waiting(status) || status === "ready" && pins.some((pin) =>
    pin.kind === "plan"
      ? waiting(state.resources.plans.status) && !state.resources.plans.value?.plans.some((plan) => plan.id === pin.id)
      : waiting(state.resources.areas.status) && !state.resources.areas.value?.areas.some((area) => area.id === pin.id)));
  const schedule = state.nextSchedule;
  return html`
    <style>
      ${rowContentStyles.cssText}
      .clean-bar:has([data-repeat-clean]) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .clean-bar:has([data-repeat-clean]) .ms-btn { gap: var(--ms-space-1); }
      .narrow .clean-bar:has([data-repeat-clean]) .ms-btn { min-block-size: var(--ms-control); flex-direction: row; align-items: center; gap: var(--ms-space-2); padding-block: var(--ms-space-1); }
      [data-repeat-clean] small { display: block; font: var(--ms-t-meta); color: var(--ms-text-quiet); }
      [data-repeat-clean] small > span { display: inline-block; max-inline-size: 100%; }
      .last-clean small { text-wrap: balance; }
      .last-clean .ms-row__body > .ms-meta { display: block; margin-block-start: var(--ms-space-1); }
      .home-history { margin-block-start: var(--ms-space-4); }
      .home-history > .ms-row { --ms-local: inherit; padding: var(--ms-space-3); border-radius: inherit; }
      .home-history > .ms-row + .ms-row { border-block-start-color: var(--ms-line); border-start-start-radius: 0; border-start-end-radius: 0; }
      .home-history .ms-icon { color: var(--ms-text-quiet); }
    </style>
    ${failed || kind === "map-unavailable" || kind === "map-limited"
      ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing}
    ${pending ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>`
      : host.shortcuts(held)}
    ${schedule || last ? html`<div class="home-history ms-surface">
      ${schedule ? html`<button class="ms-row home-schedule" type="button" data-launcher="runs"
        @click=${host.launch("runs", false)}>
        <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Matic app schedule")}</strong>
          <small>${formatDateTime(schedule.startsAt, dates)} · ${schedule.name}</small></span>
        ${icon(iconChevronRight, { directional: true })}
      </button>` : nothing}
      ${last && parts ? html`<button class="ms-row last-clean" type="button"
        aria-label=${t("v4_last_clean_accessible", "Last clean, {summary}", { summary: parts.line })}
        @click=${() => host.dispatch({ type: "open-run", runId: last.id })}>
        <span class="ms-row__body"><strong>${t("v4_last_clean", "Last clean")}</strong><small>${parts.summary}</small>
          ${parts.when ? html`<span class="ms-meta ms-num">${parts.when}</span>` : nothing}</span>
        ${icon(iconChevronRight, { directional: true })}
      </button>` : nothing}
    </div>` : nothing}
    ${runs === null && state.resources.runs.status !== "loading" ? html`<button class="ms-btn ms-btn--secondary" type="button"
      @click=${() => host.dispatchAction("load-runs")}>${t("v4_load_last_clean", "Load cleaning history")}</button>` : nothing}
  `;
};
