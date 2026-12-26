import type { HassLike, WorkspaceState } from "../map-studio-v4/contracts";
import type { GalleryScenario } from "./gallery-scenarios";
import { syntheticEntry, syntheticPose, syntheticScene } from "./synthetic-fixtures";

/**
 * Matic Map for a Home Assistant user who is not an administrator. The
 * household view reads Home Assistant states and the live map, so each
 * scenario pairs a workspace state with the synthetic states its user
 * receives and a server that answers with the synthetic map.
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
  // Without administrator access the panel's own store holds no map, plan or queue.
  return {
    ...state,
    host: { ...state.host, administrator: false },
    coherence: "blocked",
    map: { ...state.map, available: false, exactPose: false },
    resources: { ...state.resources, entry: null, scene: { status: "idle", value: null, problem: null } },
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

/** What the synthetic server says about the live map; a test changes it. */
export interface HouseholdMapServer {
  /** The status every map request gets. */
  status: number;
  /** Replaces parts of the next answers. */
  answer: Record<string, unknown>;
  /** The paths read so far. */
  readonly reads: string[];
}

export const householdMapServer = (): HouseholdMapServer => ({ status: 200, answer: {}, reads: [] });

const readHouseholdMap = async (server: HouseholdMapServer, path: string): Promise<Response> => {
  server.reads.push(path);
  if (server.status !== 200) return new Response(null, { status: server.status });
  const entry = syntheticEntry();
  const pose = syntheticPose();
  if (path !== entry.sceneUrl) return Response.json({
    scene_url: entry.sceneUrl,
    map_revision: entry.mapRevision,
    scene_revision: entry.sceneRevision,
    map_scene_epoch: entry.mapSceneEpoch,
    map_floor_coherent: true,
    map_session_verified: true,
    map_session_key: entry.mapSessionKey,
    map_complete: true,
    map_truncated: false,
    ...server.answer,
    pose: {
      position: pose.position, heading: Math.PI / 4, source: pose.source, scene_revision: pose.sceneRevision, scene_epoch: pose.sceneEpoch,
      map_floor_coherent: true, map_session_key: pose.mapSessionKey, pose_age_seconds: 0.2, observed_at: null,
      ...server.answer.pose as object | undefined,
    },
  });
  return new Response(syntheticScene().buffer, { headers: {
    "Content-Type": "application/vnd.matic.slam-scene",
    ETag: "\"synthetic-scene\"",
    "X-Matic-Revision": String(server.answer.scene_revision ?? entry.mapRevision),
    "X-Matic-Floor-Coherent": "1",
  } });
};

const VACUUM = "vacuum.synthetic_robot";
const DEVICE = "synthetic-device";

export const householdHass = (
  scenario: HouseholdScenario,
  state: WorkspaceState,
  localize: HassLike["localize"],
  callService: (call: HouseholdCall) => Promise<unknown>,
  server: HouseholdMapServer,
): HassLike => {
  const entry = state.selection.entryId ?? "synthetic-entry";
  const camera = scenario === "household-map-off" ? {} : {
    "camera.synthetic_robot_map": { state: "idle", attributes: {
      matic_entry_id: entry, source: "local_room_map",
      entity_picture: "/api/camera_proxy/camera.synthetic_robot_map?token=synthetic",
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
      "button.synthetic_robot_run_weekday": { state: "unknown", attributes: { plan_id: "weekday", plan_name: "Weekday", plan_enabled: true } },
      "button.synthetic_robot_run_kitchen": { state: "unknown", attributes: { plan_id: "kitchen-plan", plan_name: "Kitchen after dinner", plan_enabled: true } },
      // A plan of custom areas only has no rooms to count, so only `plan_running` shows it.
      "sensor.synthetic_robot_rooms_cleaned_by_plans": { state: "3", attributes: {
        matic_entry_id: entry, plan_running: scenario === "household-areas-running" } },
      ...camera,
    },
    entities: {
      [VACUUM]: { device_id: DEVICE, platform: "matic_robot" },
      "button.synthetic_robot_run_weekday": { device_id: DEVICE, platform: "matic_robot", translation_key: "run_plan" },
      "button.synthetic_robot_run_kitchen": { device_id: DEVICE, platform: "matic_robot", translation_key: "run_plan" },
    },
    fetchWithAuth: (path) => readHouseholdMap(server, path),
    callService: (domain, service, data = {}, target = {}) => callService({ domain, service, data, target }),
  };
};
