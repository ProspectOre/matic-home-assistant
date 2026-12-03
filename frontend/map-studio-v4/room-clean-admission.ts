import type { RoomPreviewController } from "./room-preview-controller";
import type { PlansCatalog } from "./backend-contracts";
import type { WorkspaceStore } from "./state";
import { admittedManualRoomPreview, canStartMotion } from "./state";

interface RoomCleanAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly vacuumEntityId: () => string | null | undefined;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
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

/** Leaving Home retires a clean even when its lazy preflight is still pending. */
export async function cleanFromHome(
  store: WorkspaceStore,
  callbacks: Pick<RoomCleanAdmissionCallbacks, "disposed" | "loadPreview">,
  target: string | (() => Promise<PlansCatalog | null>),
): Promise<void> {
  const initial = store.value;
  if (initial.workflow !== "none" || callbacks.disposed()) return;
  let active = true;
  const unsubscribe = store.subscribe((state) => {
    active &&= state.workflow === "none" && state.generation === initial.generation
      && state.selection.entryId === initial.selection.entryId && state.selection.floorId === initial.selection.floorId
      && state.owner?.userKey === initial.owner?.userKey && state.owner?.entryKey === initial.owner?.entryKey;
  });
  try {
    const roomIds = typeof target === "string" ? null : (await target())?.rooms.map(({ roomId }) => roomId);
    if (!active || callbacks.disposed() || (typeof target !== "string" && !roomIds?.length)) return;
    const preview = await callbacks.loadPreview();
    if (!active || callbacks.disposed() || !preview) return;
    if (typeof target === "string") await preview.cleanInspectedRoom(target);
    else if (roomIds) await preview.clean(roomIds);
  } finally {
    unsubscribe();
  }
}
