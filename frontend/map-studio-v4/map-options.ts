import { html, nothing, type ReactiveControllerHost } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconChevronDown, iconChevronUp, iconDone } from "./icons";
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
    this.menu = new MenuController(host, ".map-details", ".map-details-button");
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
    const radio = (checked: boolean, label: string, select: () => void) => html`
      <button class="ms-row ms-row--menu" type="button" role="menuitemradio" aria-checked=${String(checked)} data-selected=${checked ? "true" : nothing} tabindex="-1" @click=${select}><span>${label}</span>${checked ? icon(iconDone) : nothing}</button>
    `;
    const choices = [
      ["auto", t("map_quality_auto", "Auto detail")],
      ["efficient", t("map_quality_efficient", "Efficient")],
      ["balanced", t("map_quality_balanced", "Balanced")],
      ["maximum", t("map_quality_maximum", "Maximum")],
    ] as const;
    const current = choices.find(([quality]) => quality === state.quality)?.[1];
    return html`<div class="map-details" @keydown=${this.menu.keydown} @focusout=${this.menu.focusout}>
      <style>
    .overflow-menu {
      position: absolute;
      inset-block-start: calc(100% + var(--ms-space-1));
      inset-inline-start: 0;
      z-index: 18;
      display: grid;
      gap: var(--ms-space-1);
      min-inline-size: 14rem;
      max-inline-size: calc(100vw - 2rem);
      max-block-size: calc(100dvh - 5rem - var(--ms-safe-top, 0px) - var(--ms-safe-bottom, 0px));
      overflow-y: auto;
      padding: var(--ms-space-1);
    }
    @media (max-height: 479px) {
      .map-details .overflow-menu { position: static; min-inline-size: 0; inline-size: 100%; max-block-size: calc(40dvh - var(--ms-space-2)); }
    }
    .map-details { position: relative; }
    .map-details .map-details-button { inline-size: 100%; }
    .overflow-menu .ms-row { justify-content: flex-start; }
    .overflow-menu [role="group"] { display: grid; gap: var(--ms-space-1); }
    .overflow-menu [role="group"] + * { border-block-start: 1px solid var(--ms-line); padding-block-start: var(--ms-space-1); }
    .menu-heading { margin: 0; padding: var(--ms-space-2) var(--ms-space-3) var(--ms-space-1); color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }

      </style>
      <button class="map-details-button ms-row" type="button" aria-haspopup=${this.popupRole} aria-expanded=${String(this.menu.open)} aria-controls="map-details" aria-labelledby="display-title" aria-describedby="display-quality" @click=${() => this.toggle()}>
        <span class="ms-row__body"><strong id="display-title">${t("v4_map_display", "Map display")}</strong>
          <small id="display-quality">${current}</small></span>
        <span class="ms-row__trail">${icon(this.menu.open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${this.menu.open ? this.#zoom.open ? this.#zoom.render(t) : html`<div id="map-details" class="overflow-menu ms-surface ms-surface--overlay" role="menu" tabindex="0" aria-label=${t("v4_map_display", "Map display")}>
        <p class="menu-heading" role="presentation">${t("v4_map_display", "Map display")}</p>
        <div role="group" aria-labelledby="menu-detail">
          <p class="menu-heading" id="menu-detail" role="presentation">${t("map_quality_label", "Map detail")}</p>
          ${choices.map(([quality, label]) =>
            radio(state.quality === quality, label, () => intent({ type: "set-quality", quality })))}
        </div>
        ${this.#zoom.available() ? html`<button class="ms-row ms-row--menu" type="button" role="menuitem" tabindex="-1" aria-haspopup="dialog" @click=${() => this.#zoom.show()}>${t("v4_map_zoom", "Map zoom")}</button>` : nothing}
      </div>` : nothing}
    </div>`;
  }
}
