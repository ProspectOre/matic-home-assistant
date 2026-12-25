import { html, nothing, type TemplateResult } from "lit";
import type { MapZoneOverlay, SceneModel } from "./backend-contracts";
import type { NoticePlaceholders, WorkspaceState } from "./contracts";
import type { MapPoint } from "./renderer-camera";
import { CARPET, PASSES, VENT } from "./overlay-shapes";
import { trailVisible, visibleZones } from "./renderer-overlays";
import { canShowExactPose } from "./state";
import { TRAIL_COLOURS } from "./trail-colours";
import { backingLinks } from "./trail-path";
import { wifiLegend } from "./wifi-legend";
import { ZONE_FILL_ALPHA, zoneLabel, zoneStyle } from "./zone-style";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

interface MapLayersContext {
  readonly state: WorkspaceState;
  readonly t: Translate;
}

interface MapKeyContext extends MapLayersContext {
  /** A trail point is ringed for inspection (map-inspect.ts). */
  readonly marked: boolean;
}

const rgb = (colour: readonly number[], alpha = 1): string => `rgb(${colour.join(" ")} / ${alpha})`;
const ZONE_KEYS = [["no_go", "no-go"], ["stairs", "stairs"], ["pass_through", "pass-through"],
  ["carpet", "carpet-zone"], ["hard_floor", "hard-floor-zone"], ["unknown", "zone"]] as const;
// As overlay-shapes.ts draws the zone: its fill, edged in its own colour or,
// dashed, in the text colour.
const zoneSwatch = (kind: MapZoneOverlay["kind"]): string => {
  const { colour, dashed } = zoneStyle(kind);
  const edge = `1.5px ${dashed ? "dashed" : "solid"} ${colour && !dashed ? rgb(colour) : "var(--ms-text)"}`;
  return `${colour ? `background:${rgb(colour, ZONE_FILL_ALPHA)};` : ""}border:${edge}`;
};
const trailSwatch = `--trail-colours:${TRAIL_COLOURS.map((colour) => rgb(colour)).join(",")}`;

/** Keys for what the map draws besides rooms, in the overlay's colours (overlay-shapes.ts). */
const mapKey = ({ state, t, marked }: MapKeyContext) => {
  const live = state.dataMode === "live" && state.selection.floorId === "current";
  const trail = trailVisible(state) ? state.trail : null;
  const replay = trail && trail.id !== "live";
  if (!live && !(state.dataMode === "history" && replay)) return nothing;
  const floorTypes = live && !state.floor.readOnly && state.floorTypes?.status === "ready" ? state.floorTypes : null;
  const zones = live ? visibleZones(state) : null;
  const pose = state.resources.pose.value;
  const robotDot = replay && live && canShowExactPose(state) && pose?.position && typeof pose.heading !== "number";
  const rows = [
    ...PASSES.map(([kind, colour]) => live && !state.floor.readOnly && state.activity === "cleaning" && !state.wifiSignal && state.liveCoverage?.[kind].length
      ? [kind, `background:${rgb(colour,.66)};border:${kind === "both" ? "3px double" : kind === "mop" ? "1.5px dashed" : "1.5px solid"} var(--ms-text)`,
        kind === "both" ? t("v4_coverage_both", "Both") : kind === "mop" ? t("v4_coverage_mop", "Mopped") : t("v4_coverage_vacuum", "Vacuumed")] : null),
    floorTypes?.carpet.length ? ["carpet", `background:${rgb(CARPET, .35)};border:1.25px solid ${rgb(CARPET)}`, t("v4_key_carpet", "Carpet")] : null,
    floorTypes?.vent.length ? ["vent", `background:${rgb(VENT, .35)};border:1.25px solid ${rgb(VENT)}`, t("v4_key_vent", "Floor vent")] : null,
    ...ZONE_KEYS.map(([kind, key]) => zones?.some((zone) => zone.kind === kind) ? [key, zoneSwatch(kind), zoneLabel(kind, t)] : null),
    trail ? ["trail", trailSwatch, t("v4_key_trail_progress", "Robot trail, earlier to later")] : null,
    trail && backingLinks(trail) ? ["backing", `--trail-colour:${rgb(TRAIL_COLOURS[5]!)}`, t("v4_key_backing", "Backing up")] : null,
    marked ? ["marked", "", replay && state.narrowHint ? t("v4_key_replay", "Replay position")
      : t("v4_key_marked", "Point you're inspecting")] : null,
    robotDot ? ["robot", "", t("v4_key_robot_now", "Robot now")] : null,
  ].filter((row): row is string[] => row !== null);
  if (!rows.length) return nothing;
  // Live coverage can add rows at any moment. Keep them off the map until asked.
  const compact = (live && state.activity === "cleaning")
    || state.narrowHint
    || live && state.wifiSignal?.status === "ready" && state.wifiSignal.cells.length > 0;
  return html`<details class="map-key ms-surface ms-surface--floating" ?open=${!compact}>
    <summary>${t("v4_map_key", "Map key")}</summary>
    <ul>${rows.map(([key, style, label]) => html`<li data-key=${key}>
      ${replay && key === "trail" ? html`<span>${t("v4_camera_earlier", "Earlier")}</span>
        <span class="key-swatch" style=${style}></span><span>${t("v4_camera_later", "Later")}</span>`
        : html`<span class="key-swatch" style=${style}></span><span>${label}</span>`}
    </li>`)}</ul>
  </details>`;
};

interface MapLegendsContext extends MapKeyContext {
  readonly scene: SceneModel | null;
  /** The map point the user last tapped, if any. */
  readonly spot: MapPoint | null;
  /** The details card for what the user tapped (map-inspect.ts). */
  readonly inspect: TemplateResult | typeof nothing;
}

/** The details card, map key and Wi-Fi legend, stacked in the map's lower start corner. */
export const readsWifi = (state: WorkspaceState) => state.dataMode === "live" && !state.floor.readOnly
  && state.selection.floorId === "current" && state.wifiSignal?.status === "ready" && state.wifiSignal.cells.length > 0;

export function showReading(root: ParentNode): void {
  const legend = root.querySelector<HTMLDetailsElement>(".wifi-legend");
  if (legend?.parentElement) {
    legend.open = true;
    legend.parentElement.scrollTop = 0;
  }
}

export const mapLegends = (context: MapLegendsContext) => {
  const { state, scene, spot, t, inspect } = context;
  const key = mapKey(context);
  const wifi = scene && state.wifiSignal && readsWifi(state)
    ? wifiLegend({ layer: state.wifiSignal, compact: state.narrowHint || matchMedia("(max-width: 850px), (max-height: 620px)").matches || key !== nothing, scene, spot, locale: state.locale, imperial: state.imperial, t }) : nothing;
  if (key === nothing && wifi === nothing && inspect === nothing) return nothing;
  // --clear is the camera steps' inset and height plus a gap, so a card above them never covers them.
  // The scroller's padding, taken back by its margin, keeps it from cutting off a card's shadow.
  return html`
    <style>
      .map-legends { box-sizing: content-box; margin: -0.75rem -0.75rem -1rem; padding: 0.75rem 0.75rem 1rem; --clear: calc(0.75rem + var(--ms-control) + 2 * var(--ms-space-1) + var(--ms-space-2)); position: absolute; z-index: 4; inset-inline-start: max(0.75rem, var(--ms-safe-start, 0px)); inset-block-end: calc(var(--clear) + var(--map-sheet-offset, 0px)); display: flex; flex-direction: column; align-items: start; gap: var(--ms-space-2); inline-size: min(17rem, calc(100% - 1.5rem)); max-block-size: calc(100% - 2 * var(--clear) - var(--map-sheet-offset, 0px)); overflow-y: auto; overscroll-behavior: contain; pointer-events: none; }
      .map-legends:has(.wifi-legend, .inspect) { inset-block-end: calc(1rem + var(--map-sheet-offset, 0px)); max-block-size: calc(100% - 5.5rem - var(--map-sheet-offset, 0px)); inline-size: min(17rem, calc(100% - 5.5rem)); }
      /* On a short map a card may cover Map options, rather than hide its own actions. */
      @container (max-width: 34rem) { .map-rail:has([data-map-panel]) { z-index: 7; } .map-legends:has(.inspect) { z-index: 6; --most: calc(100% - var(--map-sheet-offset, 0px)); inset-block-end: calc(var(--clear) + var(--map-sheet-offset, 0px)); max-block-size: max(var(--most) - 2 * var(--clear), min(13rem, var(--most) - var(--clear) - 0.75rem)); inline-size: calc(100% - 1.5rem); } .map-legends > .inspect { inline-size: 100%; } .map-legends:has(.inspect) .map-key { display: none; } }
      /* Touch screens have no camera steps to stay above. */
      @media (hover: none) and (pointer: coarse) { @container (max-width: 34rem) { .map-legends:has(.inspect) { --clear: 0.75rem; max-block-size: max(var(--most) - 5.5rem, min(13rem, var(--most) - 1.5rem)); } } }
      .map-legends > * { flex: none; pointer-events: auto; max-inline-size: 100%; box-sizing: border-box; }
      .map-key { font: var(--ms-t-meta); }
      .map-legends summary { line-height: var(--ms-control); font-weight: var(--ms-w-medium); cursor: pointer; }
      .map-key > summary { padding-inline: var(--ms-space-3); }
      .map-key ul { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0 var(--ms-space-3) var(--ms-space-2); list-style: none; }
      .map-key li { display: flex; align-items: center; gap: var(--ms-space-2); }
      .key-swatch { flex: none; box-sizing: border-box; inline-size: 1.25rem; block-size: 0.625rem; border-radius: 0.125rem; }
      [data-key=trail] .key-swatch { inline-size: 1.75rem; block-size: 0.375rem; border-radius: 1rem; background: linear-gradient(to right, var(--trail-colours)); box-shadow: 0 0 0 1px #111827; }
      [data-key=trail] .key-swatch:dir(rtl) { background: linear-gradient(to left, var(--trail-colours)); }
      [data-key=backing] .key-swatch { inline-size: 1.75rem; block-size: 0.375rem; border-radius: 1rem; background: linear-gradient(var(--trail-colour) 0 33%, #111827 33% 67%, var(--trail-colour) 67%); box-shadow: 0 0 0 1px #111827; }
      [data-key=robot] .key-swatch { inline-size: 0.875rem; block-size: 0.875rem; margin-inline: 0.1875rem; border-radius: 50%; background: var(--ms-resolved-indicator, var(--ms-accent)); }
      [data-key=marked] .key-swatch { inline-size: 0.875rem; block-size: 0.875rem; margin-inline: 0.1875rem; border: 2.5px solid var(--ms-text); border-radius: 50%; box-shadow: 0 0 0 1px var(--ms-surface-card, Canvas); }
      @media (forced-colors: active) {
        .key-swatch { forced-color-adjust: none; }
        [data-key=trail] .key-swatch:dir(ltr), [data-key=trail] .key-swatch:dir(rtl) { background: CanvasText; box-shadow: 0 0 0 1px Canvas; }
        [data-key=backing] .key-swatch { background: linear-gradient(CanvasText 0 33%, Canvas 33% 67%, CanvasText 67%); }
      }
    </style>
    <div class="map-legends" data-map-control>${inspect}${wifi}${key}</div>
  `;
};
