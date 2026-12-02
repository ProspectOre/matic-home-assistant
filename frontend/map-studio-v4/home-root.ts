import { html, nothing, type TemplateResult } from "lit";
import type { DateFormat, NoticePlaceholders, Workflow, WorkspaceIntent, WorkspaceState } from "./contracts";
import { homeRetry, liveMapFailed } from "./home-retry";
import { homeState, readyPlans } from "./shell-presentation";
import { canShowLiveMap, canStartMotion } from "./state";
import { lastCleanLine, lastFinishedRun, repeatableRun } from "./last-clean";
import { formatDateTime } from "./localize";

/** What Home's root needs from the shell; later rows add to it. */
export interface HomeRootHost {
  readonly state: WorkspaceState;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly dates: DateFormat | undefined;
  readonly dispatch: (intent: WorkspaceIntent) => void;
  readonly dispatchAction: (id: string) => void;
  /** A tap that opens `workflow` and records its launcher for focus return; inert while held. */
  readonly launch: (workflow: Workflow, held: boolean) => () => void;
  readonly openRobot: (event: Event) => void;
  /** The pinned shortcuts, drawn by the Home chunk only when there is one. */
  readonly shortcuts: (held: boolean) => unknown;
  /** Change this clean, while the robot is busy. */
  readonly queue: () => unknown;
  readonly loadRuns: () => void;
}

// Home's state decides whether the Clean bar shows: no access and an offline
// robot hide it, a busy robot or a map that isn't the robot's floor holds it.
const shown = (state: WorkspaceState): boolean => {
  switch (homeState(state)) {
    case "reconnecting":
    case "offline":
    case "administrator":
    case "setup":
    case "problem":
      return false;
    // A saved map or another floor, or the live map while it recovers.
    case "read-only":
      return state.dataMode === "history" || canShowLiveMap(state);
    default:
      return true;
  }
};

// Choose rooms is held while Home is, and when the robot has no named rooms.
const chooseHeld = (state: WorkspaceState): boolean => {
  const plans = readyPlans(state);
  return homeState(state) !== "ready" || (plans !== null && plans.rooms.length === 0);
};

/** Whether Home offers Choose rooms, enabled; a reload resumes Rooms only then. */
export const homeOffersRooms = (state: WorkspaceState): boolean => shown(state) && !chooseHeld(state);

/**
 * Home's body under the Now bar and its one line: the Clean bar, then the
 * shortcuts. A held button stays in place and focusable, described by the
 * line (#home-reason, shell-presentation homeLine), which states why.
 */
export const renderHomeRoot = (host: HomeRootHost): TemplateResult | typeof nothing => {
  const { state, t } = host;
  const kind = homeState(state);
  // The robot's name opens the switcher too; Home offers it, as nothing else here works.
  if (kind === "robot-unavailable") {
    return html`<div class="home-actions"><button class="ms-btn ms-btn--secondary" type="button" data-dialog-launcher="discardDraft"
      @click=${host.openRobot}>${t("v4_choose_robot", "Choose robot")}</button></div>`;
  }
  if (!shown(state)) return nothing;
  const held = kind !== "ready";
  const failed = liveMapFailed(state);
  const retry = failed || kind === "map-unavailable" || kind === "map-limited"
    ? homeRetry(state, t, () => host.dispatchAction("recheck-status")) : nothing;
  const pins = state.homePins.pins;
  const waiting = (status: string) => status === "idle" || status === "loading";
  // A failed map never loads the catalogs a pinned shortcut waits for.
  const pending = !failed && (waiting(state.homePins.status) || state.homePins.status === "ready" && pins.some((pin) =>
    pin.kind === "plan"
      ? waiting(state.resources.plans.status) && !state.resources.plans.value?.plans.some((plan) => plan.id === pin.id)
      : waiting(state.resources.areas.status) && !state.resources.areas.value?.areas.some((area) => area.id === pin.id)));
  const rooms = chooseHeld(state);
  const runHistory = state.resources.runs.value;
  const runs = runHistory && runHistory.entryId === state.resources.entry?.entryId ? runHistory.runs : null;
  const repeat = runs ? repeatableRun(runs) : null;
  const lastClean = runs ? lastFinishedRun(runs) : null;
  // Clean everything starts motion here, so it also waits for what Rooms' Clean does.
  const everything = rooms || !canStartMotion(state);
  const button = (label: string, disabled: boolean, onClick: () => void, launcher?: string) => html`<button
    class="ms-btn ms-btn--secondary" type="button" data-launcher=${launcher ?? nothing}
    aria-disabled=${disabled ? "true" : nothing} aria-describedby=${disabled ? "home-reason" : nothing}
    @click=${onClick}>${label}</button>`;
  return html`
    ${retry}
    ${kind === "busy" ? host.queue() : nothing}
    <div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
      ${button(t("v4_clean_everything", "Clean everything"), everything,
        () => { if (!everything) host.dispatchAction("clean-everything"); })}
      ${button(t("v4_choose_rooms", "Choose rooms"), rooms, host.launch("rooms", rooms), "rooms")}
      ${repeat ? button(t("v4_repeat_clean", "Repeat"), !canStartMotion(state),
        () => { if (canStartMotion(state)) host.dispatchAction("repeat-clean"); }) : nothing}
    </div>
    ${lastClean ? html`<button class="ms-row ms-row--card last-clean" type="button"
      aria-label=${t("v4_last_clean_accessible", "Last clean, {summary}", { summary: lastCleanLine(lastClean, (key, placeholders) => t(key, key, placeholders as NoticePlaceholders), host.dates) })}
      @click=${() => host.dispatch({ type: "open-run", runId: lastClean.id })}>
      <span><strong>${t("v4_last_clean", "Last clean")}</strong><small>${lastCleanLine(lastClean, (key, placeholders) => t(key, key, placeholders as NoticePlaceholders), host.dates)}</small></span>
    </button>` : runs === null && state.resources.runs.status !== "loading" ? html`<button class="ms-btn ms-btn--secondary"
      type="button" @click=${host.loadRuns}>${t("v4_load_last_clean", "Load cleaning history")}</button>` : nothing}
    ${pending
      ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>`
      : host.shortcuts(held)}
    ${state.nextSchedule ? html`<button class="ms-row ms-row--card home-schedule" type="button" data-launcher="runs"
      @click=${host.launch("runs", false)}>
      <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Robot schedule")}</strong>
        <small>${formatDateTime(state.nextSchedule.startsAt, host.dates)} · ${state.nextSchedule.name}</small></span>
    </button>` : nothing}
  `;
};
