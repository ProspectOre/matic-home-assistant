import { html, nothing } from "lit";
import type { SceneModel } from "./backend-contracts";
import type { NoticePlaceholders, WifiSignalLayer } from "./contracts";
import type { MapPoint } from "./renderer-camera";
import { WIFI_BANDS, wifiBand, type WifiBand } from "./wifi-scale";
import { wifiReadingAt, type WifiReading } from "./wifi-surface";

type Translate = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

interface WifiLegendContext {
  readonly layer: WifiSignalLayer;
  readonly compact: boolean;
  readonly scene: SceneModel;
  /** The map point the user last tapped, if any. */
  readonly spot: MapPoint | null;
  readonly locale: string;
  readonly imperial: boolean;
  readonly t: Translate;
}

const bandName = (band: WifiBand, t: Translate): string => ({
  strong: t("v4_wifi_band_strong", "Strong"),
  good: t("v4_wifi_band_good", "Good"),
  weak: t("v4_wifi_band_weak", "Weak"),
  dead: t("v4_wifi_band_dead", "Very weak"),
})[band];

const bandRange = (index: number, t: Translate): string => {
  const { from } = WIFI_BANDS[index]!;
  const above = WIFI_BANDS[index - 1]?.from;
  if (above === undefined) return t("v4_wifi_band_from", "{dbm} dBm and up", { dbm: from });
  if (from === -Infinity) return t("v4_wifi_band_below", "Below {dbm} dBm", { dbm: above });
  return t("v4_wifi_band_between", "{low} to {high} dBm", { low: from, high: above - 1 });
};

const age = (seconds: number, locale: string): string => {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds);
  const [value, unit] = elapsed < 3600 ? [elapsed / 60, "minute"] as const
    : elapsed < 86_400 ? [elapsed / 3600, "hour"] as const : [elapsed / 86_400, "day"] as const;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-Math.round(value), unit);
};

// A changed room outline can put the same tap in a different room.
let cached: { readonly layer: WifiSignalLayer; readonly metadata: SceneModel["metadata"];
  readonly spot: MapPoint; readonly reading: WifiReading | null } | null = null;

/**
 * The Wi-Fi legend distinguishes surveyed values from places without data.
 * map-layers.ts places it.
 */
export const wifiLegend = ({ layer, compact, scene, spot, locale, imperial, t }: WifiLegendContext) => {
  if (!layer.cells.length) return nothing;
  const dbm = (value: number): string => t("v4_wifi_dbm", "{dbm} dBm", { dbm: Math.round(value) });
  const band = (value: number) => {
    const { band: name } = wifiBand(value);
    return html`<span class="wifi-band" data-band=${name}>${bandName(name, t)}</span>`;
  };
  if (spot && (cached?.layer !== layer || cached.metadata !== scene.metadata || cached.spot !== spot)) {
    cached = { layer, metadata: scene.metadata, spot,
      reading: wifiReadingAt(layer.cells, scene.metadata, spot, Date.now() / 1000) };
  }
  const reading = spot ? cached!.reading : null;
  const count = reading?.samples ?? 0;
  const nearest = reading && !reading.measured
    ? new Intl.NumberFormat(locale, { style: "unit", unit: imperial ? "foot" : "meter", maximumFractionDigits: 1 })
      .format(imperial ? reading.distance / 0.3048 : reading.distance)
    : null;
  return html`
    <style>
      .wifi-legend { inline-size: 100%; max-inline-size: 19rem; padding-inline: var(--ms-space-3); font: var(--ms-t-meta); }
      .wifi-legend:not([open]) { inline-size: fit-content; }
      .wifi-legend > * + * { margin-block-start: var(--ms-space-2); }
      .wifi-legend > summary + * { margin-block-start: 0; }
      .wifi-legend :is(p, ul, table) { margin-inline: 0; margin-block-end: 0; }
      .wifi-legend summary { margin-inline: calc(-1 * var(--ms-space-3)); padding-inline: var(--ms-space-3); }
      .wifi-legend > :last-child:not(summary) { padding-block-end: var(--ms-space-2); }
      .wifi-bands { display: grid; grid-template-columns: 1.25rem minmax(0, 1fr) minmax(0, auto); overflow-wrap: anywhere; align-items: center; gap: 0.125rem var(--ms-space-2); padding: 0; list-style: none; }
      .wifi-bands li { display: contents; }
      .wifi-swatch { block-size: 0.625rem; border-radius: 0.25rem; background: var(--swatch); inline-size: var(--strength); outline: 1px solid var(--ms-text); }
      .wifi-swatch[data-band=dead] { outline: 1.5px solid var(--ms-text); outline-offset: -1.5px; }
      [data-wifi-spot] { display: flex; flex-wrap: wrap; gap: 0 var(--ms-space-2); }
      [data-wifi-spot] .wifi-band { font-weight: 600; }
      .wifi-band { font-weight: var(--ms-w-medium); }
      .wifi-legend table { inline-size: 100%; border-collapse: collapse; }
      .wifi-legend td { padding-block: 0.125rem; }
      .wifi-legend td + td { text-align: end; white-space: nowrap; padding-inline-start: var(--ms-space-2); }
      @media (forced-colors: active) { .wifi-swatch { forced-color-adjust: none; } }
    </style>
    <details class="wifi-legend ms-surface ms-surface--floating" ?open=${!compact || Boolean(spot)}>
      <summary>${t("v4_wifi_signal", "Wi-Fi signal")}</summary>
      <p data-wifi-spot aria-live="polite">${!spot
        ? html`<span class="ms-meta">${t("v4_wifi_tap_hint", "Tap a spot, or focus the map and press Enter to read the center.")}</span>`
        : reading ? html`<span class="ms-meta">${t("v4_wifi_spot", "Selected spot")}</span><span>${reading.measured
          ? t("v4_wifi_measured", "Measured") : t("v4_wifi_estimated", "Estimated")}</span><span>${dbm(reading.dbm)}</span>${band(reading.dbm)}
          <span class="ms-meta">${count === 1 ? t("v4_wifi_readings_one", "{count} reading", { count })
            : t("v4_wifi_readings_other", "{count} readings", { count })}</span>
          ${nearest === null ? nothing : html`<span class="ms-meta">${t("v4_wifi_estimate_source",
            "Nearest reading {distance} away", { distance: nearest })}</span>`}
          <span class="ms-meta">${age(reading.updatedAt, locale)}</span>`
        : html`<span class="ms-meta">${t("v4_wifi_spot_empty", "No readings near this spot.")}</span>`}</p>
      <ul class="wifi-bands">${WIFI_BANDS.map(({ band: name, colour }, index) => html`
        <li><span class="wifi-swatch" data-band=${name} style=${`--strength: ${100 - 20 * index}%; --swatch: rgb(${colour.join(" ")})`}></span>
          <span>${bandName(name, t)}</span><small class="ms-meta">${bandRange(index, t)}</small></li>`)}
      </ul>
      <p class="ms-meta" data-wifi-coverage>${t("v4_wifi_samples_note", "The robot measures Wi-Fi while it cleans. Color shows the signal where it has been.")}</p>
      ${layer.rooms.length ? html`<details>
        <summary>${t("v4_wifi_room_summaries", "Room summaries")}</summary>
        <table>${layer.rooms.map((room) => html`<tr><td><bdi>${room.name}</bdi></td><td>${dbm(room.dbm)}</td><td>${band(room.dbm)}</td></tr>`)}</table>
      </details>` : nothing}
    </details>
  `;
};
