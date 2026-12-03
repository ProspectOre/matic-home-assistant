import type * as wire from "./backend-schema";
import {
  boundedNumber,
  boundedString,
  ContractError,
  MAX_ROOM_NAME_BYTES,
  objectValue,
  type QueueSnapshot,
  type Unchecked,
} from "./backend-contracts";

/** Validates the private queue payload only when a live queue is requested. */
export const parseQueueSnapshot = (value: unknown): QueueSnapshot => {
  const root: Unchecked<wire.QueueSnapshot> = objectValue(value, "invalid-queue");
  if (!Array.isArray(root.rooms) || root.rooms.length > 256) {
    throw new ContractError("invalid-queue-rooms");
  }
  const source = root.source;
  if (source !== "robot" && source !== "executor" && source !== "current_room" && source !== "unavailable") {
    throw new ContractError("invalid-queue-source");
  }
  return {
    entryId: boundedString(root.entry_id, 128, "invalid-queue-entry"),
    runId: root.run_id === null ? null : boundedString(root.run_id, 128, "invalid-queue-run"),
    source,
    observedAt: root.observed_at === null ? null : boundedNumber(root.observed_at, 0, 9_999_999_999, "invalid-queue-time"),
    currentRoomId: root.current_room_id === null ? null : boundedString(root.current_room_id, 128, "invalid-queue-current-room"),
    rooms: root.rooms.map((candidate) => {
      const room: Unchecked<wire.QueueRoom> = objectValue(candidate, "invalid-queue-room");
      const mode = room.cleaning_mode;
      const setting = room.coverage_setting;
      if (mode !== null && mode !== "vacuum" && mode !== "mop" && mode !== "vacuum_and_mop") {
        throw new ContractError("invalid-queue-mode");
      }
      if (setting !== null && setting !== "quick" && setting !== "standard" && setting !== "heavy_duty") {
        throw new ContractError("invalid-queue-setting");
      }
      if (room.position !== "current" && room.position !== "waiting") {
        throw new ContractError("invalid-queue-position");
      }
      return {
        roomId: boundedString(room.room_id, 128, "invalid-queue-room-id"),
        name: boundedString(room.name, MAX_ROOM_NAME_BYTES, "invalid-queue-room-name", true),
        position: room.position,
        cleaningMode: mode,
        coverageSetting: setting,
      };
    }),
  };
};
