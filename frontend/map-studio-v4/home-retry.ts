import { html, nothing, type TemplateResult } from "lit";
import { AsyncDirective, directive } from "lit/async-directive.js";
import type { WorkspaceState } from "./contracts";
import { liveMapFailed } from "./home-map-status";
import { icon, iconNoticeInfo } from "./icons";
import { messageText } from "./message-text";
export { liveMapFailed } from "./home-map-status";

// Do not restart the delay on every pose or catalog update. Only reveal a
// manual check if automatic verification has not settled for this robot.
export const delayedCheck = directive(class extends AsyncDirective {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #scope = "";
  #ready = false;
  #latest!: TemplateResult;
  #waiting: TemplateResult | typeof nothing = nothing;

  render(scope: string, view: TemplateResult, waiting: TemplateResult | typeof nothing = nothing) {
    if (scope !== this.#scope) {
      this.#reset();
      this.#scope = scope;
    }
    this.#latest = view;
    this.#waiting = waiting;
    if (this.#ready) return view;
    if (this.isConnected && this.#timer === undefined) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.#ready = true;
        this.setValue(this.#latest);
      }, 8000);
    }
    return waiting;
  }

  #reset() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#ready = false;
  }

  protected override disconnected() { this.#reset(); }

  protected override reconnected() {
    this.setValue(this.render(this.#scope, this.#latest, this.#waiting));
  }
});

type Text = (key: string, fallback: string) => string;

export const robotScope = (state: WorkspaceState): string => JSON.stringify([state.owner?.userKey, state.selection.entryId]);

/** The robot reports no map at all, as before it first explores. */
export const unmapped = (state: WorkspaceState): boolean => state.resources.entry?.mapBlockReason === "floor_plan_unavailable";

export const noMapYet = (t: Text): TemplateResult =>
  html`<p class="notice">${icon(iconNoticeInfo)}<span class="notice-text">${messageText(t("v4_map_none_yet", "No map from the robot yet. With a new robot, map your home in the Matic app first."))}</span></p>`;

/** Check the current map without issuing a cleaning command. */
export const homeRetry = (
  state: WorkspaceState,
  t: Text,
  recheck: () => void,
  mode?: "map-unavailable" | "map-limited" | "locating",
) => {
  const label = state.rechecking && (mode === "map-unavailable" || mode === "locating")
    ? t("v4_locating_rechecking", "Checking again")
    : mode === "map-limited" || mode === "locating" ? t("v4_check_map_again", "Check map again") : t("v4_retry", "Try again");
  const button = html`
    <button class="ms-btn ms-btn--secondary ms-btn--block" type="button"
      aria-disabled=${state.rechecking ? "true" : nothing}
      @click=${() => { if (!state.rechecking) recheck(); }}
    >${label}</button>`;
  if (mode) {
    const view = html`<div class="home-actions map-recovery">
<<<<<<< HEAD
      ${mode === "locating" && unmapped(state) ? noMapYet(t) : nothing}
=======
      ${unmapped ? html`<p class="notice">${icon(iconNoticeInfo)}<span class="notice-text">${messageText(t("v4_map_none_yet", "No map from the robot yet. With a new robot, map your home in the Matic app first."))}</span></p>` : nothing}
>>>>>>> origin/release/0.6
      ${button}</div>`;
    return mode === "locating" ? delayedCheck(robotScope(state), view) : view;
  }
  return liveMapFailed(state)
    ? html`<div class="problem notice home-actions" role="alert"><p>${t("v4_map_load_failed", "Home Assistant couldn't load the map.")}</p>${button}</div>`
    : html`<div class="home-actions">${button}</div>`;
};
