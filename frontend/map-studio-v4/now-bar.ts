import { smartStopEnding, stopInFlight } from "./stop-phase";
import { html, nothing, type TemplateResult } from "lit";
import type { Localize, WorkspaceState } from "./contracts";
import { iconRobot } from "./icons";
import { translate } from "./localize";
import type { StatusPresentation } from "./shell-presentation";
import { canDockRobot, canPauseMotion, canResumeMotion, canStopMotion, hasStoppableWork, hostCanMove, pausedRunEnded, roomKey } from "./state";

/** What the Now bar can offer. */
export type NowActionId = "dock" | "pause" | "resume" | "stop" | "stop-now";

/** A button the Now bar shows; a disabled one keeps its place, and focus, while the robot answers. */
export interface NowAction {
  readonly id: NowActionId;
  readonly enabled: boolean;
  readonly finishLabel?: "room" | "area";
  /** Stops a trip home, not a clean. */
  readonly mild?: boolean;
}

// Only offer an immediate override while Smart Stop is finishing a target.
const finishLabel = (state: WorkspaceState): "room" | "area" | undefined => {
  const run = state.lastRun;
  const target = run?.target;
  const currentRoom = roomKey(state.currentArea);
  if (run?.outcome !== "running" || run.smartStopEnabled !== true || !target
    || (target.kind === "room" && (!currentRoom
      || (currentRoom !== roomKey(target.name) && currentRoom !== roomKey(target.id))))) return undefined;
  return target.kind;
};

const stopAction = (state: WorkspaceState): NowAction | null => {
  if (!hasStoppableWork(state)) return null;
  const enabled = canStopMotion(state);
  const label = state.smartStop ? undefined : finishLabel(state);
  return { id: state.smartStop ? "stop-now" : "stop", enabled, mild: (state.activity === "returning" || state.goingTo === "photo") && state.lastRun?.outcome !== "running",
    ...(label === undefined ? {} : { finishLabel: label }) };
};

// Pause and Resume stay in place while their own command is in flight; a Stop
// in flight or a run Home Assistant ended takes them away.
const motionAction = (state: WorkspaceState): NowAction | null => {
  // Home Assistant can wait minutes for a stopped robot whose bag is full.
  if (stopInFlight(state) && state.activity !== "problem") return null;
  if (state.activity === "cleaning" && state.smartStop === null) return { id: "pause", enabled: canPauseMotion(state) };
  if (state.activity === "paused" && !pausedRunEnded(state)) return { id: "resume", enabled: canResumeMotion(state) };
  // A saved map's status is about the map, so its bar offers no trip home.
  return state.dataMode === "live" && canDockRobot(state) ? { id: "dock", enabled: true } : null;
};

/**
 * At most two actions. Someone without access and an offline robot get none,
 * and the status says why. The integration raises Repairs for the robot, but
 * the panel can't read them yet, so a problem offers no Fix.
 */
export const selectNowActions = (state: WorkspaceState): readonly NowAction[] => {
  if (!hostCanMove(state) || smartStopEnding(state)) return [];
  return [motionAction(state), stopAction(state)].filter((action): action is NowAction => action !== null);
};

/**
 * One line of status, one optional detail and at most two buttons. The bar
 * has no live role: the shell announces a new title once through its polite
 * region, and progress is not announced.
 */
export const nowBar = (p: {
  readonly status: StatusPresentation;
  readonly actions: readonly NowAction[];
  readonly onAction: (id: NowActionId) => void;
  readonly localize: Localize | undefined;
  /** In Full map the bar floats as a pill and carries Exit beside the status it leaves. */
  readonly pillExit?: TemplateResult;
}): TemplateResult => {
  const t = (key: string, fallback: string): string => translate(p.localize, key, fallback);
  const label = (action: NowAction): string => {
    if (action.finishLabel === "room") return t("v4_action_finish_room", "Finish after this room");
    if (action.finishLabel === "area") return t("v4_action_finish_area", "Finish after this area");
    if (action.id === "dock") return t("v4_action_dock", "Send to dock");
    if (action.id === "pause") return t("v4_action_pause", "Pause");
    if (action.id === "resume") return t("v4_action_resume", "Resume");
    return action.id === "stop" ? t("v4_action_stop", "Stop") : t("v4_action_stop_now_dock", "Stop now and dock");
  };
  const detail = [p.status.detail, p.status.estimate].filter(Boolean).join(" · ");
  // A disabled button says why through the status and its detail.
  const why = detail ? "now-status now-detail" : "now-status";
  // Pause and Stop share one wrapper so they wrap as a pair: Stop never sits alone under the status.
  // A pair too wide for the bar, such as Pause and Finish after this room, wraps inside it.
  return html`<section class=${p.pillExit ? "now-bar now-pill ms-surface ms-surface--floating" : "now-bar"} aria-label=${t("v4_robot_status_and_action", "Robot status and action")}>
    ${p.status.batteryPercent != null && !p.pillExit && !p.actions.length
      ? html`<svg class="battery-ring" aria-hidden="true" viewBox="0 0 40 40" fill="none">
          <circle cx="20" cy="20" r="18.5" stroke-width="3" stroke="var(--ms-line)"/>
          <circle cx="20" cy="20" r="18.5" stroke-width="3" stroke="var(--ms-accent)" transform="rotate(-90 20 20)"
            pathLength="100" stroke-dasharray=${`${p.status.batteryPercent} 100`}/>
          <path d=${iconRobot} fill="currentColor" transform="translate(8 8)"/>
        </svg>`
      : nothing}
    <span class="now-copy">
      <span class="now-title" id="now-status">${p.status.title}</span>
      ${detail ? html`<span class="now-detail ms-meta ms-num" id="now-detail">${detail}</span>` : nothing}
      ${p.status.meter ? html`<progress class="now-meter" max="100" value=${p.status.meter.value}
        aria-label=${p.status.meter.label} aria-valuetext=${p.status.meter.text}></progress>` : nothing}
      ${p.status.lastClean ?? nothing}
    </span>
    ${p.actions.length ? html`<span class="now-actions">${p.actions.map((action) => { const { id, enabled } = action; const buttonLabel = label(action); return html`<button
      class=${!action.mild && (id === "stop" || id === "stop-now") ? "ms-btn ms-btn--primary ms-btn--danger" : "ms-btn ms-btn--secondary"}
      type="button"
      aria-label=${id === "stop" && !action.finishLabel && !action.mild ? t("v4_stop_cleaning_label", "Stop cleaning") : nothing}
      aria-disabled=${enabled ? nothing : "true"}
      aria-describedby=${enabled ? nothing : why}
      @click=${() => { if (enabled) p.onAction(id); }}
    >${buttonLabel}</button>`; })}</span>` : nothing}
    ${p.pillExit ?? nothing}
  </section>`;
};
