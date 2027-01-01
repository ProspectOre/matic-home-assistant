import type { WorkspaceState } from "./contracts";

/** Zones belong to the current live map and follow its Layers switch. */
export const visibleZones = (state: WorkspaceState) =>
  state.zonesVisible !== false && state.dataMode === "live" && state.selection.floorId === "current"
    ? state.resources.areas.value?.zones : undefined;

const noRooms: ReadonlySet<string> = new Set();

/** Lower-cased names of the rooms the current workflow has selected. */
export const selectedRoomNames = (state: WorkspaceState): ReadonlySet<string> => {
  const ids = state.workflow === "plan" ? state.planDraft.rooms.map((room) => room.roomId)
    : state.workflow === "rooms" ? state.selection.roomIds : null;
  if (!ids?.length) return noRooms;
  const rooms = state.resources.plans.value?.rooms || state.resources.areas.value?.rooms || [];
  const selectedRoomIds = new Set(ids);
  const selectedNames = new Set<string>();
  for (const room of rooms) {
    if (selectedRoomIds.has(room.roomId)) selectedNames.add(room.name.toLocaleLowerCase());
  }
  return selectedNames;
};
