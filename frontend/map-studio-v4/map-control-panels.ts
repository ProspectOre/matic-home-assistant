import { coverageControl } from "./cleaning-coverage";
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { canFollowRobot, forcesTop } from "./state";
import {
  mdiFitToScreenOutline, mdiGridLarge, mdiLabelOutline, mdiMapMarkerPath,
  mdiMinus, mdiPlus, mdiVectorPolygon, mdiWifi,
} from "@mdi/js";
import { MAP_ZOOM_MAX, MAP_ZOOM_MIN } from "./contracts";
import type { LayerChoice, NoticePlaceholders, WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconHelp, iconRobot } from "./icons";
import { DEFAULT_LAYERS, shownLayers } from "./layer-choices";
import type { MaticMapCanvasV4 } from "./map-canvas";
import { panelStyles } from "./map-control-styles";
import { viewPresets } from "./map-view-presets";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

interface Context {
  readonly canvas: MaticMapCanvasV4;
  readonly state: WorkspaceState;
  readonly taskView: boolean;
  readonly rideDisabled: boolean;
  readonly helpOpen: boolean;
  readonly t: Translate;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly fit: () => void;
  readonly openHelp: (event: Event) => void;
}

function close(event: Event) {
  const details = (event.currentTarget as HTMLElement).closest("details")!;
  details.open = false;
  details.querySelector("summary")?.focus({ preventScroll: true });
}

function viewGroup({ canvas, state, taskView, t, intent, fit, helpOpen, openHelp }: Context) {
  const camera = canvas.rendererDiagnostics();
  const zoom = camera ? Math.round(camera.fitDistance / camera.cameraDistance * 100) : null;
  const step = (increase: boolean) => {
    const held = zoom === null || (increase ? zoom >= MAP_ZOOM_MAX : zoom <= MAP_ZOOM_MIN);
    const label = increase ? t("v4_zoom_in", "Zoom in") : t("v4_zoom_out", "Zoom out");
    return html`<button class="ms-btn ms-btn--icon" type="button" aria-label=${label} title=${label}
      aria-disabled=${String(held)} @click=${() => { if (!held && camera) {
        const actual = camera.fitDistance / camera.cameraDistance * 100;
        const target = Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, actual * (increase ? 1.25 : .8)));
        canvas.zoomBy(target / actual);
      } }}>
      ${icon(increase ? mdiPlus : mdiMinus)}
    </button>`;
  };
  const help = t("v4_map_controls_help", "Map controls");
  return html`<div role="group" aria-labelledby="map-view-heading">
    <div class="control-heading">
      <h3 id="map-view-heading">${t("v4_view_button", "View")}</h3>
      <button class="ms-btn ms-btn--icon" type="button" title=${help} aria-label=${help}
        aria-expanded=${String(helpOpen)} aria-controls="navigation-help" @click=${(event: Event) => { close(event); openHelp(event); }}>${icon(iconHelp)}</button>
    </div>
    ${viewPresets(state, t, intent, close, taskView)}
    <div class="camera-tools">
      <button class="ms-btn" type="button" @click=${(event: Event) => { fit(); close(event); }}>
        ${icon(mdiFitToScreenOutline)}${t("v4_fit_map", "Fit map")}
      </button>
      <div class="zoom-steps" role="group" aria-label=${t("v4_map_zoom", "Map zoom")}>
        ${step(false)}
        <output class="ms-num">${zoom === null ? "—" : t("v4_zoom_percent", "{zoom}%", { zoom })}</output>
        ${step(true)}
      </div>
    </div>
  </div>`;
}

function rideAlong({ state, rideDisabled, taskView, intent, t }: Context) {
  if (state.dataMode !== "live" || (state.activity === "docked" && rideDisabled)) return nothing;
  const ride = state.followMode === "ride";
  const hint = taskView ? t("v4_ride_task", "Finish this 2D task first.")
    : t("v4_ride_position", "Needs a live position and heading.");
  return html`<button type="button" class="ms-row ms-row--menu ride" aria-pressed=${String(ride)}
    aria-disabled=${String(rideDisabled)} data-ride-along
    @click=${(event: Event) => {
      if (rideDisabled) return;
      intent({ type: "set-follow-mode", mode: ride ? "off" : "ride" });
      close(event);
    }}>
    ${icon(iconRobot)}
    <span>${t("v4_ride_along", "Ride along in 3D")}${rideDisabled ? html`<small>${hint}</small>` : nothing}</span>
    ${rideDisabled ? nothing : toggle(ride)}
  </button>`;
}

const toggle = (on: boolean) => html`<span class="ms-switch" aria-hidden="true" aria-checked=${String(on)}></span>`;

const wifiLayerNote = (state: WorkspaceState, t: Translate): string => {
  const layer = state.wifiSignal;
  if (layer?.status === "loading") return t("v4_wifi_loading", "Loading Wi-Fi readings…");
  if (layer?.status === "failed") return t("v4_wifi_failed", "Wi-Fi readings couldn't be loaded.");
  if (layer && !layer.surveying) return t("v4_wifi_survey_off", "Turn on Wi-Fi survey in Home Assistant, then clean a room.");
  if (layer && !layer.cells.length) return t("v4_wifi_no_samples", "No readings yet. Wi-Fi is measured during cleaning.");
  return t("v4_wifi_layer_hint", "Measured during cleaning");
};

const floorTypesLayerNote = (state: WorkspaceState, t: Translate): string => {
  const layer = state.floorTypes;
  if (layer?.status === "loading") return t("v4_floor_types_loading", "Loading carpet and vent areas…");
  if (layer?.status === "failed") return t("v4_floor_types_failed", "Carpet and vent areas couldn't be loaded.");
  if (layer && !layer.carpet.length && !layer.vent.length) return t("v4_floor_types_empty", "No carpet or vents detected on this floor.");
  if (layer && !layer.vent.length) return t("v4_floor_types_carpet_only", "Carpet in brown. No vents reported.");
  if (layer && !layer.carpet.length) return t("v4_floor_types_vents_only", "Vents in blue. No carpet reported.");
  return t("v4_floor_types_legend", "Brown for carpet, blue for vents");
};

interface Layer {
  readonly key: keyof LayerChoice;
  readonly glyph: string;
  readonly label: string;
  readonly note?: string | undefined;
  readonly failed?: boolean;
  readonly action: WorkspaceIntent;
}

// Counts, controls and reset share exactly the same list for this map and floor.
function layersGroup({ state, t, intent }: Context) {
  const shown = shownLayers(state);
  const layers: Layer[] = [
    { key: "labels", glyph: mdiLabelOutline, label: t("v4_room_names", "Room names"), action: { type: "toggle-labels" } },
  ];
  const liveFloor = state.dataMode === "live" && !state.floor.readOnly && state.selection.floorId === "current";
  if (state.dataMode === "live" && state.selection.floorId === "current") {
    layers.push({
      key: "zones", glyph: mdiVectorPolygon, label: t("v4_app_zones", "Zones"),
      note: shown.zones ? undefined : t("v4_layer_zones_note", "Hidden on the map. Restrictions still apply."), action: { type: "toggle-zones" },
    });
    if (liveFloor) layers.push({ key: "trail", glyph: mdiMapMarkerPath, label: t("v4_robot_trail", "Robot trail"),
      note: shown.trail && !state.trail?.segments.some((segment) => segment.length > 1)
        ? t("v4_layer_trail_waiting", "The trail appears as the robot moves.") : undefined,
      action: { type: "show-trail", trail: shown.trail ? null : "live" } });
  }
  if (liveFloor && state.resources.entry?.floorTypesUrl) layers.push({
    key: "floorTypes", glyph: mdiGridLarge, label: t("v4_floor_types", "Carpet and vents"),
    note: shown.floorTypes ? floorTypesLayerNote(state, t) : undefined, failed: state.floorTypes?.status === "failed", action: { type: "toggle-floor-types" },
  });
  if (liveFloor && state.resources.entry?.wifiHeatmapUrl) layers.push({
    key: "wifi", glyph: mdiWifi, label: t("v4_wifi_signal", "Wi-Fi signal"),
    note: shown.wifi ? wifiLayerNote(state, t) : undefined, failed: state.wifiSignal?.status === "failed", action: { type: "toggle-wifi-signal" },
  });
  const changed = layers.filter(({ key }) => shown[key] !== DEFAULT_LAYERS[key]);
  const count = layers.filter(({ key }) => shown[key]).length;
  return html`<div role="group" aria-labelledby="map-layers-heading">
    <div class="control-heading">
      <h3 id="map-layers-heading">${t("v4_layers_button", "Layers")}</h3>
      <span class="layer-count ms-num" role="status">${t("v4_layers_enabled", "{count} of {total} on", { count, total: layers.length })}</span>
      <button type="button" class="ms-btn reset-layers" aria-label=${t("v4_reset_layers", "Reset layers")}
        aria-disabled=${String(!changed.length)} @click=${() => changed.forEach(({ action }) => intent(action))}>${t("v4_reset", "Reset")}</button>
    </div>
    ${layers.map(({ key, glyph, label, action, note, failed }) => html`
      <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(shown[key])}
        aria-label=${label} aria-describedby=${note ? "layer-note-" + key : nothing}
        data-layer-control=${key === "floorTypes" ? "floor-types" : key} @click=${() => intent(action)}>
        ${icon(glyph)}
        <span>${label}${note ? html`<small id=${"layer-note-" + key}>${note}</small>` : nothing}</span>
        ${toggle(shown[key])}
      </button>
      ${failed ? html`<button type="button" class="ms-btn ms-btn--secondary retry-layer"
        aria-label=${t("v4_retry_layer", "Try again with {layer}", { layer: label })}
        @click=${(event: Event) => {
          // Toggle off to cancel the previous read, then start a new one.
          const row = (event.currentTarget as HTMLElement).previousElementSibling;
          if (row instanceof HTMLButtonElement) row.focus({ preventScroll: true });
          intent(action);
          intent(action);
        }}>${t("v4_retry", "Try again")}</button>` : nothing}
    `)}
  </div>`;
}

// A phone temporarily gives the map the space above the Now bar. Only restore a
// sheet we moved, and never overwrite navigation or a manual change of height.
export function mapControls(canvas: MaticMapCanvasV4) {
  let release: (() => void) | undefined;
  const mounted = (element?: Element) => {
    release?.();
    release = undefined;
    // Lit calls the ref while the template is still in a fragment.
    if (element) queueMicrotask(() => { if (element.isConnected) attach(element); });
  };
  const attach = (element: Element) => {
    const details = element.closest("details");
    if (!details?.open) return;
    const { optionsSheet: sheet, state } = canvas;
    const previous = sheet?.detent;
    const compact = sheet?.compact;
    const moved = sheet?.narrow && previous !== "peek" && !state.fullMap;
    // Animating the sheet would keep resizing the fit camera after a
    // view choice. Keep the floor still for the next tap on the map.
    if (moved) sheet.setDetent("peek", true);
    const outside = (event: Event) => {
      if (!event.composedPath().includes(details)) details.open = false;
    };
    const doc = canvas.ownerDocument;
    doc.addEventListener("click", outside, true);
    doc.addEventListener("focusin", outside, true);
    release = () => {
      doc.removeEventListener("click", outside, true);
      doc.removeEventListener("focusin", outside, true);
      if (moved && previous && sheet.narrow && sheet.compact === compact && sheet.detent === "peek"
        && state.workflow === canvas.state.workflow && state.selection.entryId === canvas.state.selection.entryId) {
        sheet.setDetent(previous, true);
      }
    };
  };
  return (actions: Pick<Context, "t" | "intent" | "fit" | "openHelp">) => {
    const state = canvas.state;
    const context = {
      ...actions, state, canvas, taskView: forcesTop(state), helpOpen: canvas.help !== null,
      openHelp: (event: Event) => {
        // Give Help the previous sheet height so it can restore it on dismissal.
        release?.();
        release = undefined;
        actions.openHelp(event);
      },
      rideDisabled: !canFollowRobot(state, "ride") && state.followMode !== "ride",
    };
    return html`
      ${panelStyles}
      <div class="map-control-panel ms-surface ms-surface--overlay" data-map-panel ${ref(mounted)}>
        ${viewGroup(context)}
        ${layersGroup(context)}
        ${coverageControl(state, canvas.dates, actions.t, actions.intent)}
        ${rideAlong(context)}
      </div>`;
  };
}
