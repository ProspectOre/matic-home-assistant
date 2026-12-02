import { html, nothing, type TemplateResult } from "lit";
import type { DateFormat, NoticePlaceholders, Workflow, WorkspaceIntent, WorkspaceState } from "./contracts";
import { liveMapFailed } from "./home-map-status";
import { homeState, readyPlans } from "./shell-presentation";
import { canShowLiveMap, canStartMotion } from "./state";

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
  const showRetry = failed || kind === "map-unavailable" || kind === "map-limited";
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
  const loadHistory = runs === null && state.resources.runs.status !== "loading";
  const showExtras = runs !== null || showRetry || state.nextSchedule !== null || loadHistory || pending;
  if (showExtras) void import("./home-clean-history");
  const extras = showExtras ? {
    runs: runs ?? [],
    dates: host.dates,
    t,
    repeatDisabled: !canStartMotion(state),
    schedule: state.nextSchedule,
    retryState: showRetry ? state : undefined,
    recheck: () => host.dispatchAction("recheck-status"),
    openSchedule: host.launch("runs", false),
    loadHistory,
    pending,
  } : null;
  // Clean everything starts motion here, so it also waits for what Rooms' Clean does.
  const everything = rooms || !canStartMotion(state);
  const button = (label: string, disabled: boolean, onClick: () => void, launcher?: string) => html`<button
    class="ms-btn ms-btn--secondary" type="button" data-launcher=${launcher ?? nothing}
    aria-disabled=${disabled ? "true" : nothing} aria-describedby=${disabled ? "home-reason" : nothing}
    @click=${onClick}>${label}</button>`;
  return html`
    ${kind === "busy" ? host.queue() : nothing}
    <div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
      ${button(t("v4_clean_everything", "Clean everything"), everything,
        () => { if (!everything) host.dispatchAction("clean-everything"); })}
      ${button(t("v4_choose_rooms", "Choose rooms"), rooms, host.launch("rooms", rooms), "rooms")}
    </div>
    ${extras ? html`<matic-home-clean-history .model=${extras}></matic-home-clean-history>` : nothing}
    ${pending ? nothing : host.shortcuts(held)}
  `;
};
