import { html, nothing, type TemplateResult } from "lit";
import { AsyncDirective, directive } from "lit/async-directive.js";
import type { WorkspaceState } from "./contracts";
import { liveMapFailed } from "./home-map-status";
import { icon, iconNoticeInfo } from "./icons";
import { messageText } from "./message-text";
import { canStartMapping } from "./state";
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

/** The map work a robot waits for where it stands: a floor it doesn't know, or one it never finished mapping. */
export const mappingOffer = (state: WorkspaceState, t: Text, act: (id: "start_mapping" | "find_on_map", event: Event) => void): TemplateResult | null => {
  const unknown = state.mapping === "new_area";
  if (!state.host.administrator || (!unknown && state.mapping !== "unmapped")) return null;
  const held = !canStartMapping(state);
  const button = (id: "start_mapping" | "find_on_map", kind: string, label: string) => html`<button
    class="ms-btn ${kind} ms-btn--block" type="button" aria-disabled=${held ? "true" : nothing}
    @click=${(event: Event) => { if (!held) act(id, event); }}>${label}</button>`;
  return html`<div class="map-offer home-actions" role="group" aria-label=${t("v4_settings_map", "Map")}>
    <p class="notice">${icon(iconNoticeInfo)}<span class="notice-text">${unknown
      ? t("v4_map_new_area", "The robot doesn't recognize this floor. Map it if it's new. If you mapped it before, let the robot find its place.")
      : t("v4_map_unmapped", "This floor isn't fully mapped yet. Open the doors and pick up cords and small things first.")}</span></p>
    ${button("start_mapping", "ms-btn--primary", unknown ? t("v4_map_this_floor", "Map this floor") : t("v4_start_mapping", "Start mapping"))}
    ${unknown ? button("find_on_map", "ms-btn--secondary", t("v4_find_on_map", "Find its place")) : nothing}
  </div>`;
};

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
      ${mode === "locating" && unmapped(state) ? noMapYet(t) : nothing}
      ${button}</div>`;
    return mode === "locating" ? delayedCheck(robotScope(state), view) : view;
  }
  return liveMapFailed(state)
    ? html`<div class="problem notice home-actions" role="alert"><p>${t("v4_map_load_failed", "Home Assistant couldn't load the map.")}</p>${button}</div>`
    : html`<div class="home-actions">${button}</div>`;
};
