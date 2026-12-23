import { MAX_ROOM_SEQUENCE_SIZE, type PlanDraft, type WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { draftForPlan } from "./state";

/** Plan names are unique whatever their case, and hold up to 128 characters (`save_plan`). */
const copyName = (state: WorkspaceState, name: string, t: Translate): string => {
  const taken = new Set(state.resources.plans.value?.plans.map((plan) => plan.name.trim().toLocaleLowerCase(state.locale)));
  for (let number = 1; ; number += 1) {
    const copy = (source: string) => number === 1 ? t("v4_plan_copy_name", "Copy of {name}", { name: source })
      : t("v4_plan_copy_name_numbered", "Copy of {name} ({number})", { name: source, number });
    const over = copy(name).length - 128;
    const result = copy(over > 0 ? name.slice(0, -over).trimEnd() : name);
    if (!taken.has(result.toLocaleLowerCase(state.locale))) return result;
  }
};

/** A plan saved before the room limit can hold more than a new plan may. */
export const tooLargeToDuplicate = ({ planDraft, resources }: WorkspaceState): boolean => {
  const rooms = new Set(resources.plans.value?.rooms.map((room) => room.roomId));
  return planDraft.rooms.filter((room) => rooms.has(room.roomId)).length > MAX_ROOM_SEQUENCE_SIZE;
};

/**
 * The open saved plan as a new draft. Rooms the map no longer has stay out,
 * since a new plan can't be saved with them, and each room starts its cleaning
 * routine's count over: progress belongs to the plan that earned it.
 */
export const duplicateDraft = (state: WorkspaceState, t: Translate): Partial<PlanDraft> | null => {
  const catalog = state.resources.plans.value;
  const plan = catalog?.plans.find((candidate) => candidate.id === state.planDraft.id);
  if (!catalog || !plan) return null;
  const { id: _id, dirty: _dirty, name, rooms, areas, occupancySensors, ...rules } = draftForPlan(plan);
  const mapped = (id: string): boolean => catalog.rooms.some(({ roomId }) => roomId === id);
  const known = rooms.map((room) => mapped(room.roomId));
  return {
    ...rules,
    occupancySensors: Object.fromEntries(Object.entries(occupancySensors).filter(([roomId]) => mapped(roomId))),
    name: copyName(state, name.trim(), t),
    rooms: rooms.filter((_, index) => known[index]).map((room) => {
      const { cadenceProgress: _progress, cadenceReasons: _reasons, dailyLimit: _limit, ...settings } = room;
      return settings;
    }),
    areas: areas.map((area) => ({ ...area, slot: known.slice(0, area.slot).filter(Boolean).length })),
  };
};
