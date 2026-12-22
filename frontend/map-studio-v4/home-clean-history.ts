import { css, html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { keyed } from "lit/directives/keyed.js";
import type { Localize } from "./contracts";
import type { HomeRootHost } from "./home-root";
import { liveMapFailed } from "./home-map-status";
import { homeState, showsLiveClean, statusCopy, type StatusPresentation } from "./shell-presentation";
import { canStartMotion } from "./state";
import { lastCleanParts, lastCleanProblem, roomsSummary } from "./last-clean";
import { rowContentStyles } from "./list-styles";
import { reloadInto } from "./lazy-chunk";
import { homeRetry } from "./home-retry";
import { liveCleanReason, withLiveProgress } from "./live-clean";
import { icon, iconChevronRight, iconHistory } from "./icons";
import { formatDateTime } from "./localize";
import { formatRelativeDate } from "./time-formats";
import { formatClock, tiptoeState } from "./robot-setting-values";

// Measure the trigger in the moving sheet, including before the first tap.
const placeRecentCleans = (menu: HTMLElement) => {
  const trigger = menu.previousElementSibling as HTMLElement | null;
  if (!trigger) return;
  const anchor = trigger.getBoundingClientRect();
  if (!anchor.width) return;
  const above = anchor.top > window.innerHeight - anchor.bottom;
  trigger.toggleAttribute("data-above", above);
  menu.toggleAttribute("data-above", above);
  const rtl = getComputedStyle(trigger).direction === "rtl";
  const bar = trigger.parentElement!.getBoundingClientRect();
  const width = Math.min(420, bar.width, rtl ? window.innerWidth - anchor.left - 8 : anchor.right - 8);
  menu.style.width = width + "px";
  menu.style.left = (rtl ? anchor.left : anchor.right - width) + "px";
  menu.style.top = above ? "auto" : anchor.bottom - 1 + "px";
  menu.style.bottom = above ? window.innerHeight - anchor.top - 1 + "px" : "auto";
  menu.style.maxHeight = Math.max(80, (above ? anchor.top : window.innerHeight - anchor.bottom) - 12) + "px";
};

const trackRecentCleans = () => {
  let cleanup: (() => void) | undefined;
  return (element?: Element) => {
    cleanup?.();
    if (!(element instanceof HTMLElement)) return;
    const menu = element;
    const root = menu.getRootNode();
    const update = () => placeRecentCleans(menu);
    const observer = new ResizeObserver(update);
    if (menu.parentElement) observer.observe(menu.parentElement);
    const sheet = menu.closest(".mobile-sheet");
    if (sheet) observer.observe(sheet);
    root.addEventListener("scroll", update, true);
    root.addEventListener("transitionend", update, true);
    window.addEventListener("resize", update);
    cleanup = () => {
      observer.disconnect();
      root.removeEventListener("scroll", update, true);
      root.removeEventListener("transitionend", update, true);
      window.removeEventListener("resize", update);
    };
  };
};

const homeAlert = (state: HomeRootHost["state"], status: StatusPresentation, t: HomeRootHost["t"], localize: Localize | undefined) => {
  if (!status.history && status.batteryPercent === undefined) return;
  const { runs, entry } = state.resources;
  if (state.workflow !== "none" || state.fullMap || homeState(state) !== "ready" ||
      runs.status !== "ready" || !runs.value || runs.value.entryId !== entry?.entryId) return;
  const run = lastCleanProblem(runs.value.runs);
  if (status.history) {
    const latest = runs.value.runs[0];
    if (!latest?.endedAt || latest.id !== status.history) return;
    if (!run) return statusCopy({ ...state, lastRun: null }, localize);
  }
  if (!run) return;
  const ending = run.ending === "low_battery" ? t("v4_last_clean_low_battery", "Low battery") : undefined;
  const title = run.outcome === "not_finished" && !["connection_lost", "home_assistant"].includes(run.ending)
    ? t("v4_cleaning_stopped", "Cleaning stopped") : t("v4_last_clean", "Last clean");
  return { title, detail: lastCleanParts(run, t, undefined, ending).summary, history: run.id };
};

/**
 * Home's status line: a last clean's problem in place of Ready, and while
 * Tiptoe's quiet hours are on now, when they end after a detail that takes it.
 */
export const homeStatus = (state: HomeRootHost["state"], status: StatusPresentation, t: HomeRootHost["t"], localize: Localize | undefined, language?: string): StatusPresentation => {
  const shown = withLiveProgress(state, homeAlert(state, status, t, localize) ?? status, t);
  const tiptoe = tiptoeState(state);
  const end = tiptoe?.active && !tiptoe.borrowed && tiptoe.end?.value;
  return shown.quiet && end ? {
    ...shown,
    detail: [shown.detail, t("v4_tiptoe_until", "Quiet hours until {time}", { time: formatClock(end, language) })].filter(Boolean).join(" · "),
  } : shown;
};

/** Render the optional Home actions after the map's first frame. */
// Home's Clean bar, pinned shortcuts or not. The shell adopts these once the
// module loads, so they stay while optional actions reload. It wraps, never
// truncates, at 320 px and 400% zoom.
export const cleanBarStyles = css`
  .now-meter { display: block; inline-size: 100%; block-size: .35rem; margin-block-start: var(--ms-space-2); accent-color: var(--ms-accent); }

  /* A column is never narrower than "everything" in the current text size (--label), so large text
     drops a column before a word breaks. --share caps the columns when Repeat makes four buttons. */
  .clean-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(var(--label, 6.5rem), var(--share, 0px))), 1fr)); gap: var(--ms-space-2); margin: 0 0 var(--ms-space-1); }
  .clean-bar .ms-btn { min-inline-size: 0; flex-direction: column; align-items: start; justify-content: start; text-align: start; white-space: normal; overflow-wrap: anywhere; padding: var(--ms-space-2); border-radius: var(--ms-radius-md); }
  .clean-bar .ms-btn--secondary { border-color: transparent; }
  .clean-bar .ms-btn--secondary:not([aria-disabled]) .ms-icon { color: var(--ms-resolved-indicator, var(--ms-accent)); }
  @container (max-width: 359px) { .clean-bar .ms-btn { padding: var(--ms-space-1); } }
  .clean-bar:has([data-repeat-clean]) { --share: calc(50% - var(--ms-space-2)); grid-auto-rows: 1fr; }
  .narrow .clean-bar:has([data-repeat-clean]) { --label: 8.25rem; }
  /* A short sheet has room across, not below the tab rail. */
  @container (min-width: 42rem) {
    .narrow.compact .clean-bar:has([data-repeat-clean]) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  .clean-bar:has([data-repeat-clean]) .ms-btn { gap: var(--ms-space-1); }
  .clean-bar .ms-btn:only-child,
  .narrow .clean-bar:has([data-repeat-clean]) .ms-btn { min-block-size: var(--ms-control); flex-direction: row; align-items: center; gap: var(--ms-space-2); padding-block: var(--ms-space-1); }
  @media (forced-colors: active) {
    .clean-bar .ms-btn--secondary { border-color: ButtonBorder; }
  }
`;

export const renderHomeExtras = (host: HomeRootHost, repeatOnly: boolean, held: boolean) => {
  const { state, t, dates } = host;
  const history = state.resources.runs.value;
  const runs = history && history.entryId === state.resources.entry?.entryId ? history.runs : null;
  if (repeatOnly) {
    if (showsLiveClean(state)) return liveMapFailed(state)
      ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing;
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
        @click=${(event: MouseEvent) => (event.currentTarget as HTMLElement).focus({ preventScroll: true })}
        @keydown=${dismiss} popovertarget=${disabled ? nothing : "recent-cleans"}>
        ${icon(iconHistory)}<span>${t("v4_repeat_clean", "Repeat")}</span><span class="ms-sr-only" id="home-repeat-description">${rooms} · ${date}</span>
      </button>
      <div ${ref(trackRecentCleans())} id="recent-cleans" @keydown=${dismiss} popover="auto" role="group" aria-label=${title}
        @beforetoggle=${(event: ToggleEvent) => {
          if (event.newState !== "open") return;
          placeRecentCleans(event.currentTarget as HTMLElement);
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
  const kind = homeState(state);
  const failed = liveMapFailed(state);
  if (kind === "map-unavailable" || kind === "map-limited" || kind === "locating") return html`
    <style>
      .home-actions.map-recovery { padding-block-end: var(--ms-space-2); }
      ${kind === "map-unavailable" || (kind === "locating" && !state.fullMap) ? `
      .map-canvas::part(map-message-text) { display:none; }
      .map-canvas::part(missing-map) {
        background: transparent; box-shadow: none; border: 0; pointer-events:none;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80' viewBox='0 0 80 80' fill='none' stroke='%237b8c99' stroke-width='2.5' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M8 20 29 12 51 20 72 12V60L51 68 29 60 8 68Z M29 12V60 M51 20V68'/%3E%3Cpath d='M17 44Q22 24 36 39T63 32' stroke-dasharray='3 6'/%3E%3C/svg%3E");
        background-repeat:no-repeat; background-position:center; min-height:80px;
      }` : ""}
    </style>
    ${homeRetry(state, t, () => host.dispatchAction("recheck-status"), kind)}`;
  const { pins, status } = state.homePins;
  const waiting = (value: string) => value === "idle" || value === "loading";
  const pending = !failed && (waiting(status) || status === "ready" && pins.some((pin) =>
    pin.kind === "plan"
      ? waiting(state.resources.plans.status) && !state.resources.plans.value?.plans.some((plan) => plan.id === pin.id)
      : waiting(state.resources.areas.status) && !state.resources.areas.value?.areas.some((area) => area.id === pin.id)));
  const schedule = state.nextSchedule;
  const live = showsLiveClean(state);
  // Keep a one-room clean focused on the robot and its controls. Saved
  // starts return when this run ends; Plans remains a top-level space.
  if (live && state.lastRun?.outcome === "running" && state.lastRun.roomCount === 1) return nothing;
  return html`
    <style>
      ${rowContentStyles.cssText}
      #recent-cleans { position: fixed; inset: auto; margin: 0; padding: var(--ms-space-2); box-sizing: border-box; overflow: auto; overscroll-behavior: contain; border-radius: var(--ms-radius-md); border: 1px solid var(--ms-line); color: var(--ms-text); background: var(--ms-surface-card); box-shadow: 0 8px 32px rgb(0 0 0 / 20%); }
      [data-repeat-clean]:has(+ :popover-open) { background: var(--ms-surface-card); border-color: var(--ms-line); }
      [data-repeat-clean][data-above]:has(+ :popover-open) { border-start-start-radius: 0; border-start-end-radius: 0; }
      [data-repeat-clean]:not([data-above]):has(+ :popover-open) { border-end-start-radius: 0; border-end-end-radius: 0; }
      #recent-cleans[data-above] { border-end-end-radius: 0; box-shadow: 0 -6px 24px rgb(0 0 0 / 15%); }
      #recent-cleans:not([data-above]) { border-start-end-radius: 0; }
      #recent-cleans > strong { display: block; padding: var(--ms-space-2); }
      #recent-cleans .ms-row { border-radius: 0; --ms-local: var(--ms-surface-card); min-block-size: 56px; padding: var(--ms-space-2); gap: var(--ms-space-3); }
      #recent-cleans small { display: block; color: var(--ms-text-quiet); }
      #recent-cleans bdi { overflow-wrap: anywhere; }
      .repeat-run { font-weight: var(--ms-w-medium); color: var(--ms-resolved-indicator, var(--ms-accent)); }
      /* The whole result opens Activity. The grabber above it still moves the sheet. */
      .now-bar:not(.now-pill):has(> .ms-btn--icon) { position: relative; }
      .now-bar:not(.now-pill) > .ms-btn--icon { position: static; }
      .now-bar:not(.now-pill) > .ms-btn--icon::after { content: ""; position: absolute; inset: 0; }
      .home-history { margin-block-start: var(--ms-space-4); }
      .home-history > .ms-row { --ms-local: inherit; padding: var(--ms-space-3); border-radius: inherit; }
      .home-history .ms-icon { color: var(--ms-text-quiet); }
    </style>
    ${!live && failed ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing}
    ${live && pins.length ? liveCleanReason(host) : nothing}
    ${pending ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>`
      : host.shortcuts(held)}
    ${schedule && Date.parse(schedule.startsAt) > Date.now() ? html`<div class="home-history ms-surface">
      <button class="ms-row home-schedule" type="button" data-launcher="runs"
        @click=${host.launch("runs", false)}>
        <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Next clean")}</strong>
          <small><bdi>${schedule.name}</bdi> · ${formatDateTime(schedule.startsAt, dates, {
            weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
          })}</small></span>
        ${icon(iconChevronRight, { directional: true })}
      </button>
    </div>` : nothing}
    ${state.resources.runs.status === "error" || (runs === null && state.resources.runs.status === "idle") ? html`<button class="ms-btn ms-btn--secondary" type="button"
      @click=${() => state.resources.runs.problem === "runs-module-unavailable" ? reloadInto("none") : host.dispatchAction("load-runs")}>${t("v4_load_last_clean", "Load cleaning history")}</button>` : nothing}
  `;
};
