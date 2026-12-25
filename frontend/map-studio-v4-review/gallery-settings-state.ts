import type { RobotDetails, RobotSettingAction, RobotSettings, WorkspaceState } from "../map-studio-v4/contracts";
import { catalogActionNotices } from "../map-studio-v4/catalog-action-notices";
import type { GalleryScenario } from "./gallery-scenarios";

interface TiptoeFixture {
  readonly childLock?: boolean;
  readonly enabled?: boolean;
  readonly active?: boolean;
  readonly restoring?: boolean;
}

const entity = (state: string, attributes: Readonly<Record<string, unknown>>) => ({ state, attributes: { matic_entry_id: "synthetic-entry", ...attributes } });

/**
 * The setting entities as Home Assistant reports them: Double-pass mopping
 * off, Tiptoe on from 10:00 PM to 7:00 AM robot time, not quiet now. While a
 * restore fails, the Tiptoe switch is unknown and the time entities are
 * unavailable, so they carry no attributes and Matic Map does not see them.
 */
export const gallerySettings = ({ childLock = false, enabled = true, active = false, restoring = false }: TiptoeFixture = {}): RobotSettings => ({
  cleaning_mode: ["select.synthetic_cleaning_mode", entity("vacuum", { matic_setting: "cleaning_mode", options: ["vacuum", "mop", "vacuum_and_mop"] })],
  coverage_setting: ["select.synthetic_coverage", entity("standard", { matic_setting: "coverage_setting", options: ["quick", "standard", "heavy_duty"] })],
  deep_mop: ["switch.synthetic_deep_mop", entity("off", { matic_setting: "deep_mop" })],
  water_flow: ["number.synthetic_water_flow", entity("1.0", { matic_setting: "water_flow", min: 0.5, max: 2, step: 0.1, unit_of_measurement: "×" })],
  pet_waste_avoidance: ["switch.synthetic_pet_waste_avoidance", entity("on", { matic_setting: "pet_waste_avoidance" })],
  child_lock: ["switch.synthetic_child_lock", entity(childLock ? "on" : "off", { matic_setting: "child_lock" })],
  ...restoring ? {
    tiptoe: ["switch.synthetic_tiptoe", entity("unknown", { matic_setting: "tiptoe", active: null, restoration_pending: true })],
  } : {
    tiptoe: ["switch.synthetic_tiptoe", entity(enabled ? "on" : "off", { matic_setting: "tiptoe", active, restoration_pending: false, room_hours: false })],
    tiptoe_start: ["time.synthetic_tiptoe_start", entity("22:00:00", { matic_setting: "tiptoe_start" })],
    tiptoe_end: ["time.synthetic_tiptoe_end", entity("07:00:00", { matic_setting: "tiptoe_end" })],
  },
});

const withTiptoe = (state: WorkspaceState, fixture: TiptoeFixture): WorkspaceState =>
  ({ ...state, robotSettings: gallerySettings(fixture) });

/** The firmware, its check status and the calendar of the robot's schedules, as Home Assistant reports them. */
export const GALLERY_DETAILS: RobotDetails = {
  firmware: ["update.synthetic_firmware", entity("off", { matic_detail: "firmware", installed_version: "1.2.3" })],
  firmware_check: ["sensor.synthetic_firmware_check", entity("compatible", { matic_detail: "firmware_check" })],
  schedules: ["calendar.synthetic_schedules", entity("off", { matic_detail: "schedules" })],
};

/** Robot settings states: Tiptoe off, quiet now, saving, unconfirmed and restore pending. */
export const gallerySettingsState = (scenario: GalleryScenario, state: WorkspaceState, createState: (scenario: GalleryScenario) => WorkspaceState): WorkspaceState | null => {
  const robot = { ...state, workflow: "robot" as const };
  switch (scenario) {
    case "robot-tiptoe-off":
      return withTiptoe(robot, { enabled: false });
    case "robot-tiptoe-active":
      return withTiptoe(robot, { active: true });
    case "home-tiptoe-active":
      return withTiptoe(createState("ready"), { active: true });
    case "robot-tiptoe-saving":
      return { ...robot, command: "pending", pendingAction: "setting:tiptoe_end" };
    case "robot-tiptoe-unconfirmed":
      return { ...robot, notice: catalogActionNotices.settingFailed };
    case "robot-child-lock-on":
      return withTiptoe(robot, { childLock: true });
    case "robot-bag-full":
      return { ...robot, robotAlert: "bag_full" };
    case "robot-bag-missing":
      return { ...robot, robotAlert: "bag_missing" };
    case "robot-tiptoe-restoring":
      return withTiptoe(robot, { restoring: true });
    default:
      return null;
  }
};

/** Simulated settings writes: the entity reports the new value at once. */
export const setGallerySetting = (state: WorkspaceState, action: RobotSettingAction): WorkspaceState => {
  const item = state.robotSettings[action.setting];
  if (!item) return state;
  const value = typeof action.value === "boolean" ? action.value ? "on" : "off" : action.setting.startsWith("tiptoe_") ? `${action.value}:00` : action.value;
  return { ...state, robotSettings: { ...state.robotSettings, [action.setting]: [item[0], { ...item[1], state: value }] } };
};
