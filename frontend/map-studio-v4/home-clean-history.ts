import { html, nothing } from "lit";
import type { HomeRootHost } from "./home-root";
import { liveMapFailed } from "./home-map-status";
import { homeState } from "./shell-presentation";
import { canStartMotion } from "./state";
import { lastCleanLine, lastFinishedRun, repeatableRun, roomsSummary } from "./last-clean";
import { homeRetry } from "./home-retry";
import { formatDateTime, formatRelativeDate } from "./localize";

/** Render the optional Home actions after the map's first frame. */
export const renderHomeExtras = (host: HomeRootHost, repeatOnly: boolean, held: boolean) => {
  const { state, t, dates } = host;
  const history = state.resources.runs.value;
  const runs = history && history.entryId === state.resources.entry?.entryId ? history.runs : null;
  if (repeatOnly) {
    const repeat = repeatableRun(runs ?? []);
    const disabled = !canStartMotion(state);
    if (!repeat?.endedAt) return nothing;
    const summary = [roomsSummary(repeat, t), formatRelativeDate(repeat.endedAt, dates)].filter(Boolean).join(" · ");
    return html`<button class="ms-btn ms-btn--secondary" type="button"
      aria-label=${t("v4_repeat_clean", "Repeat")}
      aria-describedby=${disabled ? "home-repeat-description home-reason" : "home-repeat-description"}
      aria-disabled=${disabled ? "true" : nothing}
      @click=${() => {
        if (!disabled) host.dispatchAction("repeat-clean");
      }}><span>${t("v4_repeat_clean", "Repeat")}<small id="home-repeat-description">${summary}</small></span></button>`;
  }
  const last = lastFinishedRun(runs ?? []);
  const line = last ? lastCleanLine(last, t, dates) : "";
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
    ${failed || kind === "map-unavailable" || kind === "map-limited"
      ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing}
    ${pending ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>`
      : host.shortcuts(held)}
    ${schedule ? html`<button class="ms-row ms-row--card home-schedule" type="button" data-launcher="runs"
      @click=${host.launch("runs", false)}>
      <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Matic app schedule")}</strong>
        <small>${formatDateTime(schedule.startsAt, dates)} · ${schedule.name}</small></span>
    </button>` : nothing}
    ${runs === null && state.resources.runs.status !== "loading" ? html`<button class="ms-btn ms-btn--secondary" type="button"
      @click=${() => host.dispatchAction("load-runs")}>${t("v4_load_last_clean", "Load cleaning history")}</button>` : nothing}
    ${last ? html`<button class="ms-row ms-row--card last-clean" type="button"
      aria-label=${t("v4_last_clean_accessible", "Last clean, {summary}", { summary: line })}
      @click=${() => host.dispatch({ type: "open-run", runId: last.id })}>
      <span class="ms-row__body"><strong>${t("v4_last_clean", "Last clean")}</strong><small>${line}</small></span>
    </button>` : nothing}
  `;
};
