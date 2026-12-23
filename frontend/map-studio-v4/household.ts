import { css, LitElement, nothing, type PropertyValues } from "lit";
import { html, unsafeStatic } from "lit/static-html.js";
import type { DateFormat, HassEntityLike, HassLike, WorkspaceIntent, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { MAP_CANVAS_TAG, PANEL_TAG } from "./element-tags";
import { cleanBarStyles } from "./home-clean-history";
import { HouseholdMapFeed, householdMapState, reduceHouseholdView, viewOf, type HouseholdView } from "./household-map";

import { icon, iconChevronDown, iconHome } from "./icons";
import { endedCleanLine, recordedCleanLine } from "./last-clean";
import { chunkStatus, LazyChunk } from "./lazy-chunk";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import "./map-canvas";
import { nowBar, selectNowActions, type NowAction, type NowActionId } from "./now-bar";
import { savedRowStyles } from "./saved-row-styles";
import { selectControls } from "./select-controls";
import { SheetController } from "./sheet-controller";
import { mapOffsets, statusCopy } from "./shell-presentation";
import { shellStyles } from "./shell-styles";
import { pausedRunEnded } from "./state";
import { ResolvedTheme } from "./theme-probe";

/** The tag panel.ts renders for a signed-in user who is not an administrator. */
const HOUSEHOLD_TAG = `${PANEL_TAG}-home`;
export const householdTag = unsafeStatic(HOUSEHOLD_TAG);
const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);

// A call Home Assistant has not answered stops holding the controls after
// this long, as the administrator view's mutation acknowledgement does.
const CALL_WAIT_MS = 20_000;

type Call = readonly [domain: string, service: string, data: Readonly<Record<string, unknown>>];

type Kind = "start" | "motion" | "stop";

/** The call in flight for one robot. A Stop replaces any other, and nothing replaces a Stop. */
interface Sent {
  readonly kind: Kind; readonly token: number;
  /** Home Assistant accepted a start the robot has not reported yet. */
  readonly answered: boolean;
}

const matic = (entity: HassEntityLike | undefined, entryId: string | null): boolean =>
  !!entryId && entity?.attributes?.matic_entry_id === entryId;

/** Whether a saved plan or a clean from here is under way, as the history sensor and `plan_running` report it. */
const underway = (state: WorkspaceState, hass: HassLike | undefined): boolean =>
  state.lastRun?.outcome === "running"
  || Object.entries(hass?.states ?? {}).some(([id, entity]) =>
    id.startsWith("sensor.") && matic(entity, state.selection.entryId) && entity.attributes?.plan_running === true);

/**
 * The state the administrator view's Now bar reads, so Pause, Resume and Stop
 * follow the same rules for this user: a call in flight is a command
 * "starting", which keeps Stop in place before the robot reports the work and
 * holds Pause and Resume. The administrator view's own fences (`command`,
 * `unconfirmedStart`) belong to its sends and are ignored.
 * A saved plan that runs while the robot sits docked between legs shows in
 * the history sensor's run or, for a plan of custom areas only, which has no
 * rooms to count, in its `plan_running`; it counts as a start under way.
 * While the robot reports cleaning or paused, that is the run itself, so
 * Pause or Resume stays on offer.
 */
const nowState = (state: WorkspaceState, hass: HassLike | undefined, sent = false): WorkspaceState => ({
  ...state,
  pageActive: true,
  dataMode: "live",
  unconfirmedStart: false,
  host: { ...state.host, administrator: true },
  command: sent || (state.activity !== "cleaning" && state.activity !== "paused" && underway(state, hass)) ? "starting" : "idle",
});

/** Whether the robot has work this user can stop. */
const householdWork = (state: WorkspaceState, hass: HassLike | undefined): boolean =>
  selectNowActions(nowState(state, hass)).some(({ id }) => id === "stop" || id === "stop-now");

/**
 * Matic Map for a Home Assistant user who is not an administrator (owner,
 * 2026-12-16): the robot's status, Stop, Pause and Resume, Clean everything
 * and the saved plans, beside the administrators' own live map (owner,
 * 2026-12-22), to look at and follow. Its controls read only Home Assistant
 * states this user already receives and act only through Home Assistant
 * actions, so Home Assistant's own permissions decide what goes through. It
 * never calls the integration's administrator views, so photos, the camera,
 * editing, saved maps, diagnostics and robot settings are not shown at all.
 */
class MaticHousehold extends LitElement {
  static override properties = {
    hass: { attribute: false },
    state: { attribute: false },
    drawer: { attribute: false },
    scheme: { attribute: false },
    dates: { attribute: false },
    _sent: { state: true },
    _notices: { state: true },
    _helpOpen: { state: true },
  };

  static override styles = [shellStyles, controls, selectControls, listStyles, savedRowStyles, cleanBarStyles, css`
.panel-heading:has(> .ms-sr-only:only-child) { margin-block-end: 0; }
.notice { margin-block-end: var(--ms-space-3); padding: var(--ms-space-2) var(--ms-space-3); }
#household-reason { margin: 0 0 var(--ms-space-2); }
.household-note { margin-block: var(--ms-space-4) 0; }
`];

  hass?: HassLike;
  state?: WorkspaceState;
  drawer = false;
  /** The colour scheme the panel picked, so the colours below follow a change. */
  scheme = "";
  readonly #theme = new ResolvedTheme(this);
  protected _sent: ReadonlyMap<string, Sent> = new Map();
  protected _notices: ReadonlyMap<string, Kind | "limited"> = new Map();
  protected _helpOpen = false;
  dates?: DateFormat;
  #helpLauncher: HTMLElement | null = null;
  readonly #feed = new HouseholdMapFeed(() => this.hass, () => this.requestUpdate());
  /** What this user chose for the map, once they have; until then the panel's saved choice. */
  #view: HouseholdView | null = null;
  /** The state the map shows. */
  #shown: WorkspaceState | null = null;
  readonly #help = new LazyChunk(this, async () => {
    const help = await import("./map-help");
    help.watchHelpDismissal(this, () => this._helpOpen, () => this.#helpLauncher, () => this.#closeHelp(false));
    return help;
  });
  readonly #sheet = new SheetController(this, {
    state: () => this.state!,
    helpOpen: () => false,
    helpReturnsFull: () => false,
    announce: () => undefined,
    focusPanel: () => this.renderRoot.querySelector<HTMLElement>("#workspace-title")?.focus({ preventScroll: true }),
  });
  /** Each robot's wait for Home Assistant's answer. */
  readonly #waits = new Map<string, ReturnType<typeof setTimeout>>();
  #token = 0;

  readonly #t = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    translate(this.hass?.localize, key, fallback, placeholders);

  override connectedCallback(): void {
    super.connectedCallback();
    this.#feed.connect();
    this.#sheet.connect();
  }

  override disconnectedCallback(): void {
    this.#feed.disconnect();
    this.#sheet.disconnect();
    for (const wait of this.#waits.values()) clearTimeout(wait);
    this.#waits.clear();
    this._sent = new Map();
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.get("scheme") !== undefined) this.#theme.resolve();
    this.#sheet.afterRender();
  }

  protected override willUpdate(): void {
    this.#sheet.captureFocus();
    const state = this.state;
    if (!state) return;
    const entryId = state.selection.entryId;
    const working = householdWork(state, this.hass);
    // An accepted start settles once the robot reports the work.
    if (entryId && this._sent.get(entryId)?.answered && working) this.#settled(entryId);
    this.#feed.follow(this.#mapOffered(entryId) ? entryId : null, working || state.activity === "problem");
    this.#shown = householdMapState(state, this.#feed, this.#view, this.#shown, underway(state, this.hass));
    // Following can end on its own, when the robot changes floors.
    if (this.#view) this.#view = viewOf(this.#shown);
  }

  #settled(entryId: string): void {
    clearTimeout(this.#waits.get(entryId));
    this.#waits.delete(entryId);
    this._sent = new Map([...this._sent].filter(([id]) => id !== entryId));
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
  #sentFor(entryId: string | null): Sent | undefined {
    return entryId ? this._sent.get(entryId) : undefined;
  }

  /**
   * Send one call for `entryId`'s robot. Each robot has its own call in
   * flight, wait and notice. A Stop replaces a start, Pause or Resume in
   * flight; only the newest call's result is shown, on the robot it was sent to. An accepted start holds new
   * starts until that robot reports it. A call still unanswered after
   * CALL_WAIT_MS stops holding the controls and says it is unconfirmed.
   */
  #call(entryId: string, vacuum: string, [domain, service, data]: Call, kind: Kind): void {
    const hass = this.hass;
    const current = this.#sentFor(entryId);
    if ((current && (kind !== "stop" || current.kind === "stop")) || typeof hass?.callService !== "function") return;
    const token = ++this.#token;
    clearTimeout(this.#waits.get(entryId));
    this._sent = new Map(this._sent).set(entryId, { kind, token, answered: false });
    if (this._notices.has(entryId)) this._notices = new Map([...this._notices].filter(([id]) => id !== entryId));
    const settle = (failed: boolean, error?: unknown) => {
      const sent = this._sent.get(entryId);
      if (sent?.token !== token) return;
      // Accepted, but not reported yet: the start stays held until the robot reports it or the wait ends.
      if (!failed && kind === "start" && !sent.answered && !(this.state?.selection.entryId === entryId && householdWork(this.state, this.hass))) {
        this._sent = new Map(this._sent).set(entryId, { ...sent, answered: true });
        return;
      }
      this.#settled(entryId);
      if (failed && !sent.answered) this._notices = new Map(this._notices).set(entryId,
        (error as { translation_key?: string } | undefined)?.translation_key === "daily_room_limit_reached" ? "limited" : kind);
    };
    this.#waits.set(entryId, setTimeout(() => settle(true), CALL_WAIT_MS));
    void hass.callService(domain, service, data, { entity_id: vacuum }).then(() => settle(false), (error: unknown) => settle(true, error));
  }

  /** The Now bar's actions. While a Stop is in flight only Stop stays, held in place. */
  #actions(state: WorkspaceState): readonly NowAction[] {
    const sent = this.#sentFor(state.selection.entryId);
    const actions = selectNowActions(nowState(state, this.hass, !!sent));
    return sent?.kind === "stop"
      ? actions.filter(({ id }) => id === "stop" || id === "stop-now").map((action) => ({ ...action, enabled: false })) : actions;
  }

  #nowCall(id: NowActionId, state: WorkspaceState): Call {
    if (id === "dock") return ["vacuum", "return_to_base", {}];
    if (id === "pause") return ["vacuum", "pause", {}];
    if (id === "resume") return ["vacuum", "send_command", { command: "resume" }];
    if (id === "stop-now" && state.smartStop) return ["matic_robot", "stop_intelligent_cleaning", { stop_now: true, expected_run_id: state.smartStop.runId }];
    return ["matic_robot", "stop_intelligent_cleaning", { include_unmanaged: true }];
  }

  /** The live map goes to whoever may see the robot's Map camera, so without that camera there is none to ask for. */
  #mapOffered(entryId: string | null): boolean {
    const camera = this.#entity("camera.", (entity) => matic(entity, entryId) && entity.attributes?.source === "local_room_map")?.[1];
    return !!camera && camera.state !== "unavailable";
  }

  readonly #mapIntent = (event: Event): void => {
    const intent = (event as CustomEvent<WorkspaceIntent>).detail;
    // One press can ask for two things, such as 2D and its colors, before the next render.
    const view = this.#shown && reduceHouseholdView({ ...this.#shown, ...this.#view }, intent);
    // The panel remembers how this user likes the map; the rest is of no use to it.
    if (!view || intent.type === "set-camera" || intent.type === "set-follow-mode") event.stopPropagation();
    if (!view) return;
    this.#view = view;
    this.requestUpdate();
  };

  readonly #mapHelp = (event: Event): void => {
    if (this._helpOpen) return this.#closeHelp(true);
    this.#helpLauncher = event.composedPath()[0] as HTMLElement;
    this.#help.request();
    this._helpOpen = true;
  };

  #closeHelp(restoreFocus: boolean): void {
    this._helpOpen = false;
    if (restoreFocus) this.#helpLauncher?.focus();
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
    const shown = this.#shown ?? state;
    // The status is the robot's, which this user reads from Home Assistant with or without a map.
    const run = state.lastRun;
    const ended = run && run.outcome !== "running" && (state.activity === "idle" || state.activity === "docked" || pausedRunEnded(state));
    const status = {
      ...statusCopy({
        ...state,
        coherence: "current",
        dataMode: "live",
        comparisonActive: false,
        // Between the parts of a plan the robot reports docked; the status says the run goes on.
      }, this.hass?.localize, undefined, underway(state, this.hass)),
      // The cleaning history is an administrator's, so this names only a clean from here that ended badly.
      ...(ended ? { lastClean: html`<span class="last-clean ms-meta ms-num">${endedCleanLine(recordedCleanLine(run, t), false, t)}</span>` } : {}),
    };
    const now = nowBar({
      status,
      actions: vacuum ? this.#actions(state) : [],
      localize: this.hass?.localize,
      onAction: (id) => {
        if (vacuum && entryId) this.#call(entryId, vacuum, this.#nowCall(id, state), id === "stop" || id === "stop-now" ? "stop" : "motion");
      },
    });
    const unanswered = entryId ? this._notices.get(entryId) : undefined;
    const idle = state.activity === "idle" || state.activity === "docked";
    const ready = !!vacuum && state.host.connected && state.host.robotConnected && idle && !householdWork(state, this.hass);
    const reason = !vacuum || !state.host.connected || !state.host.robotConnected || ready ? ""
      : state.activity === "paused" ? t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
        : t("v4_home_busy_detail", "You can start a new clean when it's done.");
    const held = !ready || !!this.#sentFor(entryId);
    const start = (call: Call) => () => { if (!held && vacuum && entryId) this.#call(entryId, vacuum, call, "start"); };
    const describedBy = held && reason ? "household-reason" : nothing;
    const plans = vacuum ? this.#plans(vacuum) : [];
    const narrow = this.#sheet.narrow ?? state.narrowHint;
    const compact = this.#sheet.compact;
    const fullSheet = narrow && this.#sheet.detent === "full";
    const [sheetOffset] = mapOffsets(false, narrow, false, this.#sheet.offset);
    const reload = () => window.location.reload();
    const help = !this._helpOpen ? null : this.#help.value
      ? this.#help.value.renderMapHelp({ state: shown, coarse: window.matchMedia("(any-pointer: coarse)").matches, t, close: () => this.#closeHelp(true) })
      : chunkStatus(this.#help.status, this.hass?.localize, reload);
    return html`
      <div class=${`root ${narrow ? "narrow" : "wide"}${compact ? " compact" : ""}`}>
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
          <main class="workspace" style=${sheetOffset}>
            <div class="canvas">
              <${mapCanvasTag}
                class="map-canvas"
                style=${sheetOffset}
                @matic-workspace-intent=${this.#mapIntent}
                @matic-map-help=${this.#mapHelp}
                @matic-pose-motion=${(event: Event) => this.#feed.requestMotion(event)}
                .state=${shown}
                .scheme=${this.scheme}
                .localize=${this.hass?.localize}
                .dates=${this.dates}
                .retry=${reload}
                .narrow=${narrow}
                ?data-short=${compact && fullSheet}
                ?data-sheet-full=${fullSheet}
                .optionsSheet=${this.#sheet}
                .help=${help}
              >${fullSheet ? html`<button class="sheet-scrim" slot="scrim" data-map-control type="button"
                  aria-label=${t("v4_collapse_sheet", "Collapse panel")} @click=${() => this.#sheet.setDetent("peek")}></button>` : nothing}
              </${mapCanvasTag}>
            </div>
            <aside
              class=${narrow ? "inspector mobile-sheet" : "inspector"}
              data-detent=${narrow ? this.#sheet.detent : nothing}
              data-workflow="none"
              aria-label=${t("v4_map_workspace", "Cleaning panel")}
            >
              ${narrow ? html`<div class="sheet-grip"
                @pointerdown=${this.#sheet.gripDown} @pointermove=${this.#sheet.gripMove}
                @pointerup=${this.#sheet.gripUp} @pointercancel=${this.#sheet.gripUp}>
                <span class="sheet-handle" role="presentation"></span>
                ${now}
                ${([1, -1] as const).map((step) => html`<button class="skip-link ms-btn ms-btn--primary" type="button"
                  aria-controls="sheet-panel" ?disabled=${this.#sheet.detent === (step < 0 ? "peek" : "full")}
                  @click=${() => this.#sheet.step(step)}>${step < 0 ? t("v4_show_less", "Collapse panel") : t("v4_show_more", "Expand panel")}</button>`)}
              </div>` : now}
              <section class=${narrow ? "sheet-panel" : "workflow"} id="sheet-panel"
                @pointerdown=${narrow ? this.#sheet.bodyDown : nothing} @pointermove=${narrow ? this.#sheet.bodyMove : nothing}
                @pointerup=${narrow ? this.#sheet.bodyUp : nothing} @pointercancel=${narrow ? this.#sheet.bodyUp : nothing}>
                <div class="panel-top"><div class="panel-heading">
                  <h2 id="workspace-title" class="ms-sr-only" tabindex="-1">${t("v4_space_home", "Home")}</h2>
                </div></div>
                <div class=${narrow ? "sheet-body" : "workflow-body"} role="region" aria-labelledby="workspace-title">
                  ${unanswered === "limited" ? html`<p class="notice" data-tone="info" role="status">${t("v4_plan_all_limited", "Daily limit reached · Resets at midnight")}</p>`
                    : unanswered ? html`<p class="notice" data-tone="error" role="alert">${unanswered === "stop"
                    ? t("v4_notice_stop_unconfirmed", "Check whether the robot stopped.")
                    : t("v4_notice_action_unconfirmed", "Command unconfirmed. Check the robot before sending another.")}</p>` : nothing}
                  ${reason ? html`<p class="ms-meta" id="household-reason">${reason}</p>` : nothing}
                  ${vacuum ? html`<div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
                    <button class="ms-btn ms-btn--primary" type="button" aria-disabled=${held ? "true" : nothing} aria-describedby=${describedBy}
                      @click=${start(["matic_robot", "clean_room_sequence", { all_rooms: true, use_room_schedule: true }])}>${icon(iconHome)}<span>${t("v4_clean_everything", "Clean everything")}</span></button>
                  </div>
                  ${plans.length ? html`<h3 class="ms-section-heading">${t("v4_shortcuts_heading", "Shortcuts")}</h3>
                    <ul class="ms-group">${plans.map((name) => html`<li class="saved-row">
                      <span class="ms-row ms-row__body"><span class="ms-row__title"><bdi>${name}</bdi></span></span>
                      <button class="ms-btn saved-row__run" type="button" aria-label=${t("v4_shortcut_run", "Run {name}", { name })}
                        aria-disabled=${held ? "true" : nothing} aria-describedby=${describedBy}
                        @click=${start(["matic_robot", "run_selected_plan", { plan: name }])}>${t("v4_run", "Run")}</button>
                    </li>`)}</ul>` : nothing}` : nothing}
                  ${this.#feed.closed ? html`<p class="ms-meta household-note" role="status">${t("v4_household_map_unavailable", "Home Assistant can't show the map right now. If this lasts, ask a Home Assistant administrator to check the robot's Map camera.")}</p>` : nothing}
                  <p class="ms-meta household-note">${t("v4_household_note", "Ask a Home Assistant administrator to change plans, photos or robot settings.")}</p>
                </div>
              </section>
            </aside>
          </main>
        </div>
      </div>`;
  }
}

if (!customElements.get(HOUSEHOLD_TAG)) customElements.define(HOUSEHOLD_TAG, MaticHousehold);
