import type * as wire from "./backend-schema";
import {
  boundedNumber,
  boundedString,
  type CleaningMode,
  ContractError,
  type CoverageSetting,
  MAX_ROOM_NAME_BYTES,
  objectValue,
  type QueueSnapshot,
  type Unchecked,
} from "./backend-contracts";

const mode = (value: unknown): CleaningMode | null => {
  if (value !== null && value !== "vacuum" && value !== "mop" && value !== "vacuum_and_mop") {
    throw new ContractError("invalid-queue-mode");
  }
  return value;
};

const coverage = (value: unknown): CoverageSetting | null => {
  if (value !== null && value !== "quick" && value !== "standard" && value !== "heavy_duty") {
    throw new ContractError("invalid-queue-setting");
  }
  return value;
};

/** Validates the private queue payload only when a live queue is requested. */
export const parseQueueSnapshot = (value: unknown): QueueSnapshot => {
  const root: Unchecked<wire.QueueSnapshot> = objectValue(value, "invalid-queue");
  if (!Array.isArray(root.steps) || root.steps.length > 256) {
    throw new ContractError("invalid-queue-steps");
  }
  if (!Array.isArray(root.areas) || root.areas.length > 256) {
    throw new ContractError("invalid-queue-areas");
  }
  if (!Array.isArray(root.past) || root.past.length > 256) {
    throw new ContractError("invalid-queue-past");
  }
  const source = root.source;
  if (source !== "robot" && source !== "executor" && source !== "current_room" && source !== "unavailable") {
    throw new ContractError("invalid-queue-source");
  }
  const revision = root.queue_revision;
  if ((source === "robot" || source === "executor") && (typeof revision !== "string" || !/^[rp][a-f0-9]{64}$/u.test(revision))) {
    throw new ContractError("invalid-queue-revision");
  }
  return {
    ...(typeof revision === "string" ? {revision} : {}),
    entryId: boundedString(root.entry_id, 128, "invalid-queue-entry"),
    runId: root.run_id === null ? null : boundedString(root.run_id, 128, "invalid-queue-run"),
    source,
    observedAt: root.observed_at === null ? null : boundedNumber(root.observed_at, 0, 9_999_999_999, "invalid-queue-time"),
    currentRoomId: root.current_room_id === null ? null : boundedString(root.current_room_id, 128, "invalid-queue-current-room"),
    steps: root.steps.map((candidate) => {
      const step: Unchecked<wire.QueueStep> = objectValue(candidate, "invalid-queue-step");
      if (step.kind !== "room" && step.kind !== "area") throw new ContractError("invalid-queue-kind");
      if (step.position !== "current" && step.position !== "waiting") {
        throw new ContractError("invalid-queue-position");
      }
      if (step.source !== "robot" && step.source !== "executor" && step.source !== "current_room") {
        throw new ContractError("invalid-queue-step-source");
      }
      return {
        kind: step.kind,
        id: boundedString(step.id, 128, "invalid-queue-step-id"),
        name: boundedString(step.name, MAX_ROOM_NAME_BYTES, "invalid-queue-step-name", true),
        position: step.position,
        source: step.source,
        cleaningMode: mode(step.cleaning_mode),
        coverageSetting: coverage(step.coverage_setting),
      };
    }),
    areas: root.areas.map((candidate) => {
      const area: Unchecked<wire.QueueArea> = objectValue(candidate, "invalid-queue-area");
      return {
        id: boundedString(area.id, 128, "invalid-queue-area-id"),
        name: boundedString(area.name, MAX_ROOM_NAME_BYTES, "invalid-queue-area-name", true),
        cleaningMode: mode(area.cleaning_mode),
        coverageSetting: coverage(area.coverage_setting),
      };
    }),
    past: root.past.map((candidate) => {
      const item: Unchecked<wire.QueuePast> = objectValue(candidate, "invalid-queue-past-item");
      if (item.kind !== "room" && item.kind !== "area") throw new ContractError("invalid-queue-kind");
      return {
        kind: item.kind,
        id: boundedString(item.id, 128, "invalid-queue-past-id"),
        name: boundedString(item.name, MAX_ROOM_NAME_BYTES, "invalid-queue-past-name", true),
        confirmed: item.confirmed === true,
        cleaningMode: mode(item.cleaning_mode),
        coverageSetting: coverage(item.coverage_setting),
      };
    }),
  };
};
