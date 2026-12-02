import type { RoomPreviewController } from "./room-preview-controller";
import type { PlansCatalog } from "./backend-contracts";
import type { WorkspaceStore } from "./state";
import { admittedManualRoomPreview, canStartMotion } from "./state";

interface RoomCleanAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly vacuumEntityId: () => string | null | undefined;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
  readonly actionCurrent?: () => boolean;
}

type OneTimeCleanAction = "clean-rooms" | "clean-everything";

interface OneTimeCleanCallbacks extends RoomCleanAdmissionCallbacks {
  readonly loadPlans: () => Promise<PlansCatalog | null>;
}

/** Keep a selected-room clean tied to the admission that authorized its click. */
export const cleanAdmittedRooms = async (
  store: WorkspaceStore,
  callbacks: RoomCleanAdmissionCallbacks,
): Promise<void> => {
  const initial = store.value;
  const admitted = admittedManualRoomPreview(initial);
  const entityId = callbacks.vacuumEntityId();
  const current = (state: typeof initial): boolean => !callbacks.disposed()
    && (callbacks.actionCurrent?.() ?? true)
    && state.workflow === "rooms" && canStartMotion(state)
    && admittedManualRoomPreview(state) === admitted
    && state.manualRoomPreviewRetry === initial.manualRoomPreviewRetry
    && state.owner?.userKey === initial.owner?.userKey
    && state.owner?.entryKey === initial.owner?.entryKey
    && callbacks.vacuumEntityId() === entityId;
  if (!admitted || !current(initial)) return;

  // Subscribe before the first await so A → B → A cannot revive this click.
  let active = true;
  let unsubscribe = (): void => {};
  unsubscribe = store.subscribe((state) => {
    if (!current(state)) {
      active = false;
      unsubscribe();
    }
  });
  try {
    const preview = await callbacks.loadPreview();
    if (active && current(store.value)) await preview?.clean();
  } finally {
    unsubscribe();
  }
};

export const cleanEverything = async (
  store: WorkspaceStore,
  loadPlans: () => Promise<PlansCatalog | null>,
  loadPreview: () => Promise<RoomPreviewController | null> | null,
): Promise<void> => {
  const { generation, workflow } = store.value;
  const rooms = (await loadPlans())?.rooms.map(({ roomId }) => roomId);
  const preview = rooms?.length ? await loadPreview() : null;
  const state = store.value;
  if (rooms && state.generation === generation && state.workflow === workflow) await preview?.clean(rooms);
};

export const executeOneTimeCleanAction = (
  action: OneTimeCleanAction,
  store: WorkspaceStore,
  callbacks: OneTimeCleanCallbacks,
): Promise<void> => {
  switch (action) {
    case "clean-rooms":
      return cleanAdmittedRooms(store, callbacks);
    case "clean-everything":
      return cleanEverything(store, callbacks.loadPlans, callbacks.loadPreview);
  }
};
