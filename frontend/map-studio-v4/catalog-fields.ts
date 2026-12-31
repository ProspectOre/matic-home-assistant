// Shared wire fields for saved plans and areas. Neither reader loads the
// other catalog or any of its workflow code.
import {
  CLEANING_MODES, ContractError, MAX_ROOM_NAME_BYTES, boundedNumber, boundedString, objectValue,
  type CleaningMode, type MapRoom, type Unchecked,
} from "./backend-contracts";
import type * as wire from "./backend-schema";

const point = (value: unknown, code: string): readonly [number, number] => {
  if (!Array.isArray(value) || value.length !== 2) throw new ContractError(code);
  return [boundedNumber(value[0], -1_000_000, 1_000_000, code), boundedNumber(value[1], -1_000_000, 1_000_000, code)];
};

const boundary = (value: unknown, code: string): readonly (readonly [number, number])[] => {
  if (!Array.isArray(value) || value.length < 3 || value.length > 8192) throw new ContractError(code);
  return value.map((candidate) => point(candidate, code));
};

export const parseRooms = (value: unknown, includeBoundary: boolean): readonly MapRoom[] => {
  if (!Array.isArray(value) || value.length > 256) throw new ContractError("invalid-rooms");
  return value.map((candidate) => {
    const room: Unchecked<wire.MapRoom> = objectValue(candidate, "invalid-room");
    return {
      roomId: boundedString(room.room_id, 128, "invalid-room-id"),
      name: boundedString(room.name, MAX_ROOM_NAME_BYTES, "invalid-room-name", true),
      boundary: includeBoundary ? boundary(room.boundary, "invalid-room-boundary") : [],
    };
  });
};

export const parseCleaningMode = (value: unknown): CleaningMode => {
  if ((CLEANING_MODES as readonly unknown[]).includes(value)) return value as CleaningMode;
  throw new ContractError("invalid-cleaning-mode");
};

export const parseCoverage = (value: unknown): "quick" | "standard" | "heavy_duty" => {
  if (value === "quick" || value === "standard" || value === "heavy_duty") return value;
  throw new ContractError("invalid-coverage-setting");
};
