import { html, nothing, type ReactiveControllerHost } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconChevronDown } from "./icons";
import { iconChevronUp, iconDone } from "./workflow-icons";
import { MenuController } from "./menu-controller";
import { MapZoom } from "./map-zoom";

type Host = ReactiveControllerHost & HTMLElement & { readonly renderRoot: ParentNode };

type MapOptionsContext = {
  state: WorkspaceState;
  t: (key: string, fallback: string) => string;
  intent: (intent: WorkspaceIntent) => void;
};

/**
 * Robot settings' Map display menu, with the detail choice and Map zoom. The
 * robot settings chunk loads it only when that page opens. A detail row keeps the menu open so
 * the change shows on the map behind it; an action row closes it.
 */
export class MapOptions {
  readonly menu: MenuController;
  readonly #zoom: MapZoom;

  constructor(host: Host, getCanvas?: () => import("./map-canvas").MaticMapCanvasV4 | null) {
    this.menu = new MenuController(host, ".map-details", ".map-details-button", true);
    this.#zoom = new MapZoom(host, this.menu, getCanvas);
  }

  get popupRole(): "menu" | "dialog" {
    return this.#zoom.open && this.menu.open ? "dialog" : "menu";
  }

  toggle(): void {
    this.#zoom.open = false;
    this.menu.toggle();
  }

  render({ state, t, intent }: MapOptionsContext) {
    const choices = [
      ["auto", t("map_quality_auto", "Auto detail"), t("v4_detail_auto", "Adapts to your device")],
      ["efficient", t("map_quality_efficient", "Efficient"), t("v4_detail_efficient", "Less detail for smoother movement")],
      ["balanced", t("map_quality_balanced", "Balanced"), t("v4_detail_balanced", "Balances detail and speed")],
      ["maximum", t("map_quality_maximum", "Maximum"), t("v4_detail_maximum", "Draws every point and may run slower")],
    ] as const;
    const current = choices.find(([quality]) => quality === state.quality)?.[1];
    return html`<div class="map-details" @keydown=${this.menu.keydown} @focusout=${this.menu.focusout}>
      <style>
    .map-details .overflow-menu { display:grid; min-inline-size:0; inline-size:100%; padding:var(--ms-space-2); }
    @media (max-height: 479px) {
      .map-details .overflow-menu { max-block-size:calc(40dvh - var(--ms-space-2)); overflow-y:auto; }
    }
    .map-details .map-details-button { inline-size:100%; }
    .overflow-menu [role="group"] { display:grid; gap:var(--ms-space-1); }
    .overflow-menu .ms-row { justify-content:space-between; gap:var(--ms-space-2); text-align:start; }
    .overflow-menu .ms-row__body { white-space:normal; overflow-wrap:anywhere; }
    .overflow-menu .ms-row__body small { font:var(--ms-t-meta); }
    .overflow-menu [role="menuitem"] { border-block-start:1px solid var(--ms-line); margin-block-start:var(--ms-space-2); }
      </style>
      <button class="map-details-button ms-row" type="button" aria-haspopup=${this.popupRole} aria-expanded=${String(this.menu.open)} aria-controls="map-details" aria-labelledby="display-title" aria-describedby="display-quality" @click=${() => this.toggle()}>
        <span class="ms-row__body"><span id="display-title">${t("v4_map_display", "Map display")}</span>
          <small id="display-quality">${current}</small></span>
        <span class="ms-row__trail">${icon(this.menu.open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${this.menu.open ? this.#zoom.open ? this.#zoom.render(t) : html`<div id="map-details" class="overflow-menu" role="menu" tabindex="0" aria-label=${t("v4_map_display", "Map display")}>
        <div role="group" aria-label=${t("map_quality_label", "Map detail")}>
          ${choices.map(([quality, label, hint]) => html`
            <button class="ms-row ms-row--menu" type="button" role="menuitemradio" tabindex="-1"
              aria-checked=${String(state.quality === quality)} data-selected=${state.quality === quality ? "true" : nothing}
              aria-label=${label} aria-describedby=${"hint-" + quality}
              @click=${() => intent({ type: "set-quality", quality })}>
              <span class="ms-row__body">${label}<small id=${"hint-" + quality}>${hint}</small></span>
              ${state.quality === quality ? icon(iconDone) : nothing}
            </button>`)}
        </div>
        ${this.#zoom.available() ? html`<button class="ms-row ms-row--menu" type="button" role="menuitem" tabindex="-1" aria-haspopup="dialog" @click=${() => this.#zoom.show()}>${t("v4_map_zoom", "Map zoom")}</button>` : nothing}
      </div>` : nothing}
    </div>`;
  }
}
