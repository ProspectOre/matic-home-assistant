import { css, html, nothing, type PropertyValues, type ReactiveElement } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { ARCHIVE_WORKSPACE_TAG, ROBOT_SETTINGS_TAG } from "./element-tags";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { SpaceView } from "./space-view";
import { isSelectedRobotUnavailable } from "./state";
import { robotDetails } from "./robot-details";
import { settingSwitch } from "./setting-switch";
import { tiptoeControl } from "./tiptoe-control";
import { MapOptions } from "./map-options";
import type { MaticMapCanvasV4 } from "./map-canvas";

// Robot settings' chunk, opened from the gear in the app bar and
// belonging to the space it was opened from (spaces.ts spaceOf).
export * from "./space-shell";

const archiveWorkspaceTag = unsafeStatic(ARCHIVE_WORKSPACE_TAG);

/**
 * Robot settings: the robot switcher, when there is a robot to switch to,
 * the robot's own settings (Double-pass mopping, Tiptoe, Child lock), the
 * bag, firmware and Matic app schedules, and Map details,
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
.tiptoe-times { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: var(--ms-space-2) var(--ms-space-3); padding: 0 var(--ms-space-4) var(--ms-space-3); }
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
  // start under the fold on a phone: its row moves to the top of the view
  // once its chunk has loaded and rendered, when the view can scroll that far.
  #revealing: { readonly section: HTMLElement; readonly chunk: LazyChunk<unknown> } | null = null;

  #reveal(event: Event, chunk: LazyChunk<unknown>): void {
    const section = (event.currentTarget as HTMLElement).parentElement;
    this.#revealing = section && { section, chunk };
  }

  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    if (!this.#revealing) return;
    const { section, chunk } = this.#revealing;
    const reveal = () => section.scrollIntoView({ block: "start" });
    reveal();
    if (chunk.status === "loading") return;
    this.#revealing = null;
    void (section.lastElementChild as Partial<ReactiveElement> | null)?.updateComplete?.then(reveal);
  }

  protected override render() {
    const open = this._diagnostics;
    return html`<div class="stack">
      ${this.#robots()}
      ${this.state.host.administrator && this.state.host.robotCount && !isSelectedRobotUnavailable(this.state)
        ? html`<div class="ms-group settings-group">${settingSwitch(this.tr, this.state, {
            key: "deep_mop", label: this.t("v4_deep_mop", "Double-pass mopping"), scope: this.t("v4_deep_mop_scope", "Mop each area twice on every run."),
          })}</div>
          ${tiptoeControl(this.tr, this.state, this.state.locale)}
          ${robotDetails(this.tr, this.state)}` : nothing}
      <div class="ms-group settings-group">
        ${this.#mapOptions.render({ state: this.state, t: this.tr, intent: this.emit })}
        ${this.state.host.administrator ? html`<div>
          <button class="ms-row" type="button" aria-expanded=${String(this._mapsStorage)}
            @click=${(event: Event) => { this._mapsStorage = !this._mapsStorage; if (this._mapsStorage) this.#reveal(event, this.#archive); }}>
            <span class="ms-row__body"><strong>${this.t("v4_archive_title", "Map history")}</strong>
              ${this._mapsStorage ? nothing : html`<small>${this.t("v4_archive_settings_detail", "Choose whether to save map changes.")}</small>`}</span>
            <span class="ms-row__trail">${icon(this._mapsStorage ? iconChevronUp : iconChevronDown)}</span>
          </button>
          ${this.#storage()}
        </div>` : nothing}
        <div>
          <button class="ms-row" type="button" aria-expanded=${String(open)} @click=${(event: Event) => { this._diagnostics = !open; if (!open) this.#reveal(event, this.#diagnostics); }}>
            <span class="ms-row__body"><strong>${this.t("v4_map_details", "Map details")}</strong>${open ? nothing : html`<small>${this.t("v4_diagnostics_quick_detail", "Map status and support")}</small>`}</span>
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
