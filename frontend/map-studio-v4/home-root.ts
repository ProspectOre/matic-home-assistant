import { html, nothing, type TemplateResult } from "lit";
import type { DateFormat, NoticePlaceholders, RepeatCleanAction, Workflow, WorkspaceState } from "./contracts";
import { icon, iconHome, iconNewArea, iconRooms } from "./icons";
import { homeState, readyPlans } from "./shell-presentation";
import { canEditCoordinates, canShowLiveMap, canStartMotion } from "./state";

/** What Home's root needs from the shell; later rows add to it. */
export interface HomeRootHost {
  readonly state: WorkspaceState;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly dates: DateFormat | undefined;
  readonly dispatchAction: (id: string | RepeatCleanAction) => void;
  /** A tap that opens `workflow` and records its launcher for focus return; inert while held. */
  readonly launch: (workflow: Workflow, held: boolean) => () => void;
  readonly openRobot: (event: Event) => void;
  /** The pinned shortcuts, drawn by the Home chunk only when there is one. */
  readonly shortcuts: (held: boolean) => unknown;
  /** Change this clean, while the robot is busy. */
  readonly queue: () => unknown;
  readonly extras: (host: HomeRootHost, repeat: boolean, held: boolean) => unknown;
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

/** Whether Home offers Choose rooms, enabled; a reload resumes Rooms only then. */
export const homeOffersRooms = (state: WorkspaceState): boolean => homeState(state) === "ready" && readyPlans(state)?.rooms.length !== 0;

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
  if (kind === "map-unavailable" || kind === "map-limited" || kind === "locating") {
    return state.optionalUiReady ? html`${host.extras(host, false, true)}` : nothing;
  }
  if (!shown(state)) return nothing;
  // During recovery keep the live queue, but offer no competing starts.
  if (state.unconfirmedStart && state.command === "failed" && !state.notice?.key.startsWith("v4_repeat_")) return html`${host.queue()}`;
  const held = kind !== "ready";
  const showRooms = held || readyPlans(state)?.rooms.length !== 0;
  // Clean everything starts motion here, so it also waits for what Rooms' Clean does.
  const everything = held || !canStartMotion(state);
  const button = (label: string, disabled: boolean, onClick: () => void, launcher?: string) => html`<button
    class=${launcher ? "ms-btn ms-btn--secondary" : "ms-btn ms-btn--primary"} type="button" data-launcher=${launcher ?? nothing}
    aria-disabled=${disabled ? "true" : nothing} aria-describedby=${disabled ? "home-reason" : nothing}
    @click=${onClick}>${icon(launcher === "rooms" ? iconRooms : launcher ? iconNewArea : iconHome)}<span>${label}</span></button>`;
  const areaHeld = !canStartMotion(state) || !canEditCoordinates(state);
  return html`
    ${kind === "busy" ? host.queue() : nothing}
    <div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
      ${showRooms ? button(t("v4_clean_everything", "Clean everything"), everything,
        () => { if (!everything) host.dispatchAction("clean-everything"); }) : nothing}
      ${showRooms ? button(t("v4_choose_rooms", "Choose rooms"), held, host.launch("rooms", held), "rooms") : nothing}
      ${button(t("v4_home_clean_area", "Clean an area"), areaHeld, host.launch("draw", areaHeld), "draw")}
      ${state.optionalUiReady ? host.extras(host, true, held) : nothing}
    </div>
    ${state.optionalUiReady ? host.extras(host, false, held) : nothing}
  `;
};
