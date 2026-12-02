import { normalizeCamera } from "./camera-preferences";
import type { CameraPreference, LayerChoice, MapAppearance, MapQuality, MapView, WorkspaceState } from "./contracts";
import { parseLayerChoices } from "./layer-choices";


export interface MapPreferences {
  readonly version: 4;
  readonly view: MapView;
  readonly appearance: MapAppearance;
  readonly labels: boolean;
  readonly quality: MapQuality;
  readonly cameras: Readonly<Partial<Record<MapView, CameraPreference>>>;
  readonly cameraKey: string | null;
  readonly layers: Readonly<Record<string, LayerChoice>>;
}

const defaults = (): MapPreferences => ({
  version: 4,
  view: "three",
  appearance: "photo",
  labels: true,
  quality: "auto",
  cameras: {},
  cameraKey: null,
  layers: {},
});

const identityFor = (userKey: string): string => {
  const safe = userKey.replaceAll(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
  return safe || "local-user";
};

export const preferencesKey = (userKey: string, version = 4): string =>
  `matic-map-studio:v${version}:${identityFor(userKey)}`;

const cameraPreference = (value: unknown): CameraPreference | null => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const keys = ["yaw", "pitch", "zoom", "targetX", "targetZ"] as const;
  if (!keys.every((key) => typeof raw[key] === "number" && Number.isFinite(raw[key]))) {
    return null;
  }
  return normalizeCamera(raw as unknown as CameraPreference);
};

export const parsePreferences = (value: unknown): MapPreferences => {
  const fallback = defaults();
  if (!value || typeof value !== "object") return fallback;
  const raw = value as Record<string, unknown>;
  const rawView = raw.view === "three" || raw.view === "top" || raw.view === "rooms"
    ? raw.view
    : fallback.view;
  const view: MapView = rawView === "rooms" ? "top" : rawView;
  const quality: MapQuality = raw.quality === "auto"
    || raw.quality === "efficient"
    || raw.quality === "balanced"
    || raw.quality === "maximum"
    ? raw.quality
    : fallback.quality;
  const rawCameras = raw.cameras && typeof raw.cameras === "object"
    ? raw.cameras as Record<string, unknown>
    : {};
  const cameras: Partial<Record<MapView, CameraPreference>> = {};
  for (const name of ["three", "top"] as const) {
    const parsed = cameraPreference(rawCameras[name]);
    if (parsed) cameras[name] = parsed;
  }
  return {
    version: 4,
    view,
    appearance: raw.appearance === "rooms" || raw.appearance === "photo"
      ? raw.appearance
      : fallback.appearance,
    labels: typeof raw.labels === "boolean" ? raw.labels : fallback.labels,
    quality,
    cameras,
    cameraKey: typeof raw.cameraKey === "string" && raw.cameraKey.length <= 1024 ? raw.cameraKey : null,
    layers: parseLayerChoices(raw.layers),
  };
};

/** What the store keeps of the map display; the Home presentation outlasts a task's forced view. */
export const preferencesOf = (state: WorkspaceState): MapPreferences => ({
  version: 4,
  view: state.homePresentation?.view ?? state.view,
  appearance: state.homePresentation?.appearance ?? state.appearance,
  labels: state.labelsVisible,
  quality: state.quality,
  cameras: state.cameras,
  cameraKey: state.cameraKey,
  layers: state.layerChoices,
});

export const samePreferences = (a: MapPreferences, b: MapPreferences): boolean =>
  (Object.keys(a) as (keyof MapPreferences)[]).every((key) => a[key] === b[key]);

export class PreferenceStore {
  #userKey = "local-user";
  #saveTimer: number | null = null;
  #pending: { key: string; value: MapPreferences } | null = null;
  #snapshot: MapPreferences | null = null;

  adopt(snapshot: MapPreferences): void {
    this.#snapshot = snapshot;
  }

  observe(state: WorkspaceState): void {
    if (!state.owner) return;
    const next = preferencesOf(state);
    const previous = this.#snapshot;
    this.#snapshot = next;
    if (previous && !samePreferences(previous, next)) this.schedule(next);
  }

  load(userKey: string): MapPreferences {
    this.#flush();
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

  schedule(value: MapPreferences): void {
    if (this.#saveTimer !== null) window.clearTimeout(this.#saveTimer);
    this.#pending = { key: preferencesKey(this.#userKey), value };
    this.#saveTimer = window.setTimeout(() => this.#flush(), 250);
  }

  #flush(): void {
    if (this.#saveTimer !== null) window.clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    const pending = this.#pending;
    this.#pending = null;
    if (!pending) return;
    try {
      window.localStorage.setItem(pending.key, JSON.stringify(pending.value));
    } catch {
      // A full or denied store never changes map safety or availability.
    }
  }

  dispose(): void {
    this.#flush();
  }

}
