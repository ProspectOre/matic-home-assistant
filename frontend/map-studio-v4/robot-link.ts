import type { HassLike, WorkspaceState } from "./contracts";
import { hasStartingRobot } from "./hass-adapter";

/** A different robot's map can be ready before this vacuum has any HA state. */
export const robotPending = (state: WorkspaceState, hass: HassLike | undefined, entryId: string): boolean =>
  !state.robots.length || state.coherence === "booting" || state.coherence === "verifying"
  || !!state.resources.catalog.value?.some(entry => entry.entryId === entryId) || hasStartingRobot(hass);
