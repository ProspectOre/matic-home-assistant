// Captures motion admission before the one-time-clean implementation loads.
import { admittedManualRoomPreview, canStartMotion, type WorkspaceStore } from "./state";
import type { PlansCatalog } from "./backend-contracts";
import type { RoomPreviewController } from "./room-preview-controller";

interface OneTimeCleanCallbacks {
  readonly disposed: () => boolean;
  readonly vacuumEntityId: () => string | null | undefined;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
  readonly loadPlans: () => Promise<PlansCatalog | null>;
}

/** Start a one-time clean only while the click's original admission remains current. */
export const executeOneTimeCleanAction = (
  action: "clean-rooms" | "clean-everything",
  store: WorkspaceStore,
  callbacks: OneTimeCleanCallbacks,
): Promise<void> => {
  const initial = store.value;
  const roomAction = action === "clean-rooms";
  const admitted = roomAction ? admittedManualRoomPreview(initial) : null;
  const entityId = callbacks.vacuumEntityId();
  let active = true;
  let unsubscribe = (): void => {};
  const current = (state: typeof initial): boolean => !callbacks.disposed()
    && (!roomAction || (initial.workflow === "rooms" && state.workflow === "rooms"
      && canStartMotion(state) && admittedManualRoomPreview(state) === admitted
      && state.manualRoomPreviewRetry === initial.manualRoomPreviewRetry
      && state.owner?.userKey === initial.owner?.userKey
      && state.owner?.entryKey === initial.owner?.entryKey
      && callbacks.vacuumEntityId() === entityId));
  if (roomAction) {
    unsubscribe = store.subscribe((state) => {
      if (!current(state)) {
        active = false;
        unsubscribe();
      }
    });
    if (!active) unsubscribe();
  }
  const actionCurrent = (): boolean => active && current(store.value);
  return import("./one-time-clean-effects").then(({ executeOneTimeCleanAction: execute }) => {
    if (!actionCurrent()) return;
    return execute(action, store, { ...callbacks, actionCurrent });
  }).finally(unsubscribe);
};
