import type { HistoryCatalog } from "../map-studio-v4/backend-contracts";
import type { WorkspaceState } from "../map-studio-v4/contracts";
import { syntheticHistory, syntheticRuns } from "./synthetic-fixtures";
import { activityFixtureHistory } from "./activity-fixtures";
import type { GalleryScenario } from "./gallery-scenarios";

const requireFixture = <T>(value: T | undefined, name: string): T => {
  if (value === undefined) throw new Error(`Synthetic ${name} fixture is missing`);
  return value;
};

// Map history lists the archive's own records, whose IDs are 32 hex digits;
// the saved-map detail opens only a record the archive lists.
const withArchiveIds = (state: WorkspaceState): WorkspaceState => {
  const history = state.resources.history.value;
  if (!history) return state;
  const ids = new Map<string, string>();
  const archived: HistoryCatalog = { ...history, floors: history.floors.map((floor) => ({ ...floor,
    snapshots: floor.snapshots.map((snapshot) => {
      const id = (ids.size + 16).toString(16).padStart(32, "f");
      ids.set(snapshot.id, id);
      return { ...snapshot, id };
    }) })) };
  const historyId = state.selection.historyId === null ? null : ids.get(state.selection.historyId) ?? null;
  return { ...state, resources: { ...state.resources, history: { ...state.resources.history, value: archived } },
    selection: { ...state.selection, historyId } };
};

/** Activity, saved-map and Photos states used by the review walkthrough. */
export const galleryActivityState = (
  scenario: GalleryScenario,
  state: WorkspaceState,
  createState: (scenario: GalleryScenario) => WorkspaceState,
): WorkspaceState | null => {
  switch (scenario) {
    case "history":
      return withArchiveIds({
        ...state,
        dataMode: "history",
        workflow: "history",
        floor: { ...state.floor, displayName: "Shed", readOnly: true },
        map: { ...state.map, exactPose: false },
        selection: { ...state.selection, floorId: "saved-1", historyId: "saved-one" },
      });
    case "history-floors": {
      const history = syntheticHistory();
      const earlier = requireFixture(history.floors[0], "floor");
      const saved = requireFixture(history.floors[1], "floor");
      return withArchiveIds({
        ...createState("history"),
        floor: { ...state.floor, displayName: "Saved floor 1", readOnly: true },
        resources: {
          ...state.resources,
          history: { status: "ready", problem: null, value: {
            ...history,
            floors: [
              { ...earlier, label: null },
              { ...saved, label: null, ordinal: 1, snapshots: [
                { id: "saved-one", createdAt: "2026-08-25T09:00:00Z", revision: 3, pointCount: 3_100, sceneUrl: "/synthetic-history-saved" },
                { id: "saved-two", createdAt: "2026-08-26T10:15:00Z", revision: 4, pointCount: 3_100, sceneUrl: "/synthetic-history-saved" },
                { id: "saved-three", createdAt: "2026-08-27T18:40:00Z", revision: 5, pointCount: 3_100, sceneUrl: "/synthetic-history-saved" },
                { id: "saved-four", createdAt: "2026-08-28T11:30:00Z", revision: 6, pointCount: 3_100, sceneUrl: "/synthetic-history-saved" },
              ] },
            ],
          } },
        },
        selection: { ...state.selection, floorId: "saved-1", historyId: "saved-two" },
      });
    }
    case "history-detail":
    case "history-comparison":
    case "history-comparison-changed":
    case "history-comparison-same": {
      const history = activityFixtureHistory();
      const floor = requireFixture(history.floors[0], "activity history floor");
      return {
        ...state,
        owner: { userKey: "walkthrough-owner", entryKey: "synthetic-entry" },
        workflow: "history",
        dataMode: "history",
        floor: { ...state.floor, displayName: "Home", readOnly: true },
        resources: { ...state.resources, history: { status: "ready", value: history, problem: null } },
        selection: { ...state.selection, entryId: "synthetic-entry", floorId: floor.id, historyId: floor.snapshots[1]?.id ?? null },
      };
    }
    case "activity-empty":
    case "activity-access":
      return {
        ...state,
        owner: { userKey: "walkthrough-owner", entryKey: "synthetic-entry" },
        workflow: "runs",
        ...(scenario === "activity-empty" ? {
          resources: { ...state.resources,
            runs: { status: "ready" as const, value: { ...syntheticRuns(), runs: [] }, problem: null },
            history: { status: "ready" as const, value: { entryId: "synthetic-entry", liveAvailable: true, floors: [] }, problem: null },
          },
        } : {}),
        ...(scenario === "activity-access" ? { host: { ...state.host, administrator: false } } : {}),
      };
    case "photos":
    case "photos-empty":
    case "photos-access":
    case "photos-tour-setup":
    case "photos-tour-adjust":
    case "photos-tour-running":
    case "photos-tour-done":
    case "photos-tour-error":
      return {
        ...state,
        owner: { userKey: "walkthrough-owner", entryKey: "synthetic-entry" },
        workflow: "photos",
        ...(scenario === "photos-access" ? { host: { ...state.host, administrator: false } } : {}),
      };
    case "robot-storage":
    case "robot-map-details":
      return { ...state, owner: { userKey: "walkthrough-owner", entryKey: "synthetic-entry" }, workflow: "robot" };
    default:
      return null;
  }
};
