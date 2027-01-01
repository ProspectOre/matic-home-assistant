import { listFormatter } from "./formatters";
import { css, html, nothing } from "lit";
import { AsyncDirective, directive } from "lit/async-directive.js";
import { keyed } from "lit/directives/keyed.js";
import type { HomeRootHost } from "./home-root";
import { liveMapFailed } from "./home-map-status";
import { homeState, showsLiveClean, statusCopy, type StatusPresentation } from "./shell-presentation";
import { canCleanFloor, canReadFloorResources, canStartMotion, pausedRunEnded } from "./state";
import { endedCleanLine, lastCleanLine, recordedCleanLine, roomsSummary } from "./last-clean";
import { rowContentStyles } from "./list-styles";
import { reloadInto } from "./lazy-chunk";
import { homeRetry, mappingOffer } from "./home-retry";
import { liveCleanReason, withLiveProgress } from "./live-clean";
import { lateShellStyles } from "./late-shell-styles";
import { icon, iconHistory, iconHome } from "./icons";
import { iconChevronRight } from "./workflow-icons";
import { formatDateTime } from "./localize";
import { formatRelativeDate } from "./time-formats";
import { formatClock, tiptoeState } from "./robot-setting-values";

// Measure the trigger before the picker opens and while the sheet moves.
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

// The picker is usually closed. Its listeners belong to an open popover,
// even when new robot status arrives or the panel is removed mid-clean.
const trackRecentCleans = directive(class extends AsyncDirective {
  #cleanup: (() => void) | null = null;

  render() {
    return this.#toggle;
  }

  protected override disconnected(): void {
    this.#cleanup?.();
    this.#cleanup = null;
  }

  readonly #toggle = (event: ToggleEvent) => {
    this.#cleanup?.();
    this.#cleanup = null;
    if (event.newState !== "open" || !this.isConnected) return;
    const menu = event.currentTarget as HTMLElement;
    const root = menu.getRootNode();
    const update = () => placeRecentCleans(menu);
    const observer = new ResizeObserver(update);
    if (menu.parentElement) observer.observe(menu.parentElement);
    if (menu.previousElementSibling) observer.observe(menu.previousElementSibling);
    const sheet = menu.closest(".mobile-sheet");
    if (sheet) observer.observe(sheet);
    root.addEventListener("scroll", update, true);
    root.addEventListener("transitionend", update, true);
    window.addEventListener("resize", update);
    this.#cleanup = () => {
      observer.disconnect();
      root.removeEventListener("scroll", update, true);
      root.removeEventListener("transitionend", update, true);
      window.removeEventListener("resize", update);
    };
  };
});

/** Opens a clean in Activity; null reads the cleaning history again. */
type OpenLastClean = (runId: string | null) => void;

/** The most cleans one history read lists, newest first (slam_run_history_view.py). */
const LISTED_RUNS = 100;

/**
 * How the last clean ended, under the robot's status and never in its place.
 * The integration's own record can be newer than the cleaning history, so a
 * run that ended badly shows at once, before the history lists it.
 */
const renderLastClean = (state: HomeRootHost["state"], t: HomeRootHost["t"], dates: HomeRootHost["dates"], open: OpenLastClean) => {
  const { runs: read, entry } = state.resources;
  const history = read.value?.entryId === entry?.entryId ? read.value : null;
  const last = (detail: string) => `${t("v4_last_clean", "Last clean")} · ${detail}`;
  const row = (line: string, runId?: string | null) => {
    const content = html`<span>${line}</span>`;
    return runId === undefined ? html`<span class="last-clean ms-meta ms-num">${content}</span>`
      : html`<button class="last-clean ms-meta ms-num" type="button" data-launcher="last-clean"
        @click=${() => runId === null && read.problem === "runs-module-unavailable" ? reloadInto("none") : open(runId)}>${content}${icon(iconChevronRight, { directional: true })}</button>`;
  };
  const ended = (detail: string, runId: string) => row(endedCleanLine(detail, !!history?.robotHistory, t), runId);
  const loading = () => row(last(t("v4_workflow_loading", "Loading…")));
  const retry = () => row(last(t("v4_last_clean_retry", "Couldn't load. Try again")), null);
  const recorded = state.lastRun?.outcome === "running" ? null : state.lastRun;
  const listed = history?.runs.find(({ id }) => id === recorded?.runId);
  // A full list may have dropped the recorded clean for being older than everything in it.
  if (recorded && (listed ? listed.outcome === "running" : (history?.runs.length ?? 0) < LISTED_RUNS)) {
    return ended(recordedCleanLine(recorded, t), recorded.runId);
  }
  // Home reads the history by itself once the map is current; until then only a tap does. Offline, nothing was tried.
  if (!history && homeState(state) === "offline" && read.status !== "error") return undefined;
  if (read.status === "error" || (!history && read.status === "idle" && !canReadFloorResources(state))) return retry();
  if (!history) return loading();
  const run = history.runs[0];
  if (!run) return history.robotHistory ? row(last(t("v4_last_clean_none", "None yet"))) : retry();
  // Never reach past a newer clean that has no result yet. One still listed as running is read again.
  return !run.endedAt && run.outcome === "running" ? loading() : ended(lastCleanLine(run, t, dates), run.id);
};

/**
 * The robot knows its own rooms, so a map this page can't show holds back
 * only what is chosen on it.
 */
const cleansWithoutMap = (state: HomeRootHost["state"]): boolean =>
  ["map-unavailable", "map-limited"].includes(homeState(state)) && canCleanFloor(state);

/**
 * Home's status line: a live clean's progress, and while Tiptoe's quiet hours
 * are on now, when they end after a detail that takes it.
 */
export const homeStatus = (state: HomeRootHost["state"], status: StatusPresentation, t: HomeRootHost["t"], dates: HomeRootHost["dates"], open: OpenLastClean): StatusPresentation => {
  const home = state.workflow === "none" && !state.fullMap && (homeState(state) === "ready" || homeState(state) === "offline" || pausedRunEnded(state)
    || (state.activity === "returning" && !showsLiveClean(state)));
  // Nothing on this page brings back a map version the integration can't read.
  const live = state.resources.entry?.health === "unsupported" && homeState(state) === "map-unavailable" ? {
    ...status,
    title: t("v4_map_unsupported", "Map version not supported"),
    detail: t("v4_map_unsupported_status", "Start cleans in the Matic app, and check for a Matic (Unofficial) update."),
  } : withLiveProgress(state, status, t);
  // A robot in trouble says that instead of its photo trip.
  if (status.title === t("v4_photo_check_running", "Taking photos")) return { ...status, detail: t("v4_photo_check_running_detail", "Photos shows each spot.") };
  const shown = home ? { ...live, lastClean: renderLastClean(state, t, dates, open) }
    : state.workflow === "none" && !state.rechecking && cleansWithoutMap(state)
      ? { ...live, detail: t("v4_map_missing_clean", "You can still clean everything. Choosing rooms needs the map.") } : live;
  const tiptoe = tiptoeState(state);
  const end = tiptoe?.active && !tiptoe.borrowed && tiptoe.end?.value;
  return shown.quiet && end ? {
    ...shown,
    detail: [shown.detail, t("v4_tiptoe_until", "Quiet hours until {time}", { time: formatClock(end, dates?.language) })].filter(Boolean).join(" · "),
  } : shown;
};

/** Render the optional Home actions after the map's first frame. */
// Home's Clean bar, pinned shortcuts or not. The shell adopts these once the
// module loads, so they stay while optional actions reload. It wraps, never
// truncates, at 320 px and 400% zoom.
export const cleanBarStyles = css`
  ${lateShellStyles}
  /* The last clean's line is one tap across the whole status card; the grabber above still moves the sheet.
     Beside a short map the bar is already sticky, which holds that tap too. */
  :where(.now-bar:has(> .now-copy > button.last-clean)) { position: relative; }
  .last-clean { display: flex; flex: 1 0 100%; gap: var(--ms-space-1); align-items: center; justify-content: space-between; box-sizing: border-box; inline-size: 100%; margin: 0; padding: 0; border: 0; color: var(--ms-text-quiet); background: none; text-align: start; }
  button.last-clean { cursor: pointer; }
  button.last-clean::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
  button.last-clean:focus-visible { outline: none; }
  button.last-clean:focus-visible::after { outline: 2px solid var(--ms-accent); outline-offset: -2px; border-radius: var(--ms-radius-md); }
  .last-clean .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; }
  .compact .last-clean .ms-icon { display: none; }
  :where(.now-bar:has(button.last-clean)) > .now-actions { position: relative; z-index: 1; }
  .now-meter { display: block; inline-size: 100%; block-size: .35rem; margin-block-start: var(--ms-space-2); accent-color: var(--ms-accent); }

  /* A column is never narrower than "everything" in the current text size (--label), so large text
     drops a column before a word breaks. --share caps the columns when Repeat makes four buttons. */
  .clean-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(var(--label, 6.5rem), var(--share, 0px))), 1fr)); gap: var(--ms-space-2); margin: 0 0 var(--ms-space-1); }
  .clean-bar .ms-btn { min-inline-size: 0; flex-direction: column; align-items: start; justify-content: start; text-align: start; white-space: normal; overflow-wrap: anywhere; padding: var(--ms-space-2); border-radius: var(--ms-radius-md); }
  .clean-bar .ms-btn:is(.ms-btn--secondary, [aria-disabled]) { border-color: transparent; }
  .clean-bar .ms-btn--secondary:not([aria-disabled]) .ms-icon { color: var(--ms-resolved-indicator, var(--ms-accent)); }
  @container (max-width: 359px) { .clean-bar .ms-btn { padding: var(--ms-space-1); } }
  .clean-bar:has([data-repeat-clean]) { --share: calc(50% - var(--ms-space-2)); grid-auto-rows: 1fr; }
  .narrow .clean-bar:has([data-repeat-clean]) { --label: 8.25rem; }
  /* In a single column only Repeat needs the extra line for its room name.
     Leave the first action clear of the tabs even at double text size. */
  @container (max-width: 17rem) {
    .narrow .clean-bar:has([data-repeat-clean]) { grid-auto-rows: auto; --ms-control: max(44px, 2rem); }
    .narrow .now-bar:has(button.last-clean) { padding-block: min(4px, .25rem); }
  }
  /* A short sheet has room across, not below the tab rail. */
  @container (min-width: 42rem) {
    .narrow.compact .clean-bar:has([data-repeat-clean]) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  .clean-bar:has([data-repeat-clean]) .ms-btn { gap: var(--ms-space-1); }
  .clean-bar .ms-btn:only-child,
  :is(.narrow, .compact) .clean-bar:has([data-repeat-clean]) .ms-btn { min-block-size: var(--ms-control); flex-direction: row; align-items: center; gap: var(--ms-space-2); padding-block: var(--ms-space-1); }
  .clean-bar small { display: block; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
  .clean-bar [aria-disabled="true"] small { color: inherit; }
  @media (forced-colors: active) {
    .clean-bar .ms-btn:is(.ms-btn--secondary, [aria-disabled]) { border-color: ButtonBorder; }
  }
`;

// Setup has a caption. During recovery the status card already explains the problem.
const emptyMap = (setup: boolean) => html`<style>
  .map-canvas::part(missing-map) {
    background: transparent; box-shadow: none; border: 0; pointer-events: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80' viewBox='0 0 80 80' fill='none' stroke='%237b8c99' stroke-width='2.5' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M8 20 29 12 51 20 72 12V60L51 68 29 60 8 68Z M29 12V60 M51 20V68'/%3E%3Cpath d='M17 44Q22 24 36 39T63 32' stroke-dasharray='3 6'/%3E%3C/svg%3E");
    background-repeat: no-repeat; background-position: center top; min-height: 80px;
    padding: 0; font: var(--ms-t-head); color: var(--ms-text);
  }
  ${setup ? `
    .map-canvas::part(missing-map) {
      --illustration: clamp(0px, 100cqh - var(--map-sheet-offset, 0px) - 5rem, 80px);
      min-height: 0; padding-block-start: calc(var(--illustration) * 1.1);
      background-size: var(--illustration);
    }
    @media (forced-colors: active) {
      .map-canvas::part(missing-map) { background-image: none; padding: 0; }
    }` : ".map-canvas::part(map-message-text) { display: none; }"}
</style>`;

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
    const title = t("v4_recent_cleans", "Recent cleans");
    // The last clean itself can be one that can't run again; the first here is then older.
    const last = history.repeatTarget?.id === first.id;
    const label = last ? t("v4_repeat_last_clean", "Repeat last clean") : title;
    const allRooms = listFormatter(state.locale).format(first.rooms);
    const date = last ? formatRelativeDate(first.endedAt, dates, { dateStyle: "medium" }) : "";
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
        aria-label=${last ? `${label}, ${allRooms}` : label}
        aria-describedby=${disabled ? "home-repeat-description home-reason" : "home-repeat-description"}
        aria-disabled=${disabled ? "true" : nothing}
        @click=${(event: MouseEvent) => (event.currentTarget as HTMLElement).focus({ preventScroll: true })}
        @keydown=${dismiss} popovertarget=${disabled ? nothing : "recent-cleans"}>
        ${icon(iconHistory)}<span>${label}${last ? html`<small><bdi>${roomsSummary(first.rooms, t)}</bdi></small>` : nothing}</span><span class="ms-sr-only" id="home-repeat-description">${date}</span>
      </button>
      <div id="recent-cleans" @toggle=${trackRecentCleans()} @keydown=${dismiss} popover="auto" role="group" aria-label=${title}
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
          <span class="ms-row__body"><bdi>${listFormatter(state.locale).format(item.rooms)}</bdi>
            <small>${formatDateTime(item.endedAt, dates)}</small></span>
          <span class="repeat-run">${t("v4_run", "Run")}</span>
        </button>`)}
      </div>`);
  }
  const kind = homeState(state);
  if (kind === "setup") return emptyMap(true);
  const failed = liveMapFailed(state);
  const offer = mappingOffer(state, t, (id) => host.dispatchAction(id));
  if (kind === "map-unavailable" || kind === "map-limited" || kind === "locating") return html`
    <style>
      .home-actions.map-recovery { padding-block-end: var(--ms-space-2); }
    </style>
    ${kind === "map-unavailable" || (kind === "locating" && !state.fullMap) ? emptyMap(false) : nothing}
    ${cleansWithoutMap(state) ? html`<div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
      <button class="ms-btn ms-btn--primary" type="button" @click=${() => host.dispatchAction("clean-everything")}>
        ${icon(iconHome)}<span>${t("v4_clean_everything", "Clean everything")}</span></button>
    </div>` : nothing}
    ${offer ?? nothing}
    ${homeRetry(state, t, () => host.dispatchAction("recheck-status"), kind)}`;
  const { pins, status } = state.homePins;
  const waiting = (value: string) => value === "idle" || value === "loading";
  const pending = !failed && (waiting(status) || status === "ready" && pins.some((pin) =>
    pin.kind === "plan"
      ? waiting(state.resources.plans.status) && !state.resources.plans.value?.plans.some((plan) => plan.id === pin.id)
      : waiting(state.resources.areas.status) && !state.resources.areas.value?.areas.some((area) => area.id === pin.id)));
  const schedule = state.nextSchedule;
  // Only administrators see the schedules, in Plans; Activity shows the next clean to everyone.
  const schedules = state.host.administrator ? "plans" : "runs";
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
      .home-history { margin-block-start: var(--ms-space-2); }
      .home-history .ms-row { --ms-local: var(--ms-surface-card); }
      .home-history .ms-icon { color: var(--ms-text-quiet); }
    </style>
    ${kind === "problem" ? html`<span class="ms-sr-only" id="home-reason">${statusCopy(state, (key) => t(key.slice(key.lastIndexOf(".") + 1), "")).detail}</span>` : nothing}
    ${!live && failed ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing}
    ${offer ?? nothing}
    ${live && pins.length ? liveCleanReason(host) : nothing}
    ${pending ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>`
      : host.shortcuts(held)}
    ${schedule && Date.parse(schedule.startsAt) > Date.now() ? html`<div class="home-history ms-group">
      <button class="ms-row home-schedule" type="button" data-launcher=${schedules}
        @click=${host.launch(schedules, false)}>
        <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Next clean")}</strong>
          <small><bdi>${schedule.name}</bdi> · ${formatDateTime(schedule.startsAt, dates, {
            weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
          })}</small></span>
        ${icon(iconChevronRight, { directional: true })}
      </button>
    </div>` : nothing}
  `;
};
