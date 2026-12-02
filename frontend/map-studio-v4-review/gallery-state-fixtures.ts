import type {
  AreasCatalog,
  NextRunPreview,
  NextRunPreviewRoom,
  PlanRoom,
  PlansCatalog,
  RoomCadencePolicy,
  RoomCadenceProgress,
  SavedArea,
  SavedPlan,
} from "../map-studio-v4/backend-contracts";
import { type PlanView, type WorkspaceState } from "../map-studio-v4/contracts";
import { draftForPlan } from "../map-studio-v4/state";
import { syntheticAreas, syntheticPlans } from "./synthetic-fixtures";

export const requireFixture = <T>(value: T | undefined, name: string): T => {
  if (value === undefined) throw new Error(`Synthetic ${name} fixture is missing`);
  return value;
};

export const savedDailyPlan = (): SavedPlan => requireFixture(syntheticPlans().plans[0], "plan");

/** Your areas' catalog: the synthetic Entryway plus a mop area, a changed one and one that needs redrawing. */
export const galleryAreas = (): AreasCatalog => {
  const catalog = syntheticAreas();
  const entryway = requireFixture(catalog.areas[0], "area");
  return {
    ...catalog,
    areas: [
      entryway,
      { ...entryway, id: "dining", name: "Under the dining table", cleaningMode: "mop", circles: [{ x: 5.5, y: 2, radius: 0.4 }] },
      { ...entryway, id: "hallway", name: "Hallway rug", coverageSetting: "heavy_duty", status: "review", canRebind: true, circles: [{ x: 4.4, y: 4.2, radius: 0.3 }] },
      { ...entryway, id: "porch", name: "Porch mat", status: "stale", circles: [{ x: 7.5, y: 5.5, radius: 0.3 }] },
    ],
  };
};

/**
 * The synthetic catalog has four named rooms. Larger catalogs append plain
 * numbered rooms so limit states keep the same four named rooms first.
 */
export const galleryRooms = (count: number): PlansCatalog["rooms"] => {
  const named = syntheticPlans().rooms;
  return Array.from({ length: count }, (_, index) =>
    named[index] ?? { roomId: `room-${index + 1}`, name: `Room ${index + 1}` });
};

export const withPlans = (state: WorkspaceState, catalog: PlansCatalog): WorkspaceState => ({
  ...state,
  resources: {
    ...state.resources,
    plans: { status: "ready", value: catalog, problem: null },
  },
});

export const catalogWith = (
  plans: readonly SavedPlan[],
  overrides: Partial<PlansCatalog> = {},
): PlansCatalog => ({
  ...syntheticPlans(),
  plans,
  selectedPlan: plans[0]?.id ?? null,
  ...overrides,
});

export const openPlan = (
  state: WorkspaceState,
  plan: SavedPlan,
  planView: PlanView,
  catalog: PlansCatalog = catalogWith([plan]),
): WorkspaceState => ({
  ...withPlans(state, catalog),
  workflow: "plan",
  planView,
  selection: { ...state.selection, planId: plan.id },
  planDraft: draftForPlan(plan),
});

/** The preview steps of `rooms`, by their catalog names. */
export const previewRooms = (rooms: readonly PlanRoom[]): NextRunPreviewRoom[] => rooms.map((room) => ({
  roomId: room.roomId,
  name: syntheticPlans().rooms.find((candidate) => candidate.roomId === room.roomId)?.name ?? room.roomId,
  cleaningMode: room.cleaningMode,
  coverageSetting: room.coverageSetting,
  cadenceReasons: room.cadenceReasons ?? [],
}));

/** A ready preview of `rooms`; its steps are the rooms unless `overrides` add areas. */
export const previewFor = (
  rooms: readonly PlanRoom[],
  overrides: Partial<NextRunPreview> = {},
): NextRunPreview => ({ previewToken: "e".repeat(64), steps: previewRooms(rooms), missionBoundaries: [], blocker: null, ...overrides });

/** Replaces a plan's rooms and keeps its room order and next-run preview in step. */
export const planWithRooms = (
  plan: SavedPlan,
  rooms: readonly PlanRoom[],
  overrides: Partial<SavedPlan> = {},
): SavedPlan => ({
  ...plan,
  rooms,
  roomOrder: rooms.map((room) => room.roomId),
  nextRunPreview: previewFor(rooms),
  ...overrides,
});

// Custom areas in plans: the plans list sends each plan's run order as
// entries, a room or a custom area with its own settings and name.
export const roomEntry = (roomId: string) => ({ kind: "room" as const, roomId });
export const areaEntry = (area: SavedArea) => ({
  kind: "area" as const, areaId: area.id, name: area.name, cleaningMode: area.cleaningMode,
  coverageSetting: area.coverageSetting, smartStop: false,
});
export const areaStep = (area: SavedArea) => ({
  areaId: area.id, name: area.name, cleaningMode: area.cleaningMode, coverageSetting: area.coverageSetting, cadenceReasons: [],
});
export const galleryArea = (id: string): SavedArea => requireFixture(galleryAreas().areas.find((area) => area.id === id), "area");

/**
 * Daily clean with Entryway after Kitchen and the dining table last. Rooms
 * and areas never share a part, and each area is a part of its own, so the
 * next run has four parts.
 */
export const areasPlan = (runBehavior: SavedPlan["runBehavior"]): SavedPlan => {
  const daily = savedDailyPlan();
  const [kitchen, living, office] = previewRooms(daily.rooms);
  const entryway = galleryArea("entryway");
  const dining = galleryArea("dining");
  return {
    ...daily,
    runBehavior,
    entries: [roomEntry("room-a"), areaEntry(entryway), roomEntry("room-b"), roomEntry("room-c"), areaEntry(dining)],
    nextRunPreview: previewFor([], {
      // Synthetic history: dining has waited longest, followed by Office.
      steps: (runBehavior === "intelligent"
        ? [areaStep(dining), office, areaStep(entryway), living, kitchen]
        : [kitchen, areaStep(entryway), living, office, areaStep(dining)]).filter((step) => step !== undefined),
      missionBoundaries: runBehavior === "intelligent" ? [1, 2, 3] : [1, 2, 4],
    }),
    nextRunEstimateSeconds: null,
  };
};

/** "Spots": a plan of two custom areas and no rooms, in Saved order. */
export const spotsPlan = (): SavedPlan => {
  const entryway = galleryArea("entryway");
  const dining = galleryArea("dining");
  return {
    ...planWithRooms({ ...savedDailyPlan(), id: "spots", name: "Spots", runBehavior: "ordered" }, []),
    entries: [areaEntry(entryway), areaEntry(dining)],
    nextRunPreview: previewFor([], { steps: [areaStep(entryway), areaStep(dining)], missionBoundaries: [1] }),
    nextRunEstimateSeconds: null,
  };
};

/** The gallery's areas catalog beside a plans catalog. */
export const withAreas = (state: WorkspaceState): WorkspaceState => ({
  ...state,
  resources: { ...state.resources, areas: { status: "ready", value: galleryAreas(), problem: null } },
});

export const sharedCadencePolicy = (): RoomCadencePolicy => ({
  scope: "shared",
  mopEveryN: 3,
  coverageEveryN: 2,
  periodicCoverageSetting: "heavy_duty",
  doMopNext: false,
  doCoverageNext: false,
});

export const sharedCadenceProgress = (): RoomCadenceProgress => ({
  mopProgress: 1,
  coverageProgress: 1,
  mopDue: false,
  coverageDue: false,
  nextMopIn: 2,
  nextCoverageIn: 1,
  reasons: [],
});

export const patchFirstRoom = (plan: SavedPlan, patch: Partial<PlanRoom>): SavedPlan => {
  const [first, ...rest] = plan.rooms;
  return planWithRooms(plan, [{ ...requireFixture(first, "plan room"), ...patch }, ...rest]);
};

