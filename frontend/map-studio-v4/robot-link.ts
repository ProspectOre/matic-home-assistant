import type { HassLike, WorkspaceState } from "./contracts";
import { isStarting } from "./hass-adapter";

/** Map verification and discovery of another vacuum finish independently. */
export const robotPending = (state: WorkspaceState, hass: HassLike | undefined, entryId: string): boolean => {
  if (!hass?.states || hass.connected === false) return true;
  const { catalog } = state.resources;
  if (state.host.administrator && state.host.connected && state.host.robotConnected
    && (catalog.status === "loading" || catalog.status === "idle")) return true;
  if (catalog.value?.some(entry => entry.entryId === entryId)) return true;
  // The household view has no catalog. After startup, only a registered
  // device for this entry can make a missing vacuum worth waiting for.
  const starting = hass.config?.state !== "RUNNING";
  if (starting && !state.robots.length) return true;
  return Object.entries(hass.entities ?? {}).some(([id, entity]) => isStarting(hass, id)
    && (starting || !!(entity.device_id && hass.devices?.[entity.device_id]?.config_entries?.includes(entryId))));
};
