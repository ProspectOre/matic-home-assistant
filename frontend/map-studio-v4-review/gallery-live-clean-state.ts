import type { WorkspaceState } from "../map-studio-v4/contracts";
import type { GalleryScenario } from "./gallery-scenarios";

/** A clean under way on Home, with and without the robot's own progress report. */
export const galleryLiveCleanState = (scenario: GalleryScenario, state: WorkspaceState): WorkspaceState | null => {
  switch (scenario) {
    case "cleaning-progress":
      // Edges of the second of 4 rooms, 55% through with about 44 minutes left.
      return {
        ...state,
        activity: "cleaning",
        currentArea: "Office",
        robotRun: { phase: "edges", percent: 55, remainingSeconds: 44 * 60 },
        lastRun: { runId: "gallery-run", outcome: "running", completedRoomCount: 1, roomCount: 4 },
        resources: { ...state.resources, queue: { status: "ready", problem: null, value: {
          entryId: state.selection.entryId!, runId: "gallery-run", source: "robot",
          observedAt: Math.floor(Date.now() / 1000) - 120, currentRoomId: "room-c", areas: [], past: [
            { kind: "room", id: "room-a", name: "Kitchen", confirmed: true, cleaningMode: "vacuum", coverageSetting: "standard" },
          ], steps: [
            { kind: "room", id: "room-c", name: "Office", position: "current", source: "robot", cleaningMode: "vacuum", coverageSetting: "standard" },
            { kind: "room", id: "room-b", name: "Living room", position: "waiting", source: "robot", cleaningMode: "vacuum_and_mop", coverageSetting: "standard" },
            { kind: "room", id: "room-d", name: "Bedroom", position: "waiting", source: "robot", cleaningMode: "vacuum", coverageSetting: "quick" },
          ],
        } } },
      };
    case "cleaning-no-progress":
      // A run whose record names its rooms while the robot reports no progress yet.
      return { ...state, activity: "cleaning", currentArea: "Kitchen", robotRun: null,
        lastRun: { runId: "gallery-run", outcome: "running", completedRoomCount: 0, roomCount: 3 } };
    default:
      return null;
  }
};
