// Reads a pushed or polled pose. Only the transports, which load after the
// first map, need it.
import {
  boundedInteger, boundedString, boundedNumber, booleanValue, mapSessionKey, objectValue, selectedId, ContractError,
  type PoseModel, type Unchecked,
} from "./backend-contracts";
import type * as wire from "./backend-schema";

const point = (value: unknown, code: string): readonly [number, number] => {
  if (!Array.isArray(value) || value.length !== 2) throw new ContractError(code);
  return [
    boundedNumber(value[0], -1_000_000, 1_000_000, code),
    boundedNumber(value[1], -1_000_000, 1_000_000, code),
  ];
};

export const parsePose = (value: unknown): PoseModel => {
  const payload: Unchecked<wire.PoseUpdate> = objectValue(value, "invalid-pose");
  const rawPosition = payload.position;
  const position = rawPosition === null
    ? null
    : point(rawPosition, "invalid-pose-position");
  // The bounds reject NaN and infinities as well as ages outside the server's
  // freshness window (2 s ahead to 5 s behind).
  const age = payload.pose_age_seconds;
  return {
    position,
    source: boundedString(payload.source, 64, "invalid-pose-source"),
    sceneRevision: payload.scene_revision == null ? null
      : boundedInteger(payload.scene_revision, 0, Number.MAX_SAFE_INTEGER, "invalid-pose-revision"),
    sceneEpoch: selectedId(payload.scene_epoch, "invalid-scene-epoch"),
    floorCoherent: booleanValue(payload.map_floor_coherent, "invalid-pose-floor"),
    mapSessionKey: mapSessionKey(payload.map_session_key),
    ageSeconds: typeof age === "number" && age >= -2 && age <= 5 ? age : null,
    // An unreadable heading falls back to the plain dot instead of dropping
    // an otherwise valid position.
    heading: position !== null && typeof payload.heading === "number"
      && Math.abs(payload.heading) <= Math.PI + 1e-3
      ? payload.heading
      : null,
    observedAt: position !== null && typeof payload.observed_at === "number"
      && payload.observed_at > 0 && payload.observed_at < 4_102_444_800 ? payload.observed_at : null,
  };
};
