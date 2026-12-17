import type { HassLike, WorkspaceState } from "../map-studio-v4/contracts";
import type { GalleryScenario } from "./gallery-scenarios";

/**
 * Matic Map for a Home Assistant user who is not an administrator. The
 * household view reads Home Assistant states, so each scenario pairs a
 * workspace state with the synthetic states its user receives.
 */
export const HOUSEHOLD_SCENARIOS = ["household", "household-cleaning", "household-paused", "household-map-off", "household-plan-running", "household-areas-running"] as const;
export type HouseholdScenario = typeof HOUSEHOLD_SCENARIOS[number];

export const isHouseholdScenario = (scenario: GalleryScenario): scenario is HouseholdScenario =>
  (HOUSEHOLD_SCENARIOS as readonly string[]).includes(scenario);

export const householdState = (
  scenario: GalleryScenario,
  create: (scenario: GalleryScenario) => WorkspaceState,
): WorkspaceState | null => {
  if (!isHouseholdScenario(scenario)) return null;
  const state = create(scenario === "household-cleaning" ? "cleaning" : scenario === "household-paused" ? "paused" : "ready");
  // Without administrator access the panel reads no map, plan or queue.
  return {
    ...state,
    host: { ...state.host, administrator: false },
    coherence: "blocked",
    map: { ...state.map, available: false, exactPose: false },
    resources: { ...state.resources, scene: { status: "idle", value: null, problem: null } },
    ...(scenario === "household-cleaning" ? { batteryPercent: 64, robotRun: { percent: 40, remainingSeconds: 1500, phase: null } } : {}),
    // A saved plan between legs: the robot reports docked, the history sensor a running run.
    ...(scenario === "household-plan-running"
      ? { lastRun: { runId: "synthetic-run", outcome: "running", completedRoomCount: 1, roomCount: 3 } } : {}),
  };
};

/** A recorded Home Assistant action call. */
export interface HouseholdCall {
  readonly domain: string;
  readonly service: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly target: Readonly<Record<string, unknown>>;
}

const VACUUM = "vacuum.synthetic_robot";
const DEVICE = "synthetic-device";

export const householdHass = (
  scenario: HouseholdScenario,
  state: WorkspaceState,
  localize: HassLike["localize"],
  callService: (call: HouseholdCall) => Promise<unknown>,
): HassLike => {
  const entry = state.selection.entryId ?? "synthetic-entry";
  const camera = scenario === "household-map-off" ? {} : {
    "camera.synthetic_robot_map": { state: "idle", attributes: {
      matic_entry_id: entry, source: "local_room_map",
      entity_picture: "/api/camera_proxy/camera.synthetic_robot_map?token=synthetic",
    } },
    // Never shown: the 3D photo map stays an administrator's.
    "camera.synthetic_robot_3d_photo_map": { state: "idle", attributes: {
      matic_entry_id: entry, source: "local_robot_slam",
      entity_picture: "/api/camera_proxy/camera.synthetic_robot_3d_photo_map?token=synthetic",
    } },
  };
  return {
    connected: true,
    language: "en",
    user: { id: "synthetic-household", is_admin: false },
    ...(localize ? { localize } : {}),
    states: {
      [VACUUM]: { state: state.activity === "paused" ? "paused" : state.activity === "cleaning" ? "cleaning" : "docked",
        attributes: { matic_entry_id: entry, battery_level: state.batteryPercent } },
      "select.synthetic_robot_default_cleaning_plan": { state: "Weekday", attributes: { options: ["Weekday", "Kitchen after dinner"] } },
      // A plan of custom areas only has no rooms to count, so only `plan_running` shows it.
      "sensor.synthetic_robot_rooms_cleaned_by_plans": { state: "3", attributes: {
        matic_entry_id: entry, plan_running: scenario === "household-areas-running" } },
      ...camera,
    },
    entities: {
      [VACUUM]: { device_id: DEVICE, platform: "matic_robot" },
      "select.synthetic_robot_default_cleaning_plan": { device_id: DEVICE, platform: "matic_robot", translation_key: "saved_cleaning_plan" },
    },
    callService: (domain, service, data = {}, target = {}) => callService({ domain, service, data, target }),
  };
};
