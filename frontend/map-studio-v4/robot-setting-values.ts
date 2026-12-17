import type { HassEntityLike, ReportedState, RobotSettingKey } from "./contracts";
import { formatDateTime } from "./localize";

type SettingSource = Pick<ReportedState, "robotSettings">;

const toggleValue = (entity: HassEntityLike): boolean | null =>
  entity.state === "on" ? true : entity.state === "off" ? false : null;

/** A Tiptoe time entity's "HH:MM:SS" as the "HH:MM" Matic Map edits; null while unknown. */
const timeSetting = (state: SettingSource, key: "tiptoe_start" | "tiptoe_end") => {
  const item = state.robotSettings[key];
  const value = item?.[1].state ?? "";
  return item ? { entityId: item[0], value: /^\d\d:\d\d:/u.test(value) ? value.slice(0, 5) : null } : null;
};

/** The Tiptoe switch with its `active` and `restoration_pending` attributes and its two times; null without the switch. */
export const tiptoeState = (state: SettingSource) => {
  const item = state.robotSettings.tiptoe;
  if (!item) return null;
  const attributes = item[1].attributes;
  return {
    entityId: item[0],
    enabled: toggleValue(item[1]),
    active: attributes?.active === true,
    restoring: attributes?.restoration_pending === true,
    // The reported hours belong to a plan room until they are put back.
    borrowed: attributes?.room_hours === true,
    start: timeSetting(state, "tiptoe_start"),
    end: timeSetting(state, "tiptoe_end"),
  };
};

/** A setting's entity and value, read the same way from the store and the projection. */
export const settingValue = (state: SettingSource | null, key: RobotSettingKey): { entityId: string; value: boolean | string | null } | null => {
  const item = state?.robotSettings[key];
  if (!state || !item) return null;
  return key === "tiptoe_start" || key === "tiptoe_end" ? timeSetting(state, key) : { entityId: item[0], value: toggleValue(item[1]) };
};

/** A robot-local "HH:MM" in Home Assistant's language, never shifted to another zone. */
export const formatClock = (value: string, language = "en"): string =>
  formatDateTime(`1970-01-01T${value}Z`, { language, timeZone: "UTC" }, { timeStyle: "short" });
