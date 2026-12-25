import { css, html, nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { ARCHIVE_WORKSPACE_TAG, ROBOT_SETTINGS_TAG } from "./element-tags";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { SpaceView } from "./space-view";
import { isSelectedRobotUnavailable } from "./state";
import { robotDetails } from "./robot-details";
import { cleaningDefaults } from "./cleaning-defaults";
import { settingValue } from "./robot-setting-values";
import { settingSwitch } from "./setting-switch";
import { waterFlowSetting } from "./water-flow-setting";
import { tiptoeControl } from "./tiptoe-control";
import { MapOptions } from "./map-options";
import "./robot-names";
import "./robot-options";
import "./robot-schedules";
import type { MaticMapCanvasV4 } from "./map-canvas";

// Robot settings' chunk, opened from the gear in the app bar and
// belonging to the space it was opened from (spaces.ts spaceOf).
export * from "./space-shell";

const archiveWorkspaceTag = unsafeStatic(ARCHIVE_WORKSPACE_TAG);
// Input that means the person has taken over the scroll position.
const REVEAL_STOPPERS = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

const heading = (title: string) => html`<h3 class="ms-section-heading">${title}</h3>`;

/**
 * Robot settings: the robot switcher, when there is a robot to switch to,
 * the robot's own settings (Double-pass mopping, Mopping water flow,
 * Pet-waste avoidance, Tiptoe, Child lock), the bag and firmware, the robot's
 * Schedules, which open a page of their own (robot-schedules.ts), the names the robot keeps (robot-names.ts), the integration's
 * own options (robot-options.ts), and Map details,
 * the one entry to the map's support information, which load as the row opens.
 */
export class MaticRobotSettingsV4 extends SpaceView {
  static override properties = {
    ...SpaceView.properties,
    _diagnostics: { state: true },
    _mapsStorage: { state: true },
    mapCanvas: { attribute: false },
  };

  static override styles = [...SpaceView.styles, css`
.ms-row__trail.warning { color: var(--ms-warning); }
/* Schedules opens a page of its own over the settings, which keep their place. */
:host([settings-page]) .stack > :not(matic-robot-schedules-v4) { display: none; }
.water-flow { flex: none; inline-size: 6.5rem; }
.defaults { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3) var(--ms-space-4); }
/* While a change saves, a second one would be dropped, so the lists don't open. */
select[aria-disabled] { opacity: .55; pointer-events: none; }
.defaults-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: var(--ms-space-2) var(--ms-space-3); }
.tiptoe-times { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: var(--ms-space-2) var(--ms-space-3); padding: var(--ms-space-2) var(--ms-space-4) var(--ms-space-3); }
.tiptoe-times > small { grid-column: 1 / -1; }
.tiptoe > .notice { margin: 0 var(--ms-space-4) var(--ms-space-3); }
`];

  _diagnostics = false;
  _mapsStorage = false;
  mapCanvas: MaticMapCanvasV4 | null = null;
  readonly #diagnostics = new LazyChunk(this, () => import("./diagnostics-panel"));
  readonly #archive = new LazyChunk(this, () => import("./archive-workspace"));
  readonly #mapOptions: MapOptions;

  constructor() {
    super();
    this.#mapOptions = new MapOptions(this, () => this.mapCanvas);
  }

  #robots() {
    const { robots, selection } = this.state;
    const unavailable = isSelectedRobotUnavailable(this.state);
    if (robots.length < 2 && !unavailable) return nothing;
    return html`<div class="ms-field"><label for="robot-choice">${this.t("v4_robot", "Robot")}</label>
      <select class="ms-select" id="robot-choice" name="matic-robot" .value=${selection.entryId ?? ""}
        @change=${(event: Event) => this.emit({ type: "select-entry", entryId: (event.currentTarget as HTMLSelectElement).value })}
      >${unavailable ? html`<option value=${selection.entryId ?? ""} selected disabled>${this.t("v4_selected_robot_unavailable", "Selected robot unavailable")}</option>` : nothing}${robots.map((robot) => html`
        <option value=${robot.entryId} ?selected=${robot.entryId === selection.entryId}>${robot.label}</option>`)}</select>
    </div>`;
  }

  #details() {
    this.#diagnostics.request();
    if (this.#diagnostics.status !== "ready") return chunkStatus(this.#diagnostics.status, this.localize, this.retry);
    return html`<matic-map-diagnostics-v4
      .state=${this.state}
      .localize=${this.localize}
    ></matic-map-diagnostics-v4>`;
  }

  #options() {
    const { host, selection } = this.state;
    if (!this.backend || !selection.entryId || !host.administrator || isSelectedRobotUnavailable(this.state)) return nothing;
    const reveal = (event: CustomEvent<HTMLElement>) => this.#reveal(event.detail);
    return html`<matic-robot-names-v4 .backend=${this.backend} .entryId=${selection.entryId}
      .connected=${host.connected} .localize=${this.localize} @reveal=${reveal}></matic-robot-names-v4>
    <matic-robot-options-v4 .backend=${this.backend} .entryId=${selection.entryId}
      .connected=${host.connected} .localize=${this.localize}
      @reveal=${reveal}></matic-robot-options-v4>`;
  }

  #schedules() {
    const { host, robotDetails: details, selection } = this.state;
    if (!selection.entryId) return nothing;
    return html`<matic-robot-schedules-v4 .backend=${this.backend} .entryId=${selection.entryId}
      .connected=${host.connected} .robotConnected=${host.robotConnected} .calendar=${details.schedules?.[0] ?? null} .next=${this.state.nextSchedule}
      .localize=${this.localize} .dates=${this.dates} .defaults=${{
        mode: settingValue(this.state, "cleaning_mode")?.value ?? "vacuum", coverage: settingValue(this.state, "coverage_setting")?.value ?? "standard" }}
      @settings-page=${(event: CustomEvent<boolean>) => { this.#stopReveal(); this.toggleAttribute("settings-page", event.detail); }}></matic-robot-schedules-v4>`;
  }

  #storage() {
    if (!this.state.host.administrator) return nothing;
    const open = this._mapsStorage;
    if (!open) return nothing;
    if (!this.state.host.connected) return html`<p class="ms-meta" role="status">${this.t("v4_archive_reconnect", "Reconnect Home Assistant to manage saved maps.")}</p>`;
    if (!this.backend || !this.state.owner || !this.state.selection.entryId || !this.state.pageActive) {
      return html`<p class="ms-meta" role="status">${this.t("v4_archive_settings_missing", "Map history settings are unavailable for this robot.")}</p>`;
    }
    this.#archive.request();
    if (this.#archive.status !== "ready") return chunkStatus(this.#archive.status, this.localize, this.retry);
    return staticHtml`<${archiveWorkspaceTag} .state=${this.state} .backend=${this.backend}
      .localize=${this.localize} .dates=${this.dates} .emit=${this.emit}
      .detailId=""></${archiveWorkspaceTag}>`;
  }

  // The robot's settings come first, so a section opened below them would
  // start under the fold on a phone: its row moves to the top of the view,
  // and stays there while the section's chunk and data load and it grows,
  // until the person scrolls, types, taps or the section closes. A tap inside
  // the section, such as opening Technical details, places its own content.
  #revealing: { readonly observer: ResizeObserver; readonly stop: () => void } | null = null;

  #reveal(row: HTMLElement): void {
    this.#stopReveal();
    const section = row.parentElement;
    if (!section) return;
    const observer = new ResizeObserver(() => section.scrollIntoView({ block: "start" }));
    const stop = () => this.#stopReveal();
    this.#revealing = { observer, stop };
    for (const type of REVEAL_STOPPERS) window.addEventListener(type, stop, { capture: true, passive: true });
    observer.observe(section);
  }

  #stopReveal(): void {
    if (!this.#revealing) return;
    const { observer, stop } = this.#revealing;
    this.#revealing = null;
    observer.disconnect();
    for (const type of REVEAL_STOPPERS) window.removeEventListener(type, stop, { capture: true });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#stopReveal();
  }

  // Access or the robot can go while the Schedules page is open.
  protected override updated(): void {
    if (!this.renderRoot.querySelector("matic-robot-schedules-v4")) this.removeAttribute("settings-page");
  }

  protected override render() {
    const open = this._diagnostics;
    return html`<div class="stack">
      ${this.#robots()}
      ${this.state.host.administrator && this.state.host.robotCount && !isSelectedRobotUnavailable(this.state)
        ? html`${heading(this.t("v4_settings_cleaning", "Cleaning"))}
          ${cleaningDefaults(this.tr, this.state)}
          <div class="ms-group settings-group">${settingSwitch(this.tr, this.state, {
            key: "deep_mop", label: this.t("v4_deep_mop", "Double-pass mopping"), scope: this.t("v4_deep_mop_scope", "Mop each area twice on every run."),
          })}
          ${waterFlowSetting(this.tr, this.state)}
          ${settingSwitch(this.tr, this.state, {
            key: "pet_waste_avoidance", label: this.t("v4_pet_waste", "Pet-waste avoidance"), scope: this.t("v4_pet_waste_scope", "The robot steers around pet waste."),
          })}</div>
          ${this.#schedules()}
          ${tiptoeControl(this.tr, this.state, this.state.locale)}
          ${heading(this.t("v4_robot", "Robot"))}
          ${robotDetails(this.tr, this.state)}` : nothing}
      ${this.#options()}
      ${heading(this.t("v4_settings_map", "Map"))}
      <div class="ms-group settings-group">
        ${this.#mapOptions.render({ state: this.state, t: this.tr, intent: this.emit })}
        ${this.state.host.administrator ? html`<div>
          <button class="ms-row" type="button" aria-expanded=${String(this._mapsStorage)}
            @click=${(event: Event) => { this._mapsStorage = !this._mapsStorage; if (this._mapsStorage) this.#reveal(event.currentTarget as HTMLElement); else this.#stopReveal(); }}>
            <span class="ms-row__body"><span>${this.t("v4_archive_title", "Map history")}</span>
              ${this._mapsStorage ? nothing : html`<small>${this.t("v4_archive_settings_detail", "Choose whether to save map changes.")}</small>`}</span>
            <span class="ms-row__trail">${icon(this._mapsStorage ? iconChevronUp : iconChevronDown)}</span>
          </button>
          ${this.#storage()}
        </div>` : nothing}
        <div>
          <button class="ms-row" type="button" aria-expanded=${String(open)} @click=${(event: Event) => { this._diagnostics = !open; if (open) this.#stopReveal(); else this.#reveal(event.currentTarget as HTMLElement); }}>
            <span class="ms-row__body"><span>${this.t("v4_map_details", "Map details")}</span>${open ? nothing : html`<small>${this.t("v4_diagnostics_quick_detail", "Map status and support")}</small>`}</span>
            <span class="ms-row__trail">${icon(open ? iconChevronUp : iconChevronDown)}</span>
          </button>
          ${open ? this.#details() : nothing}
        </div>
      </div>
    </div>`;
  }
}

if (!customElements.get(ROBOT_SETTINGS_TAG)) {
  customElements.define(ROBOT_SETTINGS_TAG, MaticRobotSettingsV4);
}
