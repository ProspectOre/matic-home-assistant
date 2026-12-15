import type { QueueChangeAction, WorkspaceState } from "./contracts";

/**
 * Rooms in a running clean can be skipped, moved or redone while the robot
 * cleans one (queue-changes.md). Keep the reported order readable while
 * another command is pending or its outcome is unknown.
 */
export const queueMotionHeld = (state: WorkspaceState): boolean =>
  !!state.unconfirmedStart || state.command !== "idle";

export const canChangeQueue = (state: WorkspaceState): boolean =>
  state.pageActive && state.host.connected && state.host.administrator && state.host.robotConnected
  && state.dataMode === "live" && state.activity === "cleaning" && state.smartStop === null
  && !queueMotionHeld(state)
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
