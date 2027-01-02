import type { LayerChoice, MapOverlay, WorkspaceIntent, WorkspaceState } from "./contracts";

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

// The Wi-Fi switch between cleans doesn't choose whether to show the next clean's passes.
export const mapOverlay = (state: WorkspaceState, wifi = Boolean(state.wifiSignal)): MapOverlay =>
  wifi ? "wifi" : state.coverageHidden ? "off" : "coverage";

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
  const change: Partial<LayerChoice> | null = intent.type === "set-map-overlay" ? { wifi: intent.overlay === "wifi" }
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
