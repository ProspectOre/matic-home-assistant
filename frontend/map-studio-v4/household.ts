import { css, LitElement, nothing, type PropertyValues } from "lit";
import { html, unsafeStatic } from "lit/static-html.js";
import type { DateFormat, HassLike, WorkspaceIntent, WorkspaceState } from "./contracts";
import { MAP_CANVAS_TAG, PANEL_TAG } from "./element-tags";
import { householdControlStyles, HouseholdControls, householdWork, underway } from "./household-controls";
import { HouseholdMapFeed, householdMapState, reduceHouseholdView, viewOf, type HouseholdView } from "./household-map";
import { icon, iconChevronDown } from "./icons";
import { chunkStatus, LazyChunk } from "./lazy-chunk";
import { translate } from "./localize";
import "./map-canvas";
import { SheetController } from "./sheet-controller";
import { mapOffsets } from "./shell-presentation";
import { shellStyles } from "./shell-styles";
import { ResolvedTheme } from "./theme-probe";

/** The tag panel.ts renders for a signed-in user who is not an administrator. */
const HOUSEHOLD_TAG = `${PANEL_TAG}-home`;
export const householdTag = unsafeStatic(HOUSEHOLD_TAG);
const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);

/**
 * Matic Map for a Home Assistant user who is not an administrator (owner,
 * 2026-12-16): the robot's status, Stop, Pause and Resume, Clean everything
 * and the saved plans, beside the administrators' own live map (owner,
 * 2026-12-22), to look at and follow. The controls are household-controls.ts's.
 * It never calls the integration's administrator views, so photos, the camera,
 * editing, saved maps, diagnostics and robot settings are not shown at all.
 */
class MaticHousehold extends LitElement {
  static override properties = {
    hass: { attribute: false },
    state: { attribute: false },
    drawer: { attribute: false },
    scheme: { attribute: false },
    dates: { attribute: false },
    _helpOpen: { state: true },
  };

  static override styles = [shellStyles, householdControlStyles, css`
.panel-heading:has(> .ms-sr-only:only-child) { margin-block-end: 0; }
.household-note { margin-block: var(--ms-space-4) 0; }
`];

  hass?: HassLike;
  state?: WorkspaceState;
  drawer = false;
  /** The colour scheme the panel picked, so the colours below follow a change. */
  scheme = "";
  readonly #theme = new ResolvedTheme(this);
  protected _helpOpen = false;
  dates?: DateFormat;
  #helpLauncher: HTMLElement | null = null;
  readonly #controls = new HouseholdControls(this, () => this.hass, () => this.state);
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

  readonly #t = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    translate(this.hass?.localize, key, fallback, placeholders);

  override connectedCallback(): void {
    super.connectedCallback();
    this.#feed.connect();
    this.#sheet.connect();
  }

  override disconnectedCallback(): void {
    this.#feed.disconnect();
    this.#view = this.#shown = null;
    this.#sheet.disconnect();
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
    const offered = this.#controls.mapOffered(entryId);
    if (this.#feed.follow(offered ? entryId : null, working || state.activity === "problem")) {
      this.#view = this.#shown = null;
    }
    this.#shown = householdMapState(state, this.#feed, this.#view, this.#shown, underway(state, this.hass));
    // Following can end on its own, when the robot changes floors.
    if (this.#view) this.#view = viewOf(this.#shown);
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
    const controls = this.#controls.view(state);
    const shown = this.#shown ?? state;
    const plans = controls.vacuum ? this.#controls.plans(controls.vacuum) : [];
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
                ${controls.now}
                ${([1, -1] as const).map((step) => html`<button class="skip-link ms-btn ms-btn--primary" type="button"
                  aria-controls="sheet-panel" ?disabled=${this.#sheet.detent === (step < 0 ? "peek" : "full")}
                  @click=${() => this.#sheet.step(step)}>${step < 0 ? t("v4_show_less", "Collapse panel") : t("v4_show_more", "Expand panel")}</button>`)}
              </div>` : controls.now}
              <section class=${narrow ? "sheet-panel" : "workflow"} id="sheet-panel"
                @pointerdown=${narrow ? this.#sheet.bodyDown : nothing} @pointermove=${narrow ? this.#sheet.bodyMove : nothing}
                @pointerup=${narrow ? this.#sheet.bodyUp : nothing} @pointercancel=${narrow ? this.#sheet.bodyUp : nothing}>
                <div class="panel-top"><div class="panel-heading">
                  <h2 id="workspace-title" class="ms-sr-only" tabindex="-1">${t("v4_space_home", "Home")}</h2>
                </div></div>
                <div class=${narrow ? "sheet-body" : "workflow-body"} role="region" aria-labelledby="workspace-title">
                  ${controls.notice}
                  ${controls.reason ? html`<p class="ms-meta" id="household-reason">${controls.reason}</p>` : nothing}
                  ${controls.vacuum ? html`${controls.cleanEverything}
                  ${plans.length ? html`<h3 class="ms-section-heading">${t("v4_shortcuts_heading", "Shortcuts")}</h3>${controls.planRows(plans)}` : nothing}` : nothing}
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
