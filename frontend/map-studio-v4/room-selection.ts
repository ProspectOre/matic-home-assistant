import { MAX_ROOM_SEQUENCE_SIZE, notice } from "./contracts";
import type { WorkspaceState } from "./contracts";
import { canSelectRooms, type WorkspaceStore } from "./state";

const toggle = (state: WorkspaceState, roomId: string): WorkspaceState => {
  if (state.workflow !== "rooms" || !canSelectRooms(state)) return state;
  const selected = state.selection.roomIds.includes(roomId);
  if (!selected && state.selection.roomIds.length >= MAX_ROOM_SEQUENCE_SIZE) {
    return {
      ...state,
      notice: notice("info", "v4_room_limit_reached", "Up to {limit} rooms fit in one clean, so remove one to add another.", { limit: MAX_ROOM_SEQUENCE_SIZE }),
    };
  }
  return {
    ...state,
    selection: {
      ...state.selection,
      roomIds: selected
        ? state.selection.roomIds.filter((id) => id !== roomId)
        : [...state.selection.roomIds, roomId],
      roomSettings: selected
        ? state.selection.roomSettings.filter((room) => room.roomId !== roomId)
        : [...state.selection.roomSettings, {
          roomId,
          cleaningMode: state.selection.cleaningMode,
          coverageSetting: state.selection.coverageSetting,
          smartStop: false,
          smartStopThreshold: 50,
        }],
    },
  };
};

const commit = (store: WorkspaceStore, next: WorkspaceState): void => {
  if (next !== store.value) store.dispatch({
    type: "transition",
    selection: next.selection,
    notice: next.notice,
    manualRoomPreview: next.manualRoomPreview,
  });
};

/** Toggle a Rooms row or map room using the same whole-clean defaults. */
export const toggleRoom = (store: WorkspaceStore, roomId: string): void => {
  commit(store, toggle(store.value, roomId));
};

/** Add every remaining catalog room in order as one store update. */
export const selectAllRooms = (store: WorkspaceStore): void => {
  const state = store.value;
  if (state.workflow !== "rooms" || !canSelectRooms(state)) return;
  const existing = new Set(state.selection.roomIds);
  const rooms = state.resources.plans.value?.rooms ?? [];
  const added = [...new Set(rooms.map(({ roomId }) => roomId))].filter((roomId) => !existing.has(roomId));
  if (!added.length) return;
  if (state.selection.roomIds.length + added.length > MAX_ROOM_SEQUENCE_SIZE) {
    store.dispatch({ type: "result", notice: notice("info", "v4_room_limit_reached", "Up to {limit} rooms fit in one clean, so remove one to add another.", { limit: MAX_ROOM_SEQUENCE_SIZE }) });
    return;
  }
  let next = state;
  for (const roomId of added) next = toggle(next, roomId);
  commit(store, next);
};
