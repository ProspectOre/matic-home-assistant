import { css, html, LitElement, nothing, type PropertyValues } from "lit";
import type { HassEntityLike, HassLike, WorkspaceIntent, WorkspaceNotice, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { PANEL_TAG } from "./element-tags";

/** The tag panel.ts renders for a signed-in user who is not an administrator. */
const HOUSEHOLD_TAG = `${PANEL_TAG}-home`;
import { icon, iconChevronDown, iconHome } from "./icons";
import { translate } from "./localize";
import { nowBar, type NowAction, type NowActionId } from "./now-bar";
import { STOP_UNCONFIRMED, unconfirmed } from "./robot-motion-controller";
import { statusCopy } from "./shell-presentation";
import { shellStyles } from "./shell-styles";
import { hasStoppableWork, pausedRunEnded } from "./state";
import { smartStopEnding, stopInFlight } from "./stop-phase";

// While the robot is out, the room map is read again this often so its
// position stays current; Home Assistant's own camera cards do the same.
const MAP_REFRESH_MS = 10_000;
// A call Home Assistant has not answered stops holding the controls after
// this long, as the administrator view's mutation acknowledgement does.
const CALL_WAIT_MS = 20_000;

type Call = readonly [domain: string, service: string, data: Readonly<Record<string, unknown>>];

/** The call in flight for one robot. A newer call, such as Stop after a start, replaces it. */
interface Sent {
  readonly entryId: string; readonly motion: boolean; readonly token: number;
  /** Home Assistant accepted a start the robot has not reported yet. */
  readonly answered: boolean;
}

/**
 * Work this user can stop. The administrator view's command fences
 * (`command`, `unconfirmedStart`) belong to its own sends, and a saved plan
 * that runs while the robot sits docked between legs shows only in the
 * history sensor's run, because runner locks are an administrator read.
 */
const householdWork = (state: WorkspaceState): boolean =>
  hasStoppableWork({ ...state, command: "idle", unconfirmedStart: false }) || state.lastRun?.outcome === "running";

const matic = (entity: HassEntityLike | undefined, entryId: string | null): boolean =>
  !!entryId && entity?.attributes?.matic_entry_id === entryId;

/**
 * Matic Map for a Home Assistant user who is not an administrator (owner,
 * 2026-12-16): the robot's status, Stop, Pause and Resume, Clean everything,
 * the saved plans and the room map. It reads only Home Assistant states this
 * user already receives and acts only through Home Assistant actions, so Home
 * Assistant's own permissions decide what goes through. It never calls the
 * integration's administrator views, so photos, the camera, editing, saved
 * maps, diagnostics and robot settings are not shown at all.
 */
class MaticHousehold extends LitElement {
  static override properties = {
    hass: { attribute: false },
    state: { attribute: false },
    drawer: { attribute: false },
    _sent: { state: true },
    _notice: { state: true },
    _frame: { state: true },
  };

  static override styles = [shellStyles, controls, css`
.workspace { overflow: auto; }
.canvas { display: grid; place-items: center; padding: var(--ms-space-3); }
.canvas img { display: block; max-inline-size: 100%; max-block-size: 100%; object-fit: contain; border-radius: var(--ms-radius-md); }
.canvas p { max-inline-size: 24rem; text-align: center; }
.inspector { gap: var(--ms-space-3); padding-block-end: var(--ms-space-4); }
.inspector > :not(.now-bar) { margin-inline: var(--ms-space-4); }
.inspector h2 { margin: 0; font: var(--ms-t-head); }
.household-actions { display: grid; gap: var(--ms-space-2); }
.household-actions .ms-btn { justify-content: start; white-space: normal; overflow-wrap: anywhere; text-align: start; }
.notice { padding: var(--ms-space-2) var(--ms-space-3); }
.narrow .workspace { grid-template-rows: auto auto; }
.narrow .canvas { block-size: min(60vh, 32rem); }
.narrow .inspector { border-inline-start: 0; border-block-start: 1px solid var(--ms-line); }
`];

  hass?: HassLike;
  state?: WorkspaceState;
  drawer = false;
  protected _sent: Sent | null = null;
  protected _notice: { readonly entryId: string; readonly notice: WorkspaceNotice } | null = null;
  protected _frame = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #token = 0;

  readonly #t = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    translate(this.hass?.localize, key, fallback, placeholders);

  override connectedCallback(): void {
    super.connectedCallback();
    this.#timer = setInterval(() => {
      const state = this.state;
      if (document.visibilityState === "visible" && state && (householdWork(state) || state.activity === "problem")) this._frame += 1;
    }, MAP_REFRESH_MS);
  }

  override disconnectedCallback(): void {
    clearInterval(this.#timer);
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    // Read the map once more when work ends, so it shows where the robot stopped.
    const before = changed.get("state") as WorkspaceState | undefined;
    if (before && this.state && before.selection.entryId === this.state.selection.entryId
      && householdWork(before) && !householdWork(this.state)) this._frame += 1;
    // An accepted start settles once the robot reports the work.
    if (this._sent?.answered && this.state && this._sent.entryId === this.state.selection.entryId
      && householdWork(this.state)) this._sent = null;
  }

  #entity(prefix: string, test: (entity: HassEntityLike) => boolean): [string, HassEntityLike] | undefined {
    return Object.entries(this.hass?.states ?? {}).find(([id, entity]) => id.startsWith(prefix) && test(entity));
  }

  /** The enabled saved plans, as the robot's Default cleaning plan select lists them. */
  #plans(vacuum: string): readonly string[] {
    const device = this.hass?.entities?.[vacuum]?.device_id;
    const select = device ? Object.entries(this.hass?.entities ?? {}).find(([id, entry]) =>
      id.startsWith("select.") && entry.device_id === device && entry.platform === "matic_robot"
      && entry.translation_key === "saved_cleaning_plan")?.[0] : undefined;
    const options = select ? this.hass?.states?.[select]?.attributes?.options : undefined;
    return Array.isArray(options) ? options.filter((name): name is string => typeof name === "string" && name.length > 0) : [];
  }

  /** This robot's call in flight, if any. */
  #sentFor(entryId: string | null): Sent | null {
    return this._sent && this._sent.entryId === entryId ? this._sent : null;
  }

  /**
   * Pause and Stop, or Resume and Stop, as the Now bar offers them. Stop is
   * offered as soon as a start is sent, before the robot reports it, and
   * each is held only while a Pause, Resume or Stop is sent.
   */
  #actions(state: WorkspaceState): readonly NowAction[] {
    if (!state.host.connected || !state.host.robotConnected || smartStopEnding(state)) return [];
    const sent = this.#sentFor(state.selection.entryId);
    const enabled = !sent?.motion;
    const motion: NowAction | null = stopInFlight(state) ? null
      : state.activity === "cleaning" && state.smartStop === null ? { id: "pause", enabled }
        : state.activity === "paused" && !pausedRunEnded(state) ? { id: "resume", enabled } : null;
    // A start or a Stop in flight keeps Stop in place before the robot reports work.
    const stop: NowAction | null = householdWork(state) || sent
      ? { id: state.smartStop ? "stop-now" : "stop", enabled } : null;
    return [motion, stop].filter((action): action is NowAction => action !== null);
  }

  /**
   * Send one call for `entryId`'s robot. A Pause, Resume or Stop replaces a
   * start in flight, and only the newest call's result is shown, on the
   * robot it was sent to. An accepted start holds new starts until the robot
   * reports it. A call still unanswered after CALL_WAIT_MS stops holding the
   * controls and says it is unconfirmed.
   */
  #call(entryId: string, vacuum: string, [domain, service, data]: Call, motion: boolean, stopping: boolean): void {
    const hass = this.hass;
    const current = this.#sentFor(entryId);
    if ((current && (current.motion || !motion)) || typeof hass?.callService !== "function") return;
    const token = ++this.#token;
    this._sent = { entryId, motion, token, answered: false };
    if (this._notice?.entryId === entryId) this._notice = null;
    const settle = (failed: boolean) => {
      const sent = this._sent;
      if (sent?.token !== token) return;
      if (!failed && !motion && !sent.answered && this.state?.selection.entryId === entryId && !householdWork(this.state)) {
        this._sent = { ...sent, answered: true };
        return;
      }
      clearTimeout(timer);
      this._sent = null;
      if (failed && !sent.answered) this._notice = { entryId, notice: stopping ? STOP_UNCONFIRMED : unconfirmed };
    };
    const timer = setTimeout(() => settle(true), CALL_WAIT_MS);
    void hass.callService(domain, service, data, { entity_id: vacuum }).then(() => settle(false), () => settle(true));
  }

  #nowCall(id: NowActionId, state: WorkspaceState): Call {
    if (id === "pause") return ["vacuum", "pause", {}];
    if (id === "resume") return ["vacuum", "send_command", { command: "resume" }];
    if (id === "stop-now" && state.smartStop) return ["matic_robot", "stop_intelligent_cleaning", { stop_now: true, expected_run_id: state.smartStop.runId }];
    return ["matic_robot", "stop_intelligent_cleaning", { include_unmanaged: true }];
  }

  #map(entryId: string | null) {
    // Only the room map: the 3D photo map can show the inside of the home.
    const camera = this.#entity("camera.", (entity) => matic(entity, entryId) && entity.attributes?.source === "local_room_map")?.[1];
    const picture = camera && camera.state !== "unavailable" ? camera.attributes?.entity_picture : undefined;
    return typeof picture === "string" && picture.startsWith("/api/camera_proxy/")
      ? html`<img src=${`${picture}&width=1024&height=1024&time=${this._frame}`}
          alt=${this.#t("v4_household_map_alt", "Room map with the robot's position")}>`
      : html`<p class="ms-meta" role="status">${this.#t("v4_household_map_unavailable", "Home Assistant can't show the room map right now. If this lasts, ask a Home Assistant administrator to check the robot's Map camera.")}</p>`;
  }

  #emit(intent: WorkspaceIntent): void {
    this.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: intent, bubbles: true, composed: true }));
  }

  protected override render() {
    const state = this.state;
    if (!state) return nothing;
    const t = this.#t;
    const title = t("map_studio_title", "Matic Map");
    const openDrawer = this.drawer ? t("v4_open_navigation", "Open Home Assistant sidebar") : null;
    const entryId = state.selection.entryId;
    const vacuum = this.#entity("vacuum.", (entity) => matic(entity, entryId))?.[0];
    // Status reads as on the live map: the room camera stands in for it here.
    const status = statusCopy({ ...state, coherence: "current", dataMode: "live", comparisonActive: false }, this.hass?.localize);
    const now = nowBar({
      status,
      actions: vacuum ? this.#actions(state) : [],
      localize: this.hass?.localize,
      onAction: (id) => {
        if (vacuum && entryId) this.#call(entryId, vacuum, this.#nowCall(id, state), true, id === "stop" || id === "stop-now");
      },
      onOpen: null,
    });
    const idle = state.activity === "idle" || state.activity === "docked";
    const ready = !!vacuum && state.host.connected && state.host.robotConnected && idle && !householdWork(state);
    const reason = !vacuum || !state.host.connected || !state.host.robotConnected || ready ? ""
      : state.activity === "paused" ? t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
        : t("v4_home_busy_detail", "You can start a new clean when it's done.");
    const held = !ready || !!this.#sentFor(entryId);
    const start = (call: Call) => () => { if (!held && vacuum && entryId) this.#call(entryId, vacuum, call, false, false); };
    const button = (label: string, call: Call, primary = false) => html`<button
      class=${primary ? "ms-btn ms-btn--primary" : "ms-btn ms-btn--secondary"} type="button"
      aria-disabled=${held ? "true" : nothing} aria-describedby=${held && reason ? "household-reason" : nothing}
      @click=${start(call)}>${primary ? icon(iconHome) : nothing}<span>${label}</span></button>`;
    const plans = vacuum ? this.#plans(vacuum) : [];
    return html`
      <div class=${`root ${state.narrowHint ? "narrow" : "wide"}`}>
        <div class="app">
          <header class="app-bar">
            <h1 class="title" aria-label=${title}>${openDrawer ? html`<button
              type="button" class="ms-btn" aria-label="${title} · ${openDrawer}" title=${openDrawer}
              @click=${() => this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }))}
            ><span>${title}</span>${icon(iconChevronDown)}</button>` : title}</h1>
            ${state.robots.length > 1 ? html`<select class="ms-select" aria-label=${t("v4_robot", "Robot")} name="matic-robot"
              style="inline-size:auto;max-inline-size:12rem" .value=${entryId ?? ""}
              @change=${(event: Event) => this.#emit({ type: "select-entry", entryId: (event.currentTarget as HTMLSelectElement).value })}
            >${state.robots.map((robot) => html`<option value=${robot.entryId} ?selected=${robot.entryId === entryId}>${robot.label}</option>`)}</select>` : nothing}
          </header>
          <main class="workspace">
            <section class="canvas" aria-label=${t("v4_household_map_heading", "Room map")}>${this.#map(entryId)}</section>
            <section class="inspector" aria-label=${t("v4_space_home", "Home")}>
              ${now}
              ${this._notice?.entryId === entryId ? html`<p class="notice" data-tone="error" role="alert">${t(this._notice.notice.key, this._notice.notice.fallback)}</p>` : nothing}
              ${vacuum ? html`<div class="household-actions" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
                ${button(t("v4_clean_everything", "Clean everything"), ["vacuum", "start", {}], true)}
              </div>
              ${reason ? html`<p class="ms-meta" id="household-reason">${reason}</p>` : nothing}
              ${plans.length ? html`<h2>${t("v4_shortcuts_heading", "Shortcuts")}</h2>
                <div class="household-actions">${plans.map((name) =>
                  button(t("v4_shortcut_run", "Run {name}", { name }), ["matic_robot", "run_selected_plan", { plan: name }]))}</div>` : nothing}` : nothing}
              <p class="ms-meta">${t("v4_household_note", "Ask a Home Assistant administrator to change plans, photos or robot settings.")}</p>
            </section>
          </main>
        </div>
      </div>`;
  }
}

if (!customElements.get(HOUSEHOLD_TAG)) customElements.define(HOUSEHOLD_TAG, MaticHousehold);
