import type { HassLike, WorkspaceIntent } from "./contracts";
import { DEFAULT_LAYERS, shownLayers } from "./layer-choices";
import { forgetPhotoLink, photoLink } from "./photo-link";
import { robotPending } from "./robot-link";
import type { WorkspaceStore } from "./state";

// The first map paints before saved layers or a notification can switch the view.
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

/**
 * Opens Photos for the linked robot once its map is in or Matic Map stops
 * waiting for it; Photos then opens the photo, including a link that arrives
 * while it is open. Home Assistant can navigate an open panel to a new link,
 * so `check` runs on each route change too.
 */
export class PanelRestore {
  readonly #layers: LayerRestore;
  readonly #hass: () => HassLike | undefined;
  readonly #store: WorkspaceStore;
  readonly #route: (intent: WorkspaceIntent) => void;
  readonly #unsubscribe: () => void;

  constructor(store: WorkspaceStore, route: (intent: WorkspaceIntent) => void, hass: () => HassLike | undefined) {
    this.#layers = new LayerRestore(store, route);
    this.#hass = hass;
    this.#store = store;
    this.#route = route;
    this.#unsubscribe = store.subscribe(() => this.check());
  }

  check(): void {
    const link = photoLink();
    const state = this.#store.value;
    if (!link || !state.owner || !state.optionalUiReady) return;
    if (!state.robots.some((robot) => robot.entryId === link.entryId)) {
      // A removed robot's photos are gone with it.
      if (!robotPending(state, this.#hass(), link.entryId)) {
        forgetPhotoLink();
        if (!state.notice || state.notice.tone === "success") {
          this.#route({ type: "set-notice", notice: {
            tone: "info", key: "v4_photo_robot_missing", fallback: "Can't open this photo. Its robot is no longer connected to Home Assistant.",
          } });
        }
      }
      return;
    }
    if (state.selection.entryId !== link.entryId) return this.#route({ type: "select-entry", entryId: link.entryId });
    // Open Photos reads the link itself.
    if (state.resources.entry?.entryId !== link.entryId || state.workflow === "photos") return;
    this.#route({ type: "open-workflow", workflow: "photos" });
  }

  dispose(): void {
    this.#layers.dispose();
    this.#unsubscribe();
  }
}
