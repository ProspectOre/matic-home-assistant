import type { WorkspaceState } from "./contracts";

/** Lower-cased names of the rooms selected by the open workflow. */
export const selectedRoomNames = (state: WorkspaceState): Set<string> => {
  const rooms = state.resources.plans.value?.rooms || state.resources.areas.value?.rooms || [];
  const selectedRoomIds = new Set(state.workflow === "plan"
    ? state.planDraft.rooms.map((room) => room.roomId)
    : state.workflow === "rooms" ? state.selection.roomIds : []);
  const names = new Set<string>();
  for (const room of rooms) if (selectedRoomIds.has(room.roomId)) names.add(room.name.toLocaleLowerCase());
  return names;
};
