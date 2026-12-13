import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { HomeRootHost } from "./home-root";
import { liveMapFailed } from "./home-map-status";
import { homeState } from "./shell-presentation";
import { canStartMotion } from "./state";
import { lastCleanParts, lastFinishedRun, roomsSummary } from "./last-clean";
import { rowContentStyles } from "./list-styles";
import { homeRetry } from "./home-retry";
import { icon, iconChevronDown, iconChevronRight, iconHistory } from "./icons";
import { formatDateTime, formatRelativeDate } from "./localize";

/** Render the optional Home actions after the map's first frame. */
export const renderHomeExtras = (host: HomeRootHost, repeatOnly: boolean, held: boolean) => {
  const { state, t, dates } = host;
  const history = state.resources.runs.value;
  const runs = history && history.entryId === state.resources.entry?.entryId ? history.runs : null;
  if (repeatOnly) {
    if (!runs || !history?.robotHistory || state.resources.runs.status === "error") return nothing;
    const targets = history.repeatTargets ?? (history.repeatTarget ? [history.repeatTarget] : []);
    const first = targets[0];
    if (!first) return nothing;
    const disabled = !canStartMotion(state);
    const rooms = roomsSummary(first.rooms, t);
    const date = formatRelativeDate(first.endedAt, dates, { dateStyle: "medium" });
    const title = t("v4_recent_cleans", "Recent cleans");
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const trigger = event.currentTarget as HTMLElement;
      const menu = trigger.hasAttribute("popover") ? trigger : trigger.nextElementSibling as HTMLElement;
      if (!menu?.matches(":popover-open")) return;
      event.stopPropagation();
      event.preventDefault();
      menu.hidePopover();
      (menu.previousElementSibling as HTMLElement)?.focus({ preventScroll: true });
    };
    // Close the picker if the robot, available sessions or motion permission changes.
    return keyed(JSON.stringify([history.entryId, disabled, targets.map(item => item.id)]), html`
      <button class="ms-btn ms-btn--secondary" type="button" data-repeat-clean
        aria-label=${t("v4_repeat_clean", "Repeat")}
        aria-describedby=${disabled ? "home-repeat-description home-reason" : "home-repeat-description"}
        aria-disabled=${disabled ? "true" : nothing}
        @keydown=${dismiss} popovertarget=${disabled ? nothing : "recent-cleans"}>
        ${icon(iconHistory)}<span>${t("v4_repeat_clean", "Repeat")}</span>${icon(iconChevronDown)}<span class="ms-sr-only" id="home-repeat-description">${rooms} · ${date}</span>
      </button>
      <div id="recent-cleans" @keydown=${dismiss} popover="auto" role="group" aria-label=${title}
        @beforetoggle=${(event: ToggleEvent) => {
          if (event.newState !== "open") return;
          const menu = event.currentTarget as HTMLElement;
          const anchor = menu.previousElementSibling!.getBoundingClientRect();
          const width = Math.min(360, window.innerWidth - 24);
          menu.style.width = width + "px";
          menu.style.left = Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)) + "px";
          const above = anchor.top > window.innerHeight - anchor.bottom;
          menu.style.top = above ? "auto" : anchor.bottom + 6 + "px";
          menu.style.bottom = above ? window.innerHeight - anchor.top + 6 + "px" : "auto";
          menu.style.maxHeight = Math.max(80, (above ? anchor.top : window.innerHeight - anchor.bottom) - 18) + "px";
        }}>
        <strong>${title}</strong>
        ${targets.map(item => html`<button type="button" class="ms-row" data-repeat-option
          @click=${(event: Event) => {
            const menu = (event.currentTarget as HTMLElement).closest<HTMLElement>("[popover]");
            if (disabled || !menu?.matches(":popover-open")) return;
            menu.hidePopover();
            host.dispatchAction({ id: "repeat-clean", token: item.id, entryId: history.entryId });
          }}>
          <span class="ms-row__body"><bdi>${new Intl.ListFormat(state.locale).format(item.rooms)}</bdi>
            <small>${formatDateTime(item.endedAt, dates)}</small></span>
          <span class="repeat-run">${t("v4_run", "Run")}</span>
        </button>`)}
      </div>`);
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
      .clean-bar:has([data-repeat-clean]) { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr; }
      .clean-bar:has([data-repeat-clean]) .ms-btn { gap: var(--ms-space-1); }
      .narrow .clean-bar:has([data-repeat-clean]) .ms-btn { min-block-size: var(--ms-control); flex-direction: row; align-items: center; gap: var(--ms-space-2); padding-block: var(--ms-space-1); }
      [data-repeat-clean] > .ms-icon:nth-child(3) { margin-inline-start: auto; }
      #recent-cleans { position: fixed; inset: auto; margin: 0; padding: var(--ms-space-2); box-sizing: border-box; overflow: auto; overscroll-behavior: contain; border-radius: var(--ms-radius-md); border: 1px solid var(--ms-line); color: var(--ms-text); background: var(--ms-surface-card); box-shadow: 0 8px 32px rgb(0 0 0 / 20%); }
      #recent-cleans::backdrop { background: rgb(0 0 0 / 10%); }
      #recent-cleans > strong { display: block; padding: var(--ms-space-2); }
      #recent-cleans .ms-row { border-radius: 0; --ms-local: var(--ms-surface-card); min-block-size: 56px; padding: var(--ms-space-2); gap: var(--ms-space-3); }
      #recent-cleans .ms-row + .ms-row { border-block-start: 1px solid var(--ms-line); }
      #recent-cleans small { display: block; color: var(--ms-text-quiet); }
      #recent-cleans bdi { overflow-wrap: anywhere; }
      .repeat-run { font-weight: var(--ms-w-medium); color: var(--ms-resolved-indicator, var(--ms-accent)); }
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
