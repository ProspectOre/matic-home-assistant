import type { LayerChoice, WorkspaceIntent, WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";

// Layer choices live in this browser's map preferences (preferences.ts), keyed
// by robot entry. A new robot starts with room names and zones visible.
export const DEFAULT_LAYERS: LayerChoice = { trail: false, wifi: false, floorTypes: false, zones: true, labels: true };
const MAX_ROBOTS = 16;

export const parseLayerChoices = (value: unknown): Readonly<Record<string, LayerChoice>> => {
  if (!value || typeof value !== "object") return {};
  const choices = Object.entries(value).filter(([entryId, raw]) => entryId.length <= 128 && raw && typeof raw === "object")
    .map(([entryId, raw]) => {
      const { trail, wifi, floorTypes, zones, labels } = raw as Record<string, unknown>;
      return [entryId, { trail: trail === true, wifi: wifi === true, floorTypes: floorTypes === true,
        zones: zones !== false, labels: labels !== false }];
    });
  return Object.fromEntries(choices.slice(-MAX_ROBOTS));
};

export const shownLayers = (state: WorkspaceState): LayerChoice => ({
  trail: state.trail?.id === "live", wifi: Boolean(state.wifiSignal), floorTypes: Boolean(state.floorTypes),
  zones: state.zonesVisible !== false, labels: state.labelsVisible !== false,
});

/**
 * The choices once this intent has turned a layer on or off for the open
 * robot, or null when it changes none. Showing a past run's trail leaves the
 * live trail's choice alone.
 */
export const rememberLayer = (
  state: WorkspaceState,
  intent: WorkspaceIntent,
): Readonly<Record<string, LayerChoice>> | null => {
  const entryId = state.selection.entryId;
  if (!entryId) return null;
  const shown = shownLayers(state);
  const change: Partial<LayerChoice> | null = intent.type === "toggle-wifi-signal" ? { wifi: !shown.wifi }
    : intent.type === "toggle-floor-types" ? { floorTypes: !shown.floorTypes }
      : intent.type === "toggle-zones" ? { zones: !shown.zones }
        : intent.type === "toggle-labels" ? { labels: !shown.labels }
      : intent.type === "show-trail" && (intent.trail === "live" || (intent.trail === null && shown.trail))
        ? { trail: intent.trail === "live" } : null;
  if (!change) return null;
  const { [entryId]: saved, ...others } = state.layerChoices;
  // The open robot moves to the end, so the least recently changed ones drop first.
  return Object.fromEntries([...Object.entries(others).slice(1 - MAX_ROBOTS), [entryId, { ...DEFAULT_LAYERS, ...saved, ...change }]]);
};

/**
 * Puts back a robot's saved layers once its map is in, and again whenever the
 * user or robot changes, through the same intents the layer switches send. The
 * live trail also comes back once a past clean's trail, drawn in its place, is
 * gone or couldn't be read. Turning the layer off saves that choice first.
 */
export class LayerRestore {
  #restored = "";
  #drawn = false;
  readonly #unsubscribe: () => void;

  constructor(store: WorkspaceStore, route: (intent: WorkspaceIntent) => void) {
    this.#unsubscribe = store.subscribe((state) => {
      const entry = state.resources.entry;
      const key = `${state.owner?.userKey}\n${state.selection.entryId}`;
      if (state.trail) this.#drawn = true;
      else if (this.#drawn && state.dataMode === "live") {
        this.#drawn = false;
        if (key === this.#restored && state.layerChoices[entry?.entryId ?? ""]?.trail) route({ type: "show-trail", trail: "live" });
      }
      if (key === this.#restored) return;
      // Switching away forgets the restore even before the next map is in,
      // since the switch clears the layers and switching back must restore them.
      this.#restored = "";
      if (!state.owner || !state.optionalUiReady || !state.map.available
        || !entry || entry.entryId !== state.selection.entryId) return;
      this.#restored = key;
      const saved = state.layerChoices[entry.entryId] ?? DEFAULT_LAYERS;
      const shown = shownLayers(state);
      if (saved.wifi !== shown.wifi && (shown.wifi || entry.wifiHeatmapUrl)) route({ type: "toggle-wifi-signal" });
      if (saved.floorTypes !== shown.floorTypes && (shown.floorTypes || entry.floorTypesUrl)) route({ type: "toggle-floor-types" });
      if (saved.zones !== shown.zones) route({ type: "toggle-zones" });
      if (saved.labels !== shown.labels) route({ type: "toggle-labels" });
      if (saved.trail !== shown.trail && state.dataMode === "live") route({ type: "show-trail", trail: saved.trail ? "live" : null });
    });
  }

  dispose(): void {
    this.#unsubscribe();
  }
}
