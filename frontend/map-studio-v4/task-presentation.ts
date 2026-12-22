import type { Workflow, WorkspaceState } from "./contracts";

/** Drawing places a shape on the floor, so it looks straight down. */
export const isMapTask = (workflow: Workflow): boolean => workflow === "draw";

/** Tasks that point at places on the map, so it must hold still. */
export const holdsMap = (workflow: Workflow): boolean =>
  isMapTask(workflow) || workflow === "rooms" || workflow === "areas" || workflow === "areaReview";

export const taskPresentation = (previous: WorkspaceState, next: WorkspaceState): WorkspaceState => {
  // A map hit belongs to the task and room data that produced it. A later
  // click must never apply that choice to a different draft or refreshed map.
  if (next.roomCandidates.length && (
    previous.workflow !== next.workflow || previous.planView !== next.planView
    || previous.selection.planId !== next.selection.planId
    || previous.selection.entryId !== next.selection.entryId
    || previous.selection.floorId !== next.selection.floorId
    || previous.selection.historyId !== next.selection.historyId
    || previous.owner?.userKey !== next.owner?.userKey
    || previous.dataMode !== next.dataMode || previous.pageActive !== next.pageActive
    || previous.host.administrator !== next.host.administrator
    || previous.resources.entry?.mapSessionKey !== next.resources.entry?.mapSessionKey
    || previous.resources.scene.value?.metadata?.rooms !== next.resources.scene.value?.metadata?.rooms
    || previous.resources.plans.value?.rooms !== next.resources.plans.value?.rooms
    || previous.resources.areas.value?.rooms !== next.resources.areas.value?.rooms
  )) next = { ...next, roomCandidates: [] };
  // These tasks keep the map as it is, but following the robot would move it.
  if (holdsMap(next.workflow) && !holdsMap(previous.workflow) && next.followMode !== "off") {
    next = { ...next, ...next.followOrigin, followMode: "off", followOrigin: undefined };
  }
  const task = isMapTask(next.workflow);
  if (task === isMapTask(previous.workflow)) return next;
  return task ? { ...next, homeView: previous.view, view: "top" }
    : { ...next, view: next.homeView ?? next.view, homeView: null };
};
