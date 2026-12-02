import { html, nothing } from "lit";
import { ROBOT_SETTINGS_TAG } from "./element-tags";
import { icon, iconDiagnostics } from "./icons";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { SpaceView } from "./space-view";
import { isSelectedRobotUnavailable } from "./state";
import { MapOptions } from "./map-options";
import type { MaticMapCanvasV4 } from "./map-canvas";

// Robot settings' chunk, opened from the robot's name in the app bar and
// belonging to the space it was opened from (spaces.ts spaceOf).
export * from "./space-shell";

/**
 * Robot settings: the robot switcher, when there is a robot to switch to,
 * and Map diagnostics, the one entry to the map's support details, which
 * load as the row opens.
 */
export class MaticRobotSettingsV4 extends SpaceView {
  static override properties = {
    ...SpaceView.properties,
    _diagnostics: { state: true },
    mapCanvas: { attribute: false },
  };

  _diagnostics = false;
  mapCanvas: MaticMapCanvasV4 | null = null;
  readonly #diagnostics = new LazyChunk(this, () => import("./diagnostics-panel"));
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
      .disabled=${this.state.command !== "idle" && this.state.command !== "failed"}
    ></matic-map-diagnostics-v4>`;
  }

  protected override render() {
    const open = this._diagnostics;
    return html`<div class="stack">
      ${this.#robots()}
      ${this.#mapOptions.render({ state: this.state, t: this.tr, intent: this.emit })}
      <div class="ms-group">
        <button class="ms-row" type="button" aria-expanded=${String(open)} @click=${() => { this._diagnostics = !open; }}>
          <span class="ms-row__lead">${icon(iconDiagnostics)}</span>
          <span class="ms-row__body"><strong>${this.t("v4_map_diagnostics", "Map diagnostics")}</strong><small>${this.t("v4_diagnostics_quick_detail", "Check the map and copy details for support.")}</small></span>
        </button>
      </div>
      ${open ? this.#details() : nothing}
    </div>`;
  }
}

if (!customElements.get(ROBOT_SETTINGS_TAG)) {
  customElements.define(ROBOT_SETTINGS_TAG, MaticRobotSettingsV4);
}
