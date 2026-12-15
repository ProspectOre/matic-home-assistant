import { entryFloorKey, entryMissionKey } from "./backend-contracts";
import { MAX_ROOM_SEQUENCE_SIZE, type AdmittedManualRoomPreview, type WorkspaceState } from "./contracts";

/** Stable input identity; map pixel revisions do not invalidate a room preview. */
export const manualRoomPreviewKey = (state: WorkspaceState): string | null => {
  const entry = state.resources.entry;
  const entryId = state.selection.entryId;
  if (!entry || !entryId || entry.entryId !== entryId || state.selection.roomIds.length === 0
    || state.selection.roomIds.length > MAX_ROOM_SEQUENCE_SIZE) return null;
  const rooms = state.selection.roomIds.map((roomId) => {
    const settings = state.selection.roomSettings.find((room) => room.roomId === roomId);
    if (!settings) return null;
    return [roomId, settings.cleaningMode, settings.coverageSetting, settings.smartStop === true, settings.smartStopThreshold ?? 50];
  });
  if (rooms.some((room) => room === null)) return null;
  return JSON.stringify([
    entryId,
    state.dataMode,
    state.selection.floorId,
    state.selection.historyId,
    state.draftFloorOrdinal,
    state.draftMapSessionKey,
    entry.selectedFloorOrdinal,
    entry.mapFloorOrdinal,
    entry.mapFloorCoherent,
    entry.mapSessionVerified,
    entry.mapSessionKey,
    state.selection.useRoomSchedule,
    rooms,
  ]);
};

/** The single admission check shared by motion, primary-action, and UI paths. */
export const admittedManualRoomPreview = (state: WorkspaceState): AdmittedManualRoomPreview | null => {
  const admitted = state.manualRoomPreview.status === "ready" ? state.manualRoomPreview.value : null;
  const entry = state.resources.entry;
  if (!admitted || !entry || admitted.key !== manualRoomPreviewKey(state)
    || admitted.generation !== state.generation
    || admitted.preview.entryId !== state.selection.entryId
    || admitted.floorKey !== entryFloorKey(entry)
    || admitted.missionKey !== entryMissionKey(entry)) return null;
  return admitted;
};
