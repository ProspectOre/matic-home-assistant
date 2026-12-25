import { html, nothing, type TemplateResult } from "lit";
import type { DateFormat, NoticePlaceholders, RepeatCleanAction, Workflow, WorkspaceState } from "./contracts";
import { icon, iconHome, iconNewArea, iconRooms } from "./icons";
import { motionOnly, homeState, readyPlans, showsLiveClean } from "./shell-presentation";
import { canEditCoordinates, canShowLiveMap, canStartMotion, hasStoppableWork } from "./state";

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
  /** This clean's queue and its changes, while the robot cleans. */
  readonly queue: () => unknown;
  /** The optional Home chunk: with `repeat`, what sits in the Clean bar's place (Repeat, or a live clean); else the rest. */
  readonly extras: (host: HomeRootHost, repeat: boolean, held: boolean) => unknown;
  /** Whether the Clean bar's rules have loaded (or failed to), so it never changes layout under a tap. */
  readonly styled: () => boolean;
}

/** Whether Home offers Choose rooms, enabled; a reload resumes Rooms only then. */
export const homeOffersRooms = (state: WorkspaceState): boolean => homeState(state) === "ready" && readyPlans(state)?.rooms.length !== 0;

/**
 * Home's body under the Now bar and its one line: the Clean bar, then the
 * shortcuts. A held button stays in place and focusable, described by the
 * line (#home-reason, shell-presentation homeLine), which states why. While a
 * clean is under way, the clean itself takes the Clean bar's place
 * (live-clean.ts).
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
  if (kind === "setup" || (kind === "read-only" && state.dataMode !== "history" && !canShowLiveMap(state))) return nothing;
  // During recovery or a problem keep the queue, but offer no competing starts.
  if (motionOnly(state) || (kind === "problem" && hasStoppableWork(state))) return html`${host.queue()}`;
  // The clean under way, from the optional chunk, then its queue, which never
  // waits on that chunk, then the rest.
  if (showsLiveClean(state)) return state.optionalUiReady
    ? html`${host.extras(host, true, true)}${host.queue()}${host.extras(host, false, true)}` : html`${host.queue()}`;
  const held = kind !== "ready";
  const showRooms = held || readyPlans(state)?.rooms.length !== 0;
  // Clean everything, Repeat and Run start motion here, so they also wait for
  // what Rooms' Clean does, and Home's one line says it for all of them.
  const everything = held || !canStartMotion(state);
  const button = (label: string, disabled: boolean, onClick: () => void, launcher?: string) => html`<button
    class=${launcher ? "ms-btn ms-btn--secondary" : "ms-btn ms-btn--primary"} type="button" data-launcher=${launcher ?? nothing}
    aria-disabled=${disabled ? "true" : nothing} aria-describedby=${disabled ? "home-reason" : nothing}
    @click=${onClick}>${icon(launcher === "rooms" ? iconRooms : launcher ? iconNewArea : iconHome)}<span>${label}</span></button>`;
  // Saved areas come first; without any, straight to drawing.
  const areas = state.resources.areas.value?.areas.length === 0 ? "draw" : "areas";
  const areaHeld = !canStartMotion(state) || !canEditCoordinates(state);
  return html`
    ${host.styled() ? html`<div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
      ${showRooms ? button(t("v4_clean_everything", "Clean everything"), everything,
        () => { if (!everything) host.dispatchAction("clean-everything"); }) : nothing}
      ${showRooms ? button(t("v4_choose_rooms", "Choose rooms"), held, host.launch("rooms", held), "rooms") : nothing}
      ${button(t("v4_home_clean_area", "Clean an area"), areaHeld, host.launch(areas, areaHeld), areas)}
      ${state.optionalUiReady ? host.extras(host, true, everything) : nothing}
    </div>` : nothing}
    ${state.optionalUiReady ? host.extras(host, false, everything) : nothing}
  `;
};
