import type { CleaningMode, PlanRoom, RoomCadencePolicy } from "./backend-contracts";
import type { Translate } from "./plan-copy";

// Only derived draft policies carry an undo snapshot. An explicit frequency
// edit creates a new policy and takes precedence over the previous mode.
const originals = new WeakMap<RoomCadencePolicy, RoomCadencePolicy>();

export function roomModePatch(room: PlanRoom, cleaningMode: CleaningMode): Partial<PlanRoom> {
  if (!room.cadence) return { cleaningMode };
  const original = originals.get(room.cadence) ?? room.cadence;
  const dropMop = cleaningMode !== "vacuum" && (original.mopEveryN !== null || original.doMopNext);
  const dropRotation = cleaningMode === "mop" && (original.coverageEveryN !== null || original.doCoverageNext);
  if (!dropMop && !dropRotation) return { cleaningMode, cadence: original };

  // Never remove a rule from other plans that share the room defaults.
  const cadence: RoomCadencePolicy = {
    ...original, scope: "plan",
    ...(dropMop ? { mopEveryN: null, doMopNext: false } : {}),
    ...(dropRotation ? { coverageEveryN: null, periodicCoverageSetting: null, doCoverageNext: false } : {}),
  };
  originals.set(cadence, original);
  return { cleaningMode, cadence };
}

export function modeChangeNote(room: PlanRoom, t: Translate): string | null {
  const original = room.cadence && originals.get(room.cadence);
  if (!original) return null;
  if (original.scope === "shared") return t("v4_mode_private", "This room now uses plan settings. The shared routine stays the same.");
  return room.cleaningMode === "mop"
    ? t("v4_mode_mop_only", "The robot will mop every clean and skip vacuuming.")
    : t("v4_mode_combined", "The robot will vacuum and mop every clean.");
}
