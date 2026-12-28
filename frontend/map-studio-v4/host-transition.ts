import type { HassProjection, WorkspaceState } from "./contracts";
import type { MapPreferences } from "./preferences";
import type { WorkspaceResult } from "./workspace-result";

/** What Home Assistant's states say about the robot and this user, as the workspace holds it. `preferences` are given when a user's are first read. */
export const hostTransition = (
  projection: HassProjection, state: WorkspaceState, preferences: MapPreferences | null,
): WorkspaceResult => ({
  type: "transition",
  owner: { userKey: projection.userKey, entryKey: projection.entryKey },
  host: projection.host,
  activity: projection.activity,
  batteryPercent: projection.batteryPercent,
  currentArea: projection.currentArea,
  robotRun: projection.robotRun,
  robotAlert: projection.robotAlert,
  lidOpen: projection.lidOpen,
  goingTo: projection.goingTo,
  mapping: projection.mapping,
  robotSettings: projection.robotSettings ?? {},
  robotDetails: projection.robotDetails ?? {},
  roomsLastCleaned: projection.roomsLastCleaned ?? {},
  lastRun: projection.lastRun ?? null,
  heldRunId: projection.activity !== "paused" ? null
    : projection.lastRun?.outcome === "running" ? projection.lastRun.runId : state.heldRunId,
  nextSchedule: projection.nextSchedule ?? null,
  smartStop: projection.smartStop ?? null,
  // A Pause or Resume settles once the robot enters or leaves paused.
  ...(state.command === "starting" && ((projection.activity === "paused") !== (state.activity === "paused")
    || (projection.activity === "cleaning" && state.activity !== "cleaning"))
    ? { command: "idle" as const } : {}),
  robotLabel: projection.robotLabel,
  robots: projection.robots,
  locale: projection.language, imperial: projection.imperial,
  selection: { entryId: projection.entryKey },
  ...(preferences ? {
    view: preferences.view,
    appearance: preferences.appearance,
    labelsVisible: preferences.labels,
    quality: preferences.quality,
    layerChoices: preferences.layers,
  } : {}),
  // Home Assistant can detach the page and put it back; the same user finds the map as they left it.
  ...(state.owner && state.owner.userKey !== projection.userKey ? { cameras: {}, cameraKey: null } : {}),
});
