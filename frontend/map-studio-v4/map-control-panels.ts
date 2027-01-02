import { coverageControl } from "./cleaning-coverage";
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { forcesTop, topView } from "./state";
import {
  mdiFitToScreenOutline, mdiGridLarge, mdiLabelOutline, mdiMapMarkerPath,
  mdiMinus, mdiPlus, mdiVectorPolygon, mdiWifi,
} from "@mdi/js";
import { MAP_ZOOM_MAX, MAP_ZOOM_MIN } from "./contracts";
import type { LayerChoice, MapOverlay, NoticePlaceholders, WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon } from "./icons";
import { iconHelp } from "./workflow-icons";
import { cameraSteps } from "./camera-tools";
import { DEFAULT_LAYERS, mapOverlay, shownLayers } from "./layer-choices";
import { RovingFocusController } from "./roving-focus";
import type { MaticMapCanvasV4 } from "./map-canvas";
import { panelStyles } from "./map-control-styles";
import { viewPresets } from "./map-view-presets";
import { yieldSheet } from "./sheet-yield";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

interface Context {
  readonly canvas: MaticMapCanvasV4;
  readonly state: WorkspaceState;
  readonly taskView: boolean;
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
    <div class="camera-tools" role="group" aria-label=${t("map_camera_controls", "Map camera controls")}>
      ${cameraSteps(t, (horizontal, vertical) => canvas.rendererController?.orbitBy(horizontal, vertical), topView(state))}
    </div>
  </div>`;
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

function floorTypesCopy(layer: WorkspaceState["floorTypes"], t: Translate) {
  const carpet = t("v4_key_carpet", "Carpet");
  if (!layer) return { label: carpet };
  if (layer.status === "loading") return { label: carpet, note: t("v4_floor_types_loading", "Loading floor details…") };
  if (layer.status === "failed") return { label: carpet, note: t("v4_floor_types_failed", "Couldn't load floor details.") };
  if (!layer.vent.length) return layer.carpet.length
    ? { label: carpet }
    : { label: carpet, note: t("v4_floor_types_empty", "No carpet detected on this floor.") };
  if (!layer.carpet.length) return { label: t("v4_floor_types_vents_only", "Floor vents") };
  return { label: t("v4_floor_types", "Carpet and vents"), note: t("v4_floor_types_legend", "Brown for carpet, blue for vents") };
}

function coverageNote(state: WorkspaceState, t: Translate): string {
  if (state.liveCoverage === null) return t("v4_coverage_unavailable", "Coverage unavailable.");
  return state.liveCoverage && Object.values(state.liveCoverage).some(rings => rings.length)
    ? t("v4_coverage_since", "Shows new passes since tracking began.") : t("v4_coverage_wait", "Waiting for new passes…");
}

function overlayPicker({ state, t, intent }: Context, selected: MapOverlay) {
  const choices = [
    ["coverage", t("v4_overlay_coverage", "Coverage"), t("v4_live_coverage", "Live cleaning coverage")],
    ["wifi", t("v4_overlay_wifi", "Wi-Fi"), t("v4_wifi_signal", "Wi-Fi signal")],
    ["off", t("v4_overlay_off", "Off"), undefined],
  ] as const;
  const note = selected === "wifi" ? wifiLayerNote(state, t) : selected === "coverage" ? coverageNote(state, t)
    : t("v4_overlay_off_hint", "Coverage and Wi-Fi are hidden.");
  return html`<div class="live-overlay">
    <span id="live-overlay-heading">${t("v4_live_overlay", "Live map layer")}</span>
    <div class="overlay-options ms-segmented" role="radiogroup" aria-labelledby="live-overlay-heading">
      ${choices.map(([overlay, label, name]) => html`<button type="button" class="ms-btn" role="radio"
        aria-checked=${String(overlay === selected)} aria-label=${name ?? nothing}
        aria-describedby=${overlay === selected ? "live-overlay-note" : nothing}
        @click=${() => { if (overlay !== selected) intent({ type: "set-map-overlay", overlay }); }}>${label}</button>`)}
    </div>
    <small id="live-overlay-note" role="status">${note}</small>
    ${state.wifiSignal?.status === "failed" ? html`<button type="button" class="ms-btn ms-btn--secondary retry-layer"
      @click=${(event: Event) => {
        (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
        intent({ type: "set-map-overlay", overlay: "wifi" });
      }}>${t("v4_retry_layer", "Try again with {layer}", { layer: t("v4_wifi_signal", "Wi-Fi signal") })}</button>` : nothing}
  </div>`;
}

// A clean can start or end while the user is on the Wi-Fi switch or the picker.
// Keep the keyboard on the corresponding control, without moving focus into a closed menu.
function keepOverlayFocus(canvas: MaticMapCanvasV4, combined: boolean) {
  const focused = canvas.shadowRoot?.activeElement;
  if (!focused || Boolean(focused.closest(".live-overlay")) === combined
    || !focused.matches(".live-overlay button, [data-layer-control=wifi], [data-layer-control=wifi] + .retry-layer")) return;
  void canvas.updateComplete.then(() => {
    if (focused.isConnected || canvas.ownerDocument.activeElement !== canvas.ownerDocument.body) return;
    canvas.renderRoot.querySelector<HTMLElement>('.overlay-options [aria-checked="true"], [data-layer-control=wifi]')?.focus();
  });
}

interface Layer {
  readonly key: keyof LayerChoice | "coverage";
  readonly glyph: string;
  readonly label: string;
  readonly note?: string | undefined;
  readonly failed?: boolean;
  readonly action: WorkspaceIntent;
}

// Counts, controls and reset share exactly the same list for this map and floor.
function layersGroup(context: Context) {
  const { state, t, intent, canvas } = context;
  const overlay = mapOverlay(state);
  const shown = { ...shownLayers(state), coverage: overlay === "coverage" };
  const layers: Layer[] = [
    { key: "labels", glyph: mdiLabelOutline, label: t("v4_room_names", "Room names"), action: { type: "toggle-labels" } },
  ];
  const liveFloor = state.dataMode === "live" && !state.floor.readOnly && state.selection.floorId === "current";
  if (state.host.administrator && state.dataMode === "live" && state.selection.floorId === "current") {
    layers.push({
      key: "zones", glyph: mdiVectorPolygon, label: t("v4_layer_zones_hazards", "Zones and floor hazards"),
      note: shown.zones ? undefined : t("v4_layer_zones_note", "Hidden on the map. Restrictions still apply."), action: { type: "toggle-zones" },
    });
    if (liveFloor) layers.push({ key: "trail", glyph: mdiMapMarkerPath, label: t("v4_robot_trail", "Robot trail"),
      note: shown.trail && !state.trail?.segments.some((segment) => segment.length > 1)
        ? t("v4_layer_trail_waiting", "The trail appears as the robot moves.") : undefined,
      action: { type: "show-trail", trail: shown.trail ? null : "live" } });
  }
  if (liveFloor && state.resources.entry?.floorTypesUrl) layers.push({
    key: "floorTypes", glyph: mdiGridLarge, ...floorTypesCopy(state.floorTypes, t),
    failed: state.floorTypes?.status === "failed", action: { type: "toggle-floor-types" },
  });
  const wifi = liveFloor && Boolean(state.resources.entry?.wifiHeatmapUrl);
  const coverage = liveFloor && state.host.administrator && state.activity === "cleaning";
  const combined = wifi && coverage;
  keepOverlayFocus(canvas, combined);
  if (wifi && !combined) layers.push({
    key: "wifi", glyph: mdiWifi, label: t("v4_wifi_signal", "Wi-Fi signal"),
    note: shown.wifi ? wifiLayerNote(state, t) : undefined, failed: state.wifiSignal?.status === "failed",
    action: { type: "set-map-overlay", overlay: shown.wifi ? "coverage" : "wifi" },
  });
  if (coverage && !combined) layers.push({
    key: "coverage", glyph: mdiGridLarge, label: t("v4_live_coverage", "Live cleaning coverage"),
    note: shown.coverage ? coverageNote(state, t) : undefined,
    action: { type: "set-map-overlay", overlay: shown.coverage ? "off" : "coverage" },
  });
  const reset = layers.filter(({ key }) => shown[key] !== (key === "coverage" || DEFAULT_LAYERS[key])).map(layer => layer.action);
  if (combined && overlay !== "coverage") reset.push({ type: "set-map-overlay", overlay: "coverage" });
  const count = layers.filter(({ key }) => shown[key]).length + Number(combined && overlay !== "off");
  const total = layers.length + Number(combined);
  return html`<div role="group" aria-labelledby="map-layers-heading">
    <div class="control-heading">
      <h3 id="map-layers-heading">${t("v4_layers_button", "Layers")}</h3>
      <span class="layer-count ms-num" role="status">${t("v4_layers_enabled", "{count} of {total} on", { count, total })}</span>
      <button type="button" class="ms-btn reset-layers" aria-label=${t("v4_reset_layers", "Reset layers")}
        aria-disabled=${String(!reset.length)} @click=${() => reset.forEach(intent)}>${t("v4_reset", "Reset")}</button>
    </div>
    ${combined ? overlayPicker(context, overlay) : nothing}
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
          const row = (event.currentTarget as HTMLElement).previousElementSibling;
          if (row instanceof HTMLButtonElement) row.focus({ preventScroll: true });
          if (key === "wifi") intent({ type: "set-map-overlay", overlay: "wifi" });
          else { intent(action); intent(action); }
        }}>${t("v4_retry", "Try again")}</button>` : nothing}
    `)}
    ${coverageControl(state, canvas.dates, t, intent)}
  </div>`;
}

export function mapControls(canvas: MaticMapCanvasV4) {
  new RovingFocusController(canvas, {
    container: () => canvas.renderRoot.querySelector<HTMLElement>(".overlay-options"),
    items: '[role="radio"]', orientation: "both", selectOnMove: true,
  });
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
    const restore = yieldSheet(canvas);
    const outside = (event: Event) => {
      if (!event.composedPath().includes(details)) details.open = false;
    };
    const doc = canvas.ownerDocument;
    doc.addEventListener("click", outside, true);
    doc.addEventListener("focusin", outside, true);
    release = () => {
      doc.removeEventListener("click", outside, true);
      doc.removeEventListener("focusin", outside, true);
      restore();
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
    };
    return html`
      ${panelStyles}
      <div class="map-control-panel ms-surface ms-surface--overlay" data-map-panel ${ref(mounted)}>
        ${viewGroup(context)}
        ${layersGroup(context)}
        <p class="ms-meta">${context.t("v4_map_edit_elsewhere", "Rename rooms and floors in Robot settings. Tap a room to add a zone, or to merge, split or delete the room.")}</p>
      </div>`;
  };
}
