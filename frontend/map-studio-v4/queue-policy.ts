import type { QueueChangeAction, WorkspaceState } from "./contracts";

/**
 * Rooms in a running clean can be skipped, moved or redone while the robot
 * cleans one (queue-changes.md). A clean started here keeps `command` at
 * "starting" until its service call returns at the end of the run, so that
 * counts too once the robot reports cleaning.
 */
export const canChangeQueue = (state: WorkspaceState): boolean =>
  state.pageActive && state.host.connected && state.host.administrator && state.host.robotConnected
  && state.dataMode === "live" && state.activity === "cleaning" && state.smartStop === null
  && (state.command === "idle" || state.command === "failed" || state.command === "starting")
  && state.selection.floorId === "current" && !state.floor.readOnly
  && state.resources.queue.status === "ready" && state.resources.queue.value?.entryId === state.selection.entryId
  && (state.resources.queue.value.source === "robot" || state.resources.queue.value.source === "executor")
  && state.resources.queue.value.steps.length > 0
  && !state.queuePending && state.queueUncertainToken === null;

/**
 * The name a queue target has now: a room's from the ready room catalog, a
 * custom area's from the confirmed queue of the selected robot.
 */
export const queueTargetName = (
  state: WorkspaceState,
  kind: QueueChangeAction["kind"],
  id: string,
): string | undefined => {
  if (kind === "room") {
    return state.resources.plans.status === "ready"
      ? state.resources.plans.value?.rooms.find((room) => room.roomId === id)?.name
      : undefined;
  }
  const queue = state.resources.queue.value;
  if (queue?.entryId !== state.selection.entryId) return undefined;
  return queue.areas.find((area) => area.id === id)?.name
    ?? queue.steps.find((step) => step.kind === "area" && step.id === id)?.name;
};

/** Whether the selected robot's confirmed queue names a custom area. */
export const queueHasAreas = (state: WorkspaceState): boolean => {
  const queue = state.resources.queue.value;
  return queue?.entryId === state.selection.entryId
    && (queue.areas.length > 0 || queue.steps.some((step) => step.kind === "area"));
};
