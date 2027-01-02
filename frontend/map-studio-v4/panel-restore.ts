import type { WorkspaceIntent } from "./contracts";
import { DEFAULT_LAYERS, mapOverlay, shownLayers } from "./layer-choices";
import type { WorkspaceStore } from "./state";

export { PoseMotion } from "./pose-motion";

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
      if (saved.wifi !== shown.wifi && (shown.wifi || entry.wifiHeatmapUrl)) {
        route({ type: "set-map-overlay", overlay: mapOverlay(state, saved.wifi) });
      }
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
