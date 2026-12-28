import { householdState } from "./gallery-household";
import { houseScenarioState } from "./gallery-house";
import { draftSteps } from "../map-studio-v4/plan-copy";
import { parseWifiSignal } from "../map-studio-v4/wifi-signal";
import { liveCameraKey } from "../map-studio-v4/camera-preferences";
import type {
  AreasCatalog,
  NextRunPreview,
  NextRunPreviewRoom,
  NextRunPreviewStep,
  PlanRoom,
  PlansCatalog,
  RoomCadencePolicy,
  RoomCadenceProgress,
  SavedArea,
  SavedPlan,
} from "../map-studio-v4/backend-contracts";
import { notice, type PlanView, type WorkspaceState } from "../map-studio-v4/contracts";
import { draftForPlan, initialWorkspaceState } from "../map-studio-v4/state";
import {
  syntheticAreaFloorToken,
  syntheticAreas,
  syntheticEntry,
  syntheticHistory,
  syntheticPlans,
  syntheticPose,
  syntheticRuns,
  syntheticScene,
  syntheticTrail,
} from "./synthetic-fixtures";
import { galleryLiveCleanState } from "./gallery-live-clean-state";
import { galleryActivityState } from "./gallery-activity-state";
import { GALLERY_DETAILS, gallerySettings, gallerySettingsState } from "./gallery-settings-state";
import { withGalleryRoomPreview } from "./gallery-room-preview";
export { withGalleryRoomPreview } from "./gallery-room-preview";
import type { GalleryScenario } from "./gallery-scenarios";

const verified = (): WorkspaceState => ({
  ...initialWorkspaceState(),
  robotSettings: gallerySettings(),
  robotDetails: GALLERY_DETAILS,
  coherence: "current",
  activity: "docked",
  batteryPercent: 92,
  robots: [{ entryId: "synthetic-entry", label: "Robot" }],
  host: {
    connected: true,
    administrator: true,
    robotConnected: true,
    robotCount: 1,
  },
  floor: {
    classifiedCount: 2,
    displayName: "House",
    readOnly: false,
  },
  map: {
    available: true,
    complete: true,
    floorCoherent: true,
    sessionVerified: true,
    exactPose: true,
  },
  resources: {
    catalog: { status: "ready", value: [syntheticEntry()], problem: null },
    entry: syntheticEntry(),
    scene: { status: "ready", value: syntheticScene(), problem: null },
    pose: { status: "ready", value: syntheticPose(), problem: null },
    history: { status: "ready", value: syntheticHistory(), problem: null },
    plans: { status: "ready", value: syntheticPlans(), problem: null },
    queue: { status: "idle", value: null, problem: null },
    areas: { status: "ready", value: syntheticAreas(), problem: null },
    runs: { status: "ready", value: syntheticRuns(), problem: null },
  },
  // A user whose default plan was seeded as their first home shortcut.
  homePins: { status: "ready", pins: [{ kind: "plan", id: "daily" }] },
  selection: {
    ...initialWorkspaceState().selection,
    entryId: "synthetic-entry",
    planId: "daily",
  },
  planDraft: {
    ...initialWorkspaceState().planDraft,
    id: "daily",
    name: "Daily clean",
    rooms: syntheticPlans().plans[0]?.rooms || [],
  },
});

const requireFixture = <T>(value: T | undefined, name: string): T => {
  if (value === undefined) throw new Error(`Synthetic ${name} fixture is missing`);
  return value;
};

const savedDailyPlan = (): SavedPlan => requireFixture(syntheticPlans().plans[0], "plan");

/** Your areas' catalog: the synthetic Entryway plus a mop area, a changed one and one that needs redrawing. */
const galleryAreas = (): AreasCatalog => {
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
const galleryRooms = (count: number): PlansCatalog["rooms"] => {
  const named = syntheticPlans().rooms;
  return Array.from({ length: count }, (_, index) =>
    named[index] ?? { roomId: `room-${index + 1}`, name: `Room ${index + 1}` });
};

const withPlans = (state: WorkspaceState, catalog: PlansCatalog): WorkspaceState => ({
  ...state,
  resources: {
    ...state.resources,
    plans: { status: "ready", value: catalog, problem: null },
  },
});

const catalogWith = (
  plans: readonly SavedPlan[],
  overrides: Partial<PlansCatalog> = {},
): PlansCatalog => ({
  ...syntheticPlans(),
  plans,
  ...overrides,
});

const openPlan = (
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
const previewRooms = (rooms: readonly PlanRoom[]): NextRunPreviewRoom[] => rooms.map((room) => ({
  roomId: room.roomId,
  name: syntheticPlans().rooms.find((candidate) => candidate.roomId === room.roomId)?.name ?? room.roomId,
  cleaningMode: room.cleaningMode,
  coverageSetting: room.coverageSetting,
  cadenceReasons: room.cadenceReasons ?? [],
}));

/** A ready preview of `rooms`; its steps are the rooms unless `overrides` add areas. */
const previewFor = (
  rooms: readonly PlanRoom[],
  overrides: Partial<NextRunPreview> = {},
): NextRunPreview => ({ previewToken: "e".repeat(64), steps: previewRooms(rooms), missionBoundaries: [], blocker: null, ...overrides });

/** Replaces a plan's rooms and keeps its room order and next-run preview in step. */
const planWithRooms = (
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
const roomEntry = (roomId: string) => ({ kind: "room" as const, roomId });
const areaEntry = (area: SavedArea) => ({
  kind: "area" as const, areaId: area.id, name: area.name, cleaningMode: area.cleaningMode,
  coverageSetting: area.coverageSetting, smartStop: false,
});
const areaStep = (area: SavedArea) => ({
  areaId: area.id, name: area.name, cleaningMode: area.cleaningMode, coverageSetting: area.coverageSetting, cadenceReasons: [],
});
const galleryArea = (id: string): SavedArea => requireFixture(galleryAreas().areas.find((area) => area.id === id), "area");

/**
 * Daily clean with Entryway after Kitchen and the dining table last. Rooms
 * and areas never share a part, and each area is a part of its own, so the
 * next run has four parts.
 */
const areasPlan = (runBehavior: SavedPlan["runBehavior"]): SavedPlan => {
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
const spotsPlan = (): SavedPlan => {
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
const withAreas = (state: WorkspaceState): WorkspaceState => ({
  ...state,
  resources: { ...state.resources, areas: { status: "ready", value: galleryAreas(), problem: null } },
});

const sharedCadencePolicy = (): RoomCadencePolicy => ({
  scope: "shared",
  mopEveryN: 3,
  coverageEveryN: 2,
  periodicCoverageSetting: "heavy_duty",
  doMopNext: false,
  doCoverageNext: false,
});

const sharedCadenceProgress = (): RoomCadenceProgress => ({
  mopProgress: 1,
  coverageProgress: 1,
  mopDue: false,
  coverageDue: false,
  nextMopIn: 2,
  nextCoverageIn: 1,
  reasons: [],
});

const patchFirstRoom = (plan: SavedPlan, patch: Partial<PlanRoom>): SavedPlan => {
  const [first, ...rest] = plan.rooms;
  return planWithRooms(plan, [{ ...requireFixture(first, "plan room"), ...patch }, ...rest]);
};

export const galleryWifiSurvey = () => parseWifiSignal({
  enabled: true,
  cell_size: 0.5,
  cells: [
    { x: 1.25, y: 1.25, size: 0.5, dbm: -49, samples: 3, updated_at: 1_800_000_000 },
    { x: 2.25, y: 1.25, size: 0.5, dbm: -77, samples: 2, updated_at: 1_800_000_000 },
  ],
  rooms: [{ name: "Kitchen", dbm: -60, weakest: -77, samples: 5 }],
});

export const createGalleryState = (scenario: GalleryScenario): WorkspaceState => {
  const base = verified();
  const state = { ...base, cameraKey: liveCameraKey(base) };
  const activityState = galleryActivityState(scenario, state, createGalleryState) ?? galleryLiveCleanState(scenario, state)
    ?? householdState(scenario, createGalleryState) ?? houseScenarioState(scenario, createGalleryState);
  if (activityState) return activityState;
  const settingsState = gallerySettingsState(scenario, state, createGalleryState);
  if (settingsState) return settingsState;
  switch (scenario) {
    case "ready": {
      const history = syntheticRuns();
      return { ...state, resources: { ...state.resources, runs: {
        status: "ready", value: { ...history, runs: history.runs.slice(1) }, problem: null,
      } } };
    }
    case "wifi-survey": {
      const entry = { ...syntheticEntry(), wifiHeatmapUrl: "/api/matic_robot/wifi_heatmap/synthetic" };
      return { ...state, wifiSignal: galleryWifiSurvey(), resources: { ...state.resources, entry,
        catalog: { ...state.resources.catalog, value: [entry] } } };
    }
    case "cleaning":
      return { ...state, activity: "cleaning", currentArea: "Kitchen" };
    case "cleaning-live-queue":
      return {
        ...state,
        activity: "cleaning",
        currentArea: "Kitchen",
        lastRun: { runId: "gallery-run", outcome: "running", completedRoomCount: 0, roomCount: 2,
          smartStopEnabled: true, target: { kind: "room", id: "room-a", name: "Kitchen" } },
        resources: { ...state.resources, queue: { status: "ready", problem: null, value: {
          entryId: state.selection.entryId!, runId: "gallery-run", source: "robot",
          observedAt: 1_800_000_000, currentRoomId: "room-a", areas: [], past: [], steps: [
            { kind: "room", id: "room-a", name: "Kitchen", position: "current", source: "robot", cleaningMode: "vacuum", coverageSetting: "standard" },
            { kind: "room", id: "room-b", name: "Living room", position: "waiting", source: "robot", cleaningMode: "mop", coverageSetting: "heavy_duty" },
          ],
        } } },
      };
    case "cleaning-area-queue":
      // A plan run on its custom area, with a room and another area after it.
      return {
        ...state,
        activity: "cleaning",
        currentArea: "Entryway",
        lastRun: { runId: "gallery-run", outcome: "running", completedRoomCount: 1, roomCount: 2,
          smartStopEnabled: false, target: { kind: "area", id: "area-entry", name: "Entryway" } },
        resources: { ...state.resources, queue: { status: "ready", problem: null, value: {
          entryId: state.selection.entryId!, runId: "gallery-run", source: "executor",
          observedAt: 1_800_000_000, currentRoomId: null,
          past: [{ kind: "room", id: "room-a", name: "Kitchen", confirmed: true, cleaningMode: "vacuum", coverageSetting: "standard" }],
          steps: [
            { kind: "area", id: "area-entry", name: "Entryway", position: "current", source: "executor", cleaningMode: "vacuum", coverageSetting: "standard" },
            { kind: "room", id: "room-c", name: "Office", position: "waiting", source: "executor", cleaningMode: "vacuum", coverageSetting: "quick" },
            { kind: "area", id: "area-rug", name: "Hall rug", position: "waiting", source: "executor", cleaningMode: "mop", coverageSetting: "standard" },
          ],
          areas: [
            { id: "area-entry", name: "Entryway", cleaningMode: "vacuum", coverageSetting: "standard" },
            { id: "area-rug", name: "Hall rug", cleaningMode: "mop", coverageSetting: "standard" },
          ],
        } } },
      };
    case "cleaning-between-rooms":
      // A run stays shown after one room is confirmed and before the next starts.
      return { ...state, activity: "cleaning", currentArea: null,
        lastRun: { runId: "gallery-run", outcome: "running", completedRoomCount: 1, roomCount: 3 } };
    case "paused":
      return { ...state, activity: "paused" };
    case "returning":
      return { ...state, activity: "returning" };
    case "recharging":
      return { ...state, activity: "recharging", batteryPercent: 18 };
    case "rooms":
      return { ...state, workflow: "rooms" };
    case "draw":
      return {
        ...state,
        workflow: "draw",
        areaDraftFloorToken: syntheticAreaFloorToken,
        // A fresh draw from home with three strokes down; a redraw is reached
        // from area-review-rebind's Redraw.
        areaDraft: { ...state.areaDraft, id: null, name: "", status: "new", canRebind: false, dirty: false },
        selection: { ...state.selection, areaId: null },
        draw: {
          ...state.draw,
          dirty: true,
          strokeCount: 3,
          circles: syntheticAreas().areas[0]?.circles || [],
        },
      };
    case "draw-points": {
      // The same fresh draw with the Points tool chosen.
      const fresh = createGalleryState("draw");
      return { ...fresh, draw: { ...fresh.draw, tool: "outline" } };
    }
    case "draw-saved":
      // Redrawing the saved Entryway, dirty: the effects tests' subject.
      return {
        ...state,
        workflow: "draw",
        areaDraft: { ...state.areaDraft, id: "entryway", name: "Entryway", status: "current" },
        selection: { ...state.selection, areaId: "entryway" },
        draw: { ...state.draw, dirty: true, strokeCount: 3, circles: syntheticAreas().areas[0]?.circles || [] },
      };
    case "draw-redraw": {
      // Just after Redraw from the saved Entryway's review: its outline is on
      // the map and nothing has changed yet (Done, not Save area).
      const redraw = createGalleryState("draw-saved");
      return { ...redraw, draw: { ...redraw.draw, dirty: false, strokeCount: 0 } };
    }
    case "transition":
      return {
        ...state,
        coherence: "verifying",
        activity: "unknown",
        map: {
          available: false,
          complete: false,
          floorCoherent: false,
          sessionVerified: false,
          exactPose: false,
        },
      };
    // A robot problem leaves the map current; the alert sensor names it.
    case "problem":
      return { ...state, activity: "problem", robotAlert: "bag_full" };
    case "ha-offline":
      return {
        ...state,
        coherence: "degraded",
        host: { ...state.host, connected: false },
        map: { ...state.map, exactPose: false },
      };
    case "robot-offline":
      return {
        ...state,
        coherence: "degraded",
        host: { ...state.host, robotConnected: false },
        map: { ...state.map, exactPose: false },
      };
    case "empty":
      return {
        ...state,
        coherence: "unavailable",
        host: { ...state.host, robotConnected: false, robotCount: 0 },
        map: { ...state.map, available: false, exactPose: false },
      };
    case "unsupported":
      return {
        ...state,
        coherence: "blocked",
        map: { available: false, complete: false, floorCoherent: false, sessionVerified: false, exactPose: false },
        resources: {
          ...state.resources,
          entry: state.resources.entry
            ? { ...state.resources.entry, health: "unsupported", mapFloorCoherent: false, mapSessionVerified: false,
              mapSessionKey: null, mapBlockReason: "bootstrap_empty", mapComplete: false }
            : null,
          scene: { status: "idle", value: null, problem: null },
        },
      };
    case "multi-robot":
      return {
        ...state,
        host: { ...state.host, robotCount: 2 },
        robots: [
          { entryId: "synthetic-entry", label: "Robot" },
          { entryId: "synthetic-entry-two", label: "Second robot" },
        ],
      };
    case "plans": {
      // The picker's line 3 kinds: due work, a blocked run, a paused plan.
      const saved = savedDailyPlan();
      // Two rooms share mop due work, so the line joins them.
      const daily = planWithRooms(saved, saved.rooms.map((room, index): PlanRoom => index === 0
        ? { ...room, cadenceReasons: ["mop_due", "coverage_due"] }
        : index === 1 ? { ...room, cadenceReasons: ["mop_due"] } : room));
      const weekend = planWithRooms(
        { ...daily, id: "weekend", name: "Weekend refresh" },
        [
          { roomId: "room-b", cleaningMode: "vacuum_and_mop", coverageSetting: "heavy_duty" },
          { roomId: "room-d", cleaningMode: "vacuum", coverageSetting: "standard" },
        ],
        { runBehavior: "ordered", nextRunPreview: previewFor([], { blocker: "cadence_progress_unverified" }) },
      );
      const guest = planWithRooms(
        { ...daily, id: "guest", name: "Guest prep", enabled: false },
        [{ roomId: "room-c", cleaningMode: "vacuum", coverageSetting: "quick" }],
      );
      return {
        ...withPlans(state, catalogWith([daily, weekend, guest])),
        workflow: "plans",
      };
    }
    case "plan-saved-intelligent":
      return openPlan(state, savedDailyPlan(), "run");
    case "plan-saved-ordered": {
      const daily = savedDailyPlan();
      const byId = new Map(daily.rooms.map((room) => [room.roomId, room]));
      const ordered = ["room-c", "room-a", "room-b"].flatMap((roomId) => {
        const room = byId.get(roomId);
        return room ? [room] : [];
      });
      return openPlan(state, planWithRooms(daily, ordered, { runBehavior: "ordered" }), "run");
    }
    case "plan-run-paused":
      return openPlan(state, {
        ...savedDailyPlan(),
        enabled: false,
        nextRunPreview: previewFor([], { blocker: "plan_disabled" }),
        nextRunEstimateSeconds: null,
      }, "run");
    case "plan-run-blocked": {
      const rooms = savedDailyPlan().rooms.map((room, index): PlanRoom => index === 1
        ? { ...room, cadenceReasons: ["mop_progress_unverified"] }
        : room);
      return openPlan(state, planWithRooms(savedDailyPlan(), rooms, {
        nextRunPreview: previewFor([], { blocker: "cadence_progress_unverified" }),
        nextRunEstimateSeconds: null,
      }), "run");
    }
    case "plan-run-room-missing": {
      // A map edit in the Matic app re-created the plan's last room with a
      // new ID: the run skips it and Edit offers the room now on the map.
      const recreated = requireFixture(syntheticPlans().rooms[3], "room");
      const rooms = [...savedDailyPlan().rooms, {
        roomId: "room-gone", cleaningMode: "vacuum", coverageSetting: "quick",
        cadence: { ...sharedCadencePolicy(), scope: "plan", mopEveryN: null, coverageEveryN: 3 }, cadenceReasons: [],
      } satisfies PlanRoom];
      return openPlan(state, planWithRooms(savedDailyPlan(), rooms, {
        nextRunPreview: previewFor(savedDailyPlan().rooms, {
          missingRooms: [{ roomId: "room-gone", name: recreated.name, matchRoomId: recreated.roomId }],
        }),
      }), "run");
    }
    case "plan-edit-ordered":
      return openPlan(state, { ...savedDailyPlan(), runBehavior: "ordered" }, "edit");
    case "plan-new":
      return {
        ...withPlans(state, catalogWith([savedDailyPlan()])),
        workflow: "plan",
        planView: "edit",
        selection: { ...state.selection, planId: null },
        planDraft: initialWorkspaceState().planDraft,
      };
    case "plan-dirty": {
      const edited = openPlan(state, savedDailyPlan(), "edit");
      return {
        ...edited,
        planDraft: {
          ...edited.planDraft,
          dirty: true,
          rooms: [
            ...edited.planDraft.rooms,
            { roomId: "room-d", cleaningMode: "vacuum", coverageSetting: "standard" },
          ],
        },
      };
    }
    case "plan-cadence-shared": {
      const plan = patchFirstRoom(savedDailyPlan(), {
        cadence: sharedCadencePolicy(),
        cadenceProgress: sharedCadenceProgress(),
      });
      const catalog = catalogWith([plan]);
      return {
        ...openPlan(state, plan, "edit", {
          ...catalog,
          rooms: catalog.rooms.map((room) => room.roomId === "room-a"
            ? { ...room, sharedCadence: sharedCadencePolicy(), sharedCadenceProgress: sharedCadenceProgress() }
            : room),
        }),
        expandedRoom: "room-a",
      };
    }
    case "plan-cadence-blocked": {
      const rooms = savedDailyPlan().rooms.map((room, index): PlanRoom => index === 0
        ? {
          ...room,
          cadence: { ...sharedCadencePolicy(), scope: "plan", coverageEveryN: null, periodicCoverageSetting: null },
          cadenceReasons: ["invalid_cadence_policy", "mop_progress_unverified"],
        }
        : room);
      return {
        ...openPlan(state, planWithRooms(savedDailyPlan(), rooms, {
          nextRunPreview: previewFor([], { blocker: "invalid_cadence_policy" }),
        }), "edit"),
        expandedRoom: "room-a",
      };
    }
    case "plan-schedule-available":
    case "plan-schedule-joining": {
      // Office has a shared schedule this plan doesn't use yet.
      const catalog = catalogWith([savedDailyPlan()]);
      const available = {
        ...openPlan(state, savedDailyPlan(), "edit", {
          ...catalog,
          rooms: catalog.rooms.map((room) => room.roomId === "room-c"
            ? { ...room, sharedCadence: sharedCadencePolicy(), sharedCadenceProgress: sharedCadenceProgress() }
            : room),
        }),
        expandedRoom: "room-c",
      };
      return scenario === "plan-schedule-available" ? available : {
        ...available,
        planDraft: {
          ...available.planDraft,
          dirty: true,
          rooms: available.planDraft.rooms.map((room) => room.roomId === "room-c" ? { ...room, cadence: sharedCadencePolicy() } : room),
        },
      };
    }
    case "plan-schedule-conflict": {
      // A vacuum rotation left on a mop-only room.
      const plan = patchFirstRoom(savedDailyPlan(), {
        cleaningMode: "mop",
        cadence: { ...sharedCadencePolicy(), scope: "plan", mopEveryN: null, coverageEveryN: 3 },
        cadenceReasons: ["coverage_requires_vacuum"],
      });
      return { ...openPlan(state, plan, "edit"), expandedRoom: "room-a" };
    }
    case "plan-legacy-oversized": {
      const catalogRooms = galleryRooms(101);
      const rooms = catalogRooms.map((room): PlanRoom => ({
        roomId: room.roomId,
        cleaningMode: "vacuum",
        coverageSetting: "standard",
      }));
      const plan = planWithRooms(savedDailyPlan(), rooms, {
        nextRunPreview: previewFor([], { blocker: "plan_room_limit" }),
      });
      return openPlan(state, plan, "edit", catalogWith([plan], { rooms: catalogRooms }));
    }
    case "area-review-new":
      return {
        ...state,
        workflow: "areaReview",
        areaDraftFloorToken: syntheticAreaFloorToken,
        areaDraft: { ...state.areaDraft, id: null, name: "", status: "new", canRebind: false, dirty: false },
        selection: { ...state.selection, areaId: null },
        draw: {
          ...state.draw,
          dirty: true,
          strokeCount: 3,
          circles: syntheticAreas().areas[0]?.circles || [],
        },
      };
    case "area-review-saved": {
      // The saved Entryway reopened from Custom areas: nothing to fix.
      const area = requireFixture(syntheticAreas().areas[0], "area");
      return {
        ...state,
        workflow: "areaReview",
        areaDraft: {
          ...state.areaDraft,
          id: area.id,
          name: area.name,
          cleaningMode: area.cleaningMode,
          coverageSetting: area.coverageSetting,
          status: "current",
          canRebind: false,
          dirty: false,
        },
        selection: { ...state.selection, areaId: area.id },
        draw: { ...state.draw, dirty: false, strokeCount: 0, circles: area.circles },
      };
    }
    case "area-review-stale": {
      // The saved Entryway can't be used on this map: redraw is the one fix.
      const review = createGalleryState("area-review-rebind");
      const areas = review.resources.areas.value;
      return {
        ...review,
        resources: {
          ...review.resources,
          areas: {
            ...review.resources.areas,
            value: areas ? { ...areas, areas: areas.areas.map((area) => ({ ...area, status: "stale", canRebind: false })) } : null,
          },
        },
        areaDraft: { ...review.areaDraft, status: "stale", canRebind: false },
      };
    }
    case "area-review-rebind": {
      const areas = syntheticAreas();
      const area = requireFixture(areas.areas[0], "area");
      return {
        ...state,
        workflow: "areaReview",
        resources: {
          ...state.resources,
          areas: {
            status: "ready",
            problem: null,
            value: { ...areas, areas: [{ ...area, status: "review", canRebind: true }] },
          },
        },
        areaDraft: {
          ...state.areaDraft,
          id: area.id,
          name: area.name,
          cleaningMode: area.cleaningMode,
          coverageSetting: area.coverageSetting,
          status: "review",
          canRebind: true,
          dirty: false,
        },
        selection: { ...state.selection, areaId: area.id },
        draw: { ...state.draw, dirty: false, strokeCount: 0, circles: area.circles },
      };
    }
    case "robot":
      return { ...state, workflow: "robot" };
    // Robot settings belong to the space they were opened from: Plans keeps
    // its tab and Back names it.
    case "robot-from-plans":
      return { ...state, workflow: "robot", robotReturn: "plans" };
    // With a second robot, robot settings lead with the Robot choice.
    case "robot-robots":
      return { ...createGalleryState("multi-robot"), workflow: "robot" };
    // The selected robot is gone: the tabs close and robot settings hold the
    // choice of another one.
    case "robot-unavailable":
      return {
        ...createGalleryState("multi-robot"),
        workflow: "robot",
        selection: { ...state.selection, entryId: "synthetic-entry-gone" },
      };
    case "plans-empty":
      return { ...withPlans(state, catalogWith([])), workflow: "plans" };
    case "runs":
      return { ...state, workflow: "runs", trail: syntheticTrail() };
    case "runs-empty":
      return {
        ...state,
        workflow: "runs",
        resources: { ...state.resources, runs: { status: "ready", value: { ...syntheticRuns(), runs: [] }, problem: null } },
      };
    case "full-map":
      return { ...state, fullMap: true };
    case "full-map-cleaning":
      // Full map while the robot works: Stop stays in the Now bar's pill.
      return { ...state, activity: "cleaning", fullMap: true };
    case "full-map-locating":
      return { ...createGalleryState("transition"), fullMap: true };
    // The Home Assistant adapter never reports activity "starting" or
    // "stopping"; the live panel only shows those moments as a command state
    // over the last robot activity. The plain scenarios hold the literal
    // contract values, and the "-command" scenarios hold what the panel
    // actually produces while a start or stop request is in flight.
    case "starting":
      return { ...state, activity: "starting", command: "pending" };
    case "starting-command":
      return { ...state, activity: "docked", command: "starting" };
    case "stopping":
      return { ...state, activity: "stopping", command: "settling" };
    case "stopping-command":
      return { ...state, activity: "cleaning", command: "settling" };
    case "task-in-progress":
      return {
        ...state,
        activity: "docked",
        managedLock: true,
        resources: {
          ...state.resources,
          entry: state.resources.entry
            ? { ...state.resources.entry, runnerLocked: true, planRunning: true }
            : null,
        },
      };
    case "map-unavailable":
      return {
        ...state,
        coherence: "unavailable",
        map: { available: false, complete: false, floorCoherent: false, sessionVerified: true, exactPose: false },
        resources: {
          ...state.resources,
          entry: state.resources.entry
            ? { ...state.resources.entry, mapFloorCoherent: false, mapBlockReason: "floor_plan_unavailable", mapComplete: false }
            : null,
          scene: { status: "error", value: null, problem: "request-failed" },
        },
      };
    // The map became unavailable after it was shown: the last one stays behind the message.
    case "map-unavailable-retained": {
      const unavailable = createGalleryState("map-unavailable");
      return { ...unavailable, resources: { ...unavailable.resources, scene: { ...state.resources.scene, status: "error", problem: "request-failed" } } };
    }
    case "map-limited":
      return { ...state, coherence: "degraded" };
    // The home plan card's third line kinds: due
    // work in two rooms, a paused plan, a blocked run.
    // The last managed clean stopped early. An older robot record can be
    // repeated, and the next scheduled clean has a name but no room count.
    case "home-room-card":
    case "home-daily-summary": {
      const next = new Date();
      next.setHours(9, 0, 0, 0);
      do next.setDate(next.getDate() + 1); while (next.getDay() === 0 || next.getDay() === 6);
      return { ...state, nextSchedule: { name: "Weekday clean", startsAt: next.toISOString(), detail: null } };
    }
    case "home-plan-due": {
      const saved = savedDailyPlan();
      const rooms = saved.rooms.map((room, index): PlanRoom => index === 0
        ? { ...room, cadenceReasons: ["mop_due"] }
        : index === 1 ? { ...room, coverageSetting: "heavy_duty", cadenceReasons: ["mop_due", "coverage_due"] } : room);
      return withPlans(state, catalogWith([planWithRooms(saved, rooms)]));
    }
    case "home-plan-paused":
      return withPlans(state, catalogWith([{
        ...savedDailyPlan(),
        enabled: false,
        nextRunPreview: previewFor([], { blocker: "plan_disabled" }),
        nextRunEstimateSeconds: null,
      }]));
    case "home-plan-blocked":
      return withPlans(state, catalogWith([planWithRooms(savedDailyPlan(), savedDailyPlan().rooms.map((room, index): PlanRoom => index === 0
        ? { ...room, cadence: { ...sharedCadencePolicy(), scope: "plan" }, cadenceReasons: ["cadence_progress_unverified"] }
        : room), {
        nextRunPreview: previewFor([], { blocker: "cadence_progress_unverified" }),
        nextRunEstimateSeconds: null,
      })]));
    case "home-plan-due-full": {
      // One line per due kind, four in all: none is cut (owner, 2026-10-13).
      const saved = savedDailyPlan();
      const rooms: PlanRoom[] = [
        { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "quick", cadenceReasons: ["mop_due", "coverage_due"] },
        { roomId: "room-b", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: ["mop_due", "coverage_due"] },
        { roomId: "room-c", cleaningMode: "vacuum", coverageSetting: "heavy_duty", cadenceReasons: ["coverage_due"] },
        { roomId: "room-d", cleaningMode: "vacuum", coverageSetting: "heavy_duty", cadenceReasons: ["mop_due", "coverage_due"] },
      ];
      return withPlans(state, catalogWith([planWithRooms(saved, rooms)]));
    }
    case "home-shortcuts": {
      // Two plans and an area pinned, in the order they were added.
      const plans = withPlans(state, catalogWith([savedDailyPlan(), { ...savedDailyPlan(), id: "weekend", name: "Weekend refresh" }]));
      return {
        ...plans,
        resources: { ...plans.resources, areas: { status: "ready", value: galleryAreas(), problem: null } },
        homePins: { status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }, { kind: "plan", id: "weekend" }] },
      };
    }
    case "home-unpinned":
      return { ...state, homePins: { status: "ready", pins: [] } };
    case "home-shortcut-blocked": {
      // A plan Home Assistant can't run and an area the map moved under.
      const blocked = createGalleryState("home-plan-blocked");
      return {
        ...blocked,
        resources: { ...blocked.resources, areas: { status: "ready", value: galleryAreas(), problem: null } },
        homePins: { status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "hallway" }, { kind: "area", id: "porch" }] },
      };
    }
    case "home-shortcut-running": {
      // A pinned plan's run is under way: Stop is in the Now bar, shortcuts wait.
      const pinned = createGalleryState("home-shortcuts");
      return { ...pinned, activity: "cleaning", currentArea: "Kitchen", resources: { ...pinned.resources, entry: { ...syntheticEntry(), planRunning: true } } };
    }
    case "home-pins-error":
      return { ...state, homePins: { status: "error", pins: [] } };
    case "areas-list":
      return { ...state, workflow: "areas", resources: { ...state.resources, areas: { status: "ready", value: galleryAreas(), problem: null } } };
    case "areas-list-focus":
      // The pointer on Under the dining table's row: its area is highlighted on the map.
      return { ...createGalleryState("areas-list"), areaFocus: "dining" };
    case "areas-empty":
      return { ...state, workflow: "areas", resources: { ...state.resources, areas: { status: "ready", value: { ...syntheticAreas(), areas: [] }, problem: null } } };
    case "areas-stale": {
      // One area the map changed under, one Home Assistant can't place.
      const areas = galleryAreas();
      return {
        ...state,
        workflow: "areas",
        resources: {
          ...state.resources,
          areas: { status: "ready", value: { ...areas, areas: areas.areas.map((area) => area.id === "entryway" ? { ...area, status: "review", canRebind: true } : area) }, problem: null },
        },
      };
    }
    case "room-limit": {
      const rooms = galleryRooms(100);
      const roomIds = rooms.map((room) => room.roomId);
      return withGalleryRoomPreview({
        ...withPlans(state, { ...syntheticPlans(), rooms }),
        workflow: "rooms",
        selection: {
          ...state.selection,
          roomIds,
          roomSettings: roomIds.map((roomId): PlanRoom => ({
            roomId,
            cleaningMode: "vacuum",
            coverageSetting: "standard",
          })),
        },
      });
    }
    // Rooms with four rooms selected: Kitchen's mop is
    // due and Living room's heavy duty rotation is due.
    case "rooms-ready":
    case "rooms-busy":
    case "rooms-failed": {
      const roomIds = scenario === "rooms-failed" ? ["room-a", "room-b"] : ["room-a", "room-b", "room-c", "room-d"];
      const rooms: WorkspaceState = {
        ...state,
        workflow: "rooms",
        activity: scenario === "rooms-busy" ? "cleaning" : state.activity,
        selection: {
          ...state.selection,
          roomIds,
          roomSettings: roomIds.map((roomId): PlanRoom => ({ roomId, cleaningMode: "vacuum", coverageSetting: "standard" })),
        },
      };
      if (scenario === "rooms-failed") {
        return { ...rooms, manualRoomPreview: { status: "error", value: null, problem: "request-failed" } };
      }
      return withGalleryRoomPreview(rooms, {
        reasons: { "room-a": ["mop_due"], "room-b": ["coverage_due"] },
        effective: { "room-a": { cleaningMode: "vacuum_and_mop", coverageSetting: "standard" }, "room-b": { cleaningMode: "vacuum", coverageSetting: "heavy_duty" } },
      });
    }
    case "rooms-room-sheet":
      return { ...createGalleryState("rooms-ready"), expandedRoom: "room-a" };
    case "rooms-empty":
      return { ...withPlans(state, { ...syntheticPlans(), rooms: [], plans: [] }), workflow: "rooms" };
    // Custom areas in plans. Run lists the areas in their places and parts.
    case "plan-run-areas": {
      // Mop is due in Kitchen, so the run mops it and the Run view says so.
      const plan = areasPlan("ordered");
      const mopDue = (step: NextRunPreviewStep): NextRunPreviewStep => "roomId" in step && step.roomId === "room-a"
        ? { ...step, cleaningMode: "vacuum_and_mop", cadenceReasons: ["mop_due"] }
        : step;
      const preview = requireFixture(plan.nextRunPreview, "preview");
      return openPlan(withAreas(state), { ...plan, nextRunPreview: { ...preview, steps: preview.steps.map(mopDue) } }, "run");
    }
    case "plan-run-areas-only":
      return openPlan(withAreas(state), spotsPlan(), "run", catalogWith([savedDailyPlan(), spotsPlan()]));
    // Edit shows the saved tie-break order. Smart Order ranks all
    // entries from history when previewing a run, so editing shows no numbers.
    case "plan-edit-areas":
      return openPlan(withAreas(state), areasPlan("ordered"), "edit");
    case "plan-edit-areas-rotation":
      return openPlan(withAreas(state), areasPlan("intelligent"), "edit");
    case "plan-edit-smart-stop":
    case "plan-run-smart-stop": {
      const plan = areasPlan("ordered");
      const smartStopPlan: SavedPlan = {
        ...plan,
        rooms: plan.rooms.map((room) => room.roomId === "room-a"
          ? { ...room, smartStop: true, smartStopThreshold: 80 } : room),
        entries: (plan.entries ?? []).map((entry) => entry.kind === "area" && entry.areaId === "entryway"
          ? { ...entry, smartStop: true } : entry),
      };
      return openPlan(withAreas(state), smartStopPlan, scenario === "plan-edit-smart-stop" ? "edit" : "run");
    }
    case "plan-edit-room-sheet":
      // Kitchen's settings sheet, opened from its row, with Smart Stop at 80%.
      return { ...createGalleryState("plan-edit-smart-stop"), expandedRoom: "room-a" };
    // A reload keeps the plan on screen; Save says it waits for the plans.
    case "plan-edit-loading": {
      const edit = createGalleryState("plan-edit-smart-stop");
      return {
        ...edit,
        planDraft: { ...edit.planDraft, name: "Weekday clean", dirty: true },
        resources: { ...edit.resources, plans: { ...edit.resources.plans, status: "loading" } },
      };
    }
    case "plan-edit-area-sheet":
      return { ...createGalleryState("plan-edit-smart-stop"), expandedRoom: "area:entryway" };
    case "plan-edit-area-stale": {
      // Porch mat was drawn on another map and Old rug was deleted: both
      // need attention, and the changed plan can't save until they go.
      const plan = areasPlan("ordered");
      const entries = [...(plan.entries ?? []), areaEntry(galleryArea("porch")),
        { kind: "area" as const, areaId: "old-rug", name: "Old rug", cleaningMode: "vacuum" as const, coverageSetting: "quick" as const, smartStop: false }];
      const edited = openPlan(withAreas(state), { ...plan, entries }, "edit");
      return { ...edited, planDraft: { ...edited.planDraft, dirty: true } };
    }
    case "areas-in-plans": {
      // Entryway and the dining table are in two plans each; Weekend refresh has rooms only.
      const weekend = { ...savedDailyPlan(), id: "weekend", name: "Weekend refresh" };
      return { ...withAreas(withPlans(state, catalogWith([areasPlan("ordered"), spotsPlan(), weekend]))), workflow: "areas" };
    }
    case "area-delete-refused": {
      // Delete was refused: Entryway is all that "Entryway only" cleans.
      const only = { ...spotsPlan(), id: "entryway-only", name: "Entryway only", entries: [areaEntry(galleryArea("entryway"))] };
      const review = createGalleryState("area-review-saved");
      return {
        ...withAreas(withPlans(review, catalogWith([savedDailyPlan(), only]))),
        notice: notice("error", "v4_notice_area_in_plans_one", "This is the only area in {plans}. Add a room or another area to that plan first.", {
          plans: "\"Entryway only\"",
        }),
      };
    }
    case "home-shortcut-areas": {
      // A pinned plan of rooms and areas, and one of areas alone.
      const plans = withAreas(withPlans(state, catalogWith([areasPlan("intelligent"), spotsPlan()])));
      return { ...plans, homePins: { status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "plan", id: "spots" }] } };
    }
  }
  return state;
};

// Walkthrough-only writes live in this frame and vanish on reload.
export const saveGalleryPlan = (state: WorkspaceState): WorkspaceState => {
  const catalog = state.resources.plans.value;
  const draft = state.planDraft;
  if (!catalog || !draft.name.trim() || (!draft.rooms.length && !draft.areas.length)) return state;
  const existing = catalog.plans.find(plan => plan.id === draft.id);
  const saved: SavedPlan = {
    id: draft.id ?? crypto.randomUUID(), name: draft.name.trim(), enabled: draft.enabled,
    rooms: draft.rooms, roomOrder: draft.rooms.map(room => room.roomId),
    runBehavior: draft.runBehavior, returnToBase: draft.returnToBase,
    occupancyAware: draft.occupancyAware, beforeAfterPhotos: draft.beforeAfterPhotos, occupancySensors: draft.occupancySensors,
    finishCurrentRoom: existing?.finishCurrentRoom, finishCurrentRoomThreshold: existing?.finishCurrentRoomThreshold ?? 50,
    nextRunEstimateSeconds: null,
    ...(draft.areas.length ? {} : { nextRunPreview: previewFor(draft.rooms) }),
    entries: draftSteps(draft).map(({area, room}) => area
      ? { kind: "area", ...area } : { kind: "room", roomId: room!.roomId }),
  };
  const plans = existing ? catalog.plans.map(plan => plan === existing ? saved : plan) : [...catalog.plans, saved];
  return { ...withPlans(state, { ...catalog, plans }), planDraft: draftForPlan(saved),
    selection: { ...state.selection, planId: saved.id }, workflow: "plans", dialog: null,
    notice: notice("success", "v4_notice_plan_saved", "Plan saved") };
};
