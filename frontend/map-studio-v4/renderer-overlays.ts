import type { SceneModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { topView } from "./state";

/** Zones belong to the current live map and follow its Layers switch. */
export const visibleZones = (state: WorkspaceState) =>
  state.zonesVisible !== false && state.dataMode === "live" && state.selection.floorId === "current"
    ? state.resources.areas.value?.zones : undefined;

/** Room colors replace the photo wherever the map shows the top view. */
export const roomColours = (state: WorkspaceState | null): boolean =>
  !!state && topView(state) === "top" && state.appearance === "rooms";

/**
 * A trail is drawn only over the map session it was recorded on
 * (run_history.py); a past run's trail only while Cleaning history is open.
 */
export const trailVisible = (state: WorkspaceState): boolean => {
  const trail = state.trail;
  return !!trail && state.dataMode === "live" && (trail.id === "live" || state.workflow === "runs")
    && trail.mapSessionKey === state.resources.entry?.mapSessionKey;
};

/**
 * Why the map needs the layers chunk: "now" for a layer the user turned on,
 * "soon" for the outlines every map draws and the live map's layer toggles,
 * which wait for the first map to be admitted so its first frames carry the
 * startup graph alone.
 */
export const layersNeeded = (state: WorkspaceState, scene: SceneModel | null): "now" | "soon" | null => {
  const live = state.dataMode === "live" && state.selection.floorId === "current";
  if (state.seen || trailVisible(state) || (state.workflow === "photos" && state.photoMarks)
    || (live && !state.floor.readOnly && (state.wifiSignal || state.floorTypes))) return "now";
  return state.optionalUiReady && state.map.available && (live
    || scene?.metadata.rooms.length
      && (state.labelsVisible || roomColours(state) || (state.workflow === "plan" && state.planDraft.rooms.length || state.workflow === "rooms" && state.selection.roomIds.length))) ? "soon" : null;
};
