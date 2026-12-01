import { html } from "lit";
import { ROBOT_SETTINGS_TAG } from "./element-tags";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { SpaceView } from "./space-view";

// Robot settings' chunk, opened from any space (spaces.ts spaceOf).
export * from "./space-shell";

/** Robot settings: for now the map's diagnostics, which load as they open. */
export class MaticRobotSettingsV4 extends SpaceView {
  readonly #diagnostics = new LazyChunk(this, () => import("./diagnostics-panel"));

  protected override render() {
    this.#diagnostics.request();
    if (this.#diagnostics.status !== "ready") return chunkStatus(this.#diagnostics.status, this.localize, this.retry);
    return html`<matic-map-diagnostics-v4
      .state=${this.state}
      .localize=${this.localize}
      .disabled=${this.state.command !== "idle" && this.state.command !== "failed"}
    ></matic-map-diagnostics-v4>`;
  }
}

if (!customElements.get(ROBOT_SETTINGS_TAG)) {
  customElements.define(ROBOT_SETTINGS_TAG, MaticRobotSettingsV4);
}
