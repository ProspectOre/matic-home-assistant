import type {
  AreasCatalog,
  NextRunPreviewStep,
  PlanRoom,
  PlansCatalog,
  SavedArea,
  SavedPlan,
} from "../map-studio-v4/backend-contracts";
import type { WorkspaceState } from "../map-studio-v4/contracts";
import { draftForPlan } from "../map-studio-v4/state";
import type { GalleryScenario } from "./gallery-scenarios";
import { syntheticAreas, syntheticPlans, syntheticScene, type SyntheticRoom } from "./synthetic-fixtures";

/**
 * A lived-in house rather than the four-room stage: eight rooms with the
 * names people give them, saved plans of every kind (one with a room the
 * Matic app removed, one with a very long name, one paused), custom areas
 * and a run in progress. Home Assistant data that real users have and
 * the shorter fixtures never show.
 */
export const HOUSE_SCENARIOS = ["house-plans", "house-plan-run", "house-plan-edit", "house-plan-running"] as const;
export type HouseScenario = typeof HOUSE_SCENARIOS[number];

export const isHouseScenario = (scenario: GalleryScenario): scenario is HouseScenario =>
  (HOUSE_SCENARIOS as readonly string[]).includes(scenario);

const square = (x1: number, y1: number, x2: number, y2: number) =>
  [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] as const;

const HOUSE: readonly SyntheticRoom[] = [
  { roomId: "kitchen", name: "Kitchen", boundary: square(0.5, 0.5, 2.8, 3.2) },
  { roomId: "dining", name: "Dining room", boundary: square(2.9, 0.5, 5, 3.2) },
  { roomId: "living", name: "Living room", boundary: square(5.1, 0.5, 8.5, 3.2) },
  { roomId: "powder", name: "Downstairs half bath", boundary: square(0.5, 3.4, 2, 6.5) },
  { roomId: "office", name: "Home office", boundary: square(2.1, 3.4, 4.2, 6.5) },
  { roomId: "hall", name: "Hallway", boundary: square(4.3, 3.4, 5.4, 6.5) },
  { roomId: "primary", name: "Primary bedroom", boundary: square(5.5, 3.4, 7.2, 6.5) },
  { roomId: "guest", name: "Guest bedroom", boundary: square(7.3, 3.4, 8.5, 6.5) },
];

const floorBand = (x: number, y: number): number => {
  const index = HOUSE.findIndex((room) => {
    const [[left = 0, top = 0] = [], , [right = 0, bottom = 0] = []] = room.boundary;
    return x * 0.05 >= left && x * 0.05 <= right && y * 0.05 >= top && y * 0.05 <= bottom;
  });
  return Math.max(index, 0) % 4;
};

const name = (roomId: string): string => HOUSE.find((room) => room.roomId === roomId)?.name ?? roomId;

const room = (roomId: string, overrides: Partial<PlanRoom> = {}): PlanRoom => ({
  roomId, cleaningMode: "vacuum", coverageSetting: "standard", ...overrides,
});

const step = (planRoom: PlanRoom): NextRunPreviewStep => ({
  roomId: planRoom.roomId,
  name: name(planRoom.roomId),
  cleaningMode: planRoom.cleaningMode,
  coverageSetting: planRoom.coverageSetting,
  cadenceReasons: planRoom.cadenceReasons ?? [],
});

const planOf = (
  base: SavedPlan,
  id: string,
  planName: string,
  rooms: readonly PlanRoom[],
  overrides: Partial<SavedPlan> = {},
): SavedPlan => ({
  ...base,
  id,
  name: planName,
  rooms,
  roomOrder: rooms.map((planRoom) => planRoom.roomId),
  nextRunPreview: { previewToken: "e".repeat(64), steps: rooms.filter((planRoom) => HOUSE.some((known) => known.roomId === planRoom.roomId)).map(step), missionBoundaries: [], blocker: null },
  nextRunEstimateSeconds: 600 * rooms.length,
  ...overrides,
});

const houseAreas = (): AreasCatalog => {
  const [seed] = syntheticAreas().areas as readonly [SavedArea];
  const area = (id: string, areaName: string, x: number, y: number, extra: Partial<SavedArea> = {}): SavedArea =>
    ({ ...seed, id, name: areaName, circles: [{ x, y, radius: 0.35 }], ...extra });
  return {
    ...syntheticAreas(),
    rooms: HOUSE.map((known) => ({ ...known, boundary: known.boundary.map((point) => [...point] as const) })),
    areas: [
      area("entryway", "Entryway mat", 4.6, 5.6),
      area("pets", "Under the dining table and pet bowls", 3.9, 2.4, { cleaningMode: "mop" }),
      area("rug", "Hall rug", 4.8, 4.6, { status: "review", canRebind: true }),
    ],
  };
};

const houseCatalog = (): PlansCatalog => {
  const base = syntheticPlans().plans[0] as SavedPlan;
  const daily = planOf(base, "daily", "Daily clean", [room("kitchen"), room("dining"), room("living"), room("hall", { cadenceReasons: ["mop_due"] })]);
  const morning = planOf(base, "morning", "Weekday morning before work and the school run", [room("kitchen", { smartStop: true, smartStopThreshold: 80 }), room("living"), room("hall"), room("office", { coverageSetting: "quick" })], { runBehavior: "ordered" });
  // The Matic app removed the Sunroom after this plan was saved.
  const weekend = planOf(base, "weekend", "Weekend deep clean", [
    room("kitchen", { cleaningMode: "vacuum_and_mop", coverageSetting: "heavy_duty" }), room("dining", { cleaningMode: "vacuum_and_mop" }),
    room("living", { coverageSetting: "heavy_duty" }), room("powder", { cleaningMode: "mop" }), room("office"), room("hall"),
    room("primary", { coverageSetting: "heavy_duty" }), room("guest"), room("sunroom"),
  ], {
    runBehavior: "ordered",
    nextRunPreview: {
      previewToken: "e".repeat(64),
      steps: ["kitchen", "dining", "living", "powder", "office", "hall", "primary", "guest"].map((roomId) => step(room(roomId))),
      missionBoundaries: [],
      blocker: null,
      missingRooms: [{ roomId: "sunroom", name: "Sunroom", matchRoomId: null }],
    },
  });
  const bedrooms = planOf(base, "bedrooms", "Bedrooms", [room("primary"), room("guest")]);
  const guestReady = planOf(base, "guest-ready", "Guest ready", [room("guest", { cleaningMode: "vacuum_and_mop" }), room("powder", { cleaningMode: "mop" })], { enabled: false });
  return { ...syntheticPlans(), rooms: HOUSE.map(({ roomId, name: roomName }) => ({ roomId, name: roomName })), selectedPlan: "daily", plans: [daily, morning, weekend, bedrooms, guestReady] };
};

/** The house with its plans, areas and map, on `workflow`. */
const houseState = (state: WorkspaceState): WorkspaceState => {
  const catalog = houseCatalog();
  return {
    ...state,
    floor: { ...state.floor, displayName: "Main floor" },
    homePins: { status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "plan", id: "weekend" }] },
    resources: {
      ...state.resources,
      scene: { status: "ready", value: syntheticScene(HOUSE, floorBand), problem: null },
      plans: { status: "ready", value: catalog, problem: null },
      areas: { status: "ready", value: houseAreas(), problem: null },
    },
    selection: { ...state.selection, planId: "daily" },
    planDraft: draftForPlan(catalog.plans[0] as SavedPlan),
  };
};

export const houseScenarioState = (
  scenario: GalleryScenario,
  create: (scenario: GalleryScenario) => WorkspaceState,
): WorkspaceState | null => {
  if (!isHouseScenario(scenario)) return null;
  const state = houseState(create("ready"));
  const plans = state.resources.plans.value as PlansCatalog;
  const open = (planId: string, planView: "run" | "edit"): WorkspaceState => ({
    ...state,
    workflow: "plan",
    planView,
    selection: { ...state.selection, planId },
    planDraft: draftForPlan(plans.plans.find((plan) => plan.id === planId) as SavedPlan),
  });
  switch (scenario) {
    case "house-plans":
      return { ...state, workflow: "plans" };
    case "house-plan-run":
      return open("weekend", "run");
    case "house-plan-edit":
      return open("weekend", "edit");
    case "house-plan-running":
      return {
        ...state,
        workflow: "plans",
        activity: "cleaning",
        currentArea: "Dining room",
        lastRun: { runId: "house-run", outcome: "running", completedRoomCount: 1, roomCount: 4, smartStopEnabled: false,
          target: { kind: "room", id: "dining", name: "Dining room" } },
        resources: {
          ...state.resources,
          queue: { status: "ready", problem: null, value: {
            entryId: state.selection.entryId as string, runId: "house-run", source: "executor", observedAt: 1_800_000_000, currentRoomId: "dining", areas: [],
            past: [{ kind: "room", id: "kitchen", name: "Kitchen", confirmed: true, cleaningMode: "vacuum", coverageSetting: "standard" }],
            steps: [
              { kind: "room", id: "dining", name: "Dining room", position: "current", source: "executor", cleaningMode: "vacuum", coverageSetting: "standard" },
              { kind: "room", id: "living", name: "Living room", position: "waiting", source: "executor", cleaningMode: "vacuum", coverageSetting: "standard" },
              { kind: "room", id: "hall", name: "Hallway", position: "waiting", source: "executor", cleaningMode: "vacuum", coverageSetting: "standard" },
            ],
          } },
        },
      };
  }
};
