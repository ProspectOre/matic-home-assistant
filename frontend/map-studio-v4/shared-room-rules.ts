import type { PlanRoom, PlansCatalog } from "./backend-contracts";

export const sharedRulePlans = (catalog: PlansCatalog | null | undefined, roomId: string) =>
  catalog?.plans.filter(plan => plan.rooms.some(room => room.roomId === roomId && room.cadence?.scope === "shared")) ?? [];

// Keep unassigned rules manageable after the last participating plan leaves.
export const canManageSharedRules = (room: PlanRoom | undefined, consumers: number) =>
  room && (!consumers || room.cadence?.scope === "shared");
