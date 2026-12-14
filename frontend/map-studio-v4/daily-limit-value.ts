import type { DailyRoomLimit } from "./backend-contracts";

/** Undefined means no confirmed choice. Null is an explicit unlimited room. */
export const dailyLimitValue = (daily?: DailyRoomLimit): number | null | undefined =>
  daily?.reason === "room_identity_unconfirmed" || daily?.reason === "invalid_policy"
    ? undefined : daily?.limit ?? null;
