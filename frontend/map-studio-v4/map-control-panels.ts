import { html, nothing, type TemplateResult } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconDone } from "./icons";
import { switchStyles } from "./switch-styles";
import type { NoticePlaceholders } from "./contracts";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

interface MapControlPanelsContext {
  readonly state: WorkspaceState;
  readonly taskView: boolean;
  readonly rideDisabled: boolean;
  readonly helpOpen: boolean;
  readonly t: Translate;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly fit: () => void;
  readonly openHelp: (event: Event) => void;
}

const styles = html`<style>
  ${switchStyles.cssText}
  .map-control-panel { position: absolute; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; z-index: 18; display: grid; gap: var(--ms-space-1); min-inline-size: 13rem; max-inline-size: min(20rem, calc(100vw - 1.5rem)); max-block-size: min(60dvh, 32rem, calc(100dvh - var(--map-sheet-offset, 0px) - 8rem)); overflow: auto; padding: var(--ms-space-2); }
  .map-control-panel .ms-row { justify-content: space-between; text-align: start; }
  .map-control-panel [role="group"] { display: grid; gap: var(--ms-space-1); }
  .map-control-panel h3 { margin: var(--ms-space-2) var(--ms-space-2) 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
  .map-control-panel [role="group"]:first-child h3 { margin-block-start: 0; }
  .map-control-panel .layer-note { display: block; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
  .map-control-panel .layer-swatch { display: inline-block; inline-size: 1rem; block-size: .5rem; margin-inline-end: .4rem; border: 1px solid currentColor; vertical-align: middle; }
  .map-control-panel .layer-swatch[data-kind="trail"] { border: 0; border-radius: 1rem; background: linear-gradient(90deg, #8b5cf6, #22c55e, #f97316); }
  .map-control-panel .layer-swatch[data-kind="wifi"] { background: linear-gradient(90deg, #2563eb, #facc15, #dc2626); }
  .map-control-panel .layer-swatch[data-kind="carpet"] { background: #9a6b3e; }
  .map-control-panel .layer-swatch[data-kind="zones"] { border-style: dashed; }
  .map-control-panel .layer-swatch[data-kind="labels"] { border: 0; inline-size: auto; block-size: auto; font-weight: var(--ms-w-medium); }
  .map-control-panel .layer-swatch[data-kind="labels"]::after { content: "Aa"; }
</style>`;

const layerRow = (
  name: string,
  label: string,
  active: boolean,
  swatch: string,
  action: () => void,
  note?: string,
) => html`<button class="ms-row ms-row--menu" type="button" aria-pressed=${String(active)} data-layer-control=${name} @click=${action}>
  <span><span class="layer-swatch" data-kind=${swatch}></span>${label}${note ? html`<small class="layer-note">${note}</small>` : nothing}</span>
  <span class="ms-switch" aria-hidden="true" aria-checked=${String(active)}></span>
</button>`;

const wifiLayerNote = (state: WorkspaceState, t: Translate): string => {
  const layer = state.wifiSignal;
  if (!layer) return t("v4_wifi_samples_note", "The robot measures Wi-Fi while it cleans. Color shows the signal where it has been.");
  if (layer.status === "loading") return t("v4_wifi_loading", "Loading Wi-Fi readings…");
  if (layer.status === "failed") return t("v4_wifi_failed", "Wi-Fi readings couldn't be loaded. Turn the layer off and on to try again.");
  if (!layer.surveying) return t("v4_wifi_survey_off", "Wi-Fi survey is off. Turn on the robot's Wi-Fi survey switch in Home Assistant, then clean a room.");
  if (!layer.cells.length) return t("v4_wifi_no_samples", "No Wi-Fi readings are available yet. The robot measures Wi-Fi while cleaning.");
  return t("v4_wifi_samples_note", "The robot measures Wi-Fi while it cleans. Color shows the signal where it has been.");
};

const floorTypesLayerNote = (state: WorkspaceState, t: Translate): string => {
  const layer = state.floorTypes;
  if (!layer) return t("v4_floor_types_legend", "Brown is carpet, blue is a vent");
  if (layer.status === "loading") return t("v4_floor_types_loading", "Loading carpet and vent areas…");
  if (layer.status === "failed") return t("v4_floor_types_failed", "Carpet and vent areas couldn't be loaded. Turn the layer off and on to try again.");
  if (!layer.carpet.length && !layer.vent.length) return t("v4_floor_types_empty", "No carpet or vent areas are recorded for this floor.");
  return t("v4_floor_types_legend", "Brown is carpet, blue is a vent");
};

const viewGroup = ({ state, taskView, rideDisabled, helpOpen, t, intent, fit, openHelp }: MapControlPanelsContext): TemplateResult => html`
  <div role="group" aria-labelledby="map-view-heading">
    <h3 id="map-view-heading">${t("v4_view_button", "View")}</h3>
    <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "three")} @click=${(event: Event) => {
      intent({ type: "set-view", view: "three" });
      (event.currentTarget as HTMLElement).closest("details")!.open = false;
    }}>${state.workflow === "rooms" && taskView ? t("v4_task_view_2d", "3D view · choose rooms in 2D") : t("map_view_3d", "3D")}${state.view === "three" ? icon(iconDone) : nothing}</button>
    <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "top" && state.appearance === "photo")} @click=${(event: Event) => {
      intent({ type: "set-view", view: "top" });
      intent({ type: "set-appearance", appearance: "photo" });
      (event.currentTarget as HTMLElement).closest("details")!.open = false;
    }}>${t("v4_view_2d_photo", "2D photo")}${state.view === "top" && state.appearance === "photo" ? icon(iconDone) : nothing}</button>
    <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "top" && state.appearance === "rooms")} @click=${(event: Event) => {
      intent({ type: "set-view", view: "top" });
      intent({ type: "set-appearance", appearance: "rooms" });
      (event.currentTarget as HTMLElement).closest("details")!.open = false;
    }}>${t("v4_view_2d_rooms", "2D rooms")}${state.view === "top" && state.appearance === "rooms" ? icon(iconDone) : nothing}</button>
    <button class="ms-row ms-row--menu" type="button" aria-expanded=${String(helpOpen)} aria-controls="navigation-help" @click=${openHelp}>
      ${t("v4_map_controls_help", "Map controls")}
    </button>
    <button class="ms-row ms-row--menu" type="button" @click=${(event: Event) => {
      fit();
      (event.currentTarget as HTMLElement).closest("details")!.open = false;
    }}>${t("v4_fit_map", "Fit map")}</button>
    ${state.dataMode === "live" ? html`<button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.followMode === "ride")} aria-disabled=${String(rideDisabled)} data-ride-along @click=${(event: Event) => {
      intent({ type: "set-follow-mode", mode: state.followMode === "ride" ? "off" : "ride" });
      (event.currentTarget as HTMLElement).closest("details")!.open = false;
    }}>${t("v4_ride_along", "Ride along in 3D")}${state.followMode === "ride" ? icon(iconDone) : nothing}</button>` : nothing}
  </div>`;

const layersGroup = ({ state, t, intent }: MapControlPanelsContext): TemplateResult => html`
  <div role="group" aria-labelledby="map-layers-heading">
    <h3 id="map-layers-heading">${t("v4_layers_button", "Layers")}</h3>
    ${state.dataMode === "live" ? layerRow("trail", t("v4_robot_trail", "Robot trail"), state.trail?.id === "live", "trail", () => intent({ type: "show-trail", trail: state.trail?.id === "live" ? null : "live" })) : nothing}
    ${state.resources.entry?.wifiHeatmapUrl ? layerRow("wifi", t("v4_wifi_signal", "Wi-Fi signal"), Boolean(state.wifiSignal), "wifi", () => intent({ type: "toggle-wifi-signal" }), wifiLayerNote(state, t)) : nothing}
    ${state.resources.entry?.floorTypesUrl ? layerRow("floor-types", t("v4_floor_types", "Carpet and vents"), Boolean(state.floorTypes), "carpet", () => intent({ type: "toggle-floor-types" }), floorTypesLayerNote(state, t)) : nothing}
    ${state.dataMode === "live" && state.selection.floorId === "current" ? layerRow("zones", t("v4_app_zones", "Zones"), state.zonesVisible, "zones", () => intent({ type: "toggle-zones" }), t("v4_layer_zones_note", "No-go, stairs and pass-through, from the Matic app")) : nothing}
    ${layerRow("labels", t("v4_room_names", "Room names"), state.labelsVisible, "labels", () => intent({ type: "toggle-labels" }), t("v4_layer_room_names_note", "Names shown on the map"))}
  </div>`;

/** One Map options panel: how the map is shown, then what it draws. */
export const renderMapPanel = (context: MapControlPanelsContext): TemplateResult => html`
  ${styles}
  <div class="map-control-panel ms-surface ms-surface--overlay" data-map-panel>
    ${viewGroup(context)}
    ${layersGroup(context)}
  </div>`;
