import type { LayerChoice, MapAppearance, MapQuality, MapView, WorkspaceState } from "./contracts";
import { parseLayerChoices } from "./layer-choices";

/** The camera is left out on purpose: Matic Map always opens on the whole home, framed. */
export interface MapPreferences {
  readonly version: 4;
  readonly view: MapView;
  readonly appearance: MapAppearance;
  readonly labels: boolean;
  readonly quality: MapQuality;
  readonly layers: Readonly<Record<string, LayerChoice>>;
}

const defaults = (): MapPreferences => ({
  version: 4,
  view: "three",
  appearance: "photo",
  labels: true,
  quality: "auto",
  layers: {},
});

const identityFor = (userKey: string): string => {
  const safe = userKey.replaceAll(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
  return safe || "local-user";
};

export const preferencesKey = (userKey: string, version = 4): string =>
  `matic-map-studio:v${version}:${identityFor(userKey)}`;

export const parsePreferences = (value: unknown): MapPreferences => {
  const fallback = defaults();
  if (!value || typeof value !== "object") return fallback;
  const raw = value as Record<string, unknown>;
  const view: MapView = raw.view === "top" || raw.view === "rooms" ? "top" : fallback.view;
  const quality: MapQuality = raw.quality === "efficient"
    || raw.quality === "balanced"
    || raw.quality === "maximum"
    ? raw.quality
    : fallback.quality;
  return {
    version: 4,
    view,
    appearance: raw.appearance === "rooms" ? "rooms" : fallback.appearance,
    labels: typeof raw.labels === "boolean" ? raw.labels : fallback.labels,
    quality,
    layers: parseLayerChoices(raw.layers),
  };
};

/** What the store keeps of the map display; the Home presentation outlasts a task's forced view. */
export const preferencesOf = (state: WorkspaceState): MapPreferences => ({
  version: 4,
  view: state.homeView ?? state.view,
  appearance: state.appearance,
  labels: state.labelsVisible,
  quality: state.quality,
  layers: state.layerChoices,
});

export const samePreferences = (a: MapPreferences, b: MapPreferences): boolean =>
  (Object.keys(a) as (keyof MapPreferences)[]).every((key) => a[key] === b[key]);

export class PreferenceStore {
  #userKey = "local-user";
  #saveTimer: number | undefined;
  #pending: MapPreferences | undefined;

  load(userKey: string): MapPreferences {
    this.flush();
    this.#userKey = identityFor(userKey);
    try {
      const current = window.localStorage.getItem(preferencesKey(this.#userKey));
      if (current) return parsePreferences(JSON.parse(current));
      for (const legacyVersion of [3, 2]) {
        const legacy = window.localStorage.getItem(preferencesKey(this.#userKey, legacyVersion));
        if (legacy) return parsePreferences(JSON.parse(legacy));
      }
    } catch {
      // Hardened browsers can deny storage; safe defaults keep the map usable.
    }
    return defaults();
  }

  schedule(value: MapPreferences, immediate = false): void {
    this.#pending = value;
    if (immediate) return this.flush();
    window.clearTimeout(this.#saveTimer);
    this.#saveTimer = window.setTimeout(() => this.flush(), 250);
  }

  flush(): void {
    window.clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    const pending = this.#pending;
    this.#pending = undefined;
    if (!pending) return;
    try {
      window.localStorage.setItem(preferencesKey(this.#userKey), JSON.stringify(pending));
    } catch {
      // A full or denied store never changes map safety or availability.
    }
  }
}
