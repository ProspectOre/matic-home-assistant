import type { PlansCatalog } from "./backend-contracts";
import type { RoomPreviewController } from "./room-preview-controller";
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

/** Keep Home's clean preflight retired after it leaves the Home context. */
export async function cleanEverything(
  store: WorkspaceStore,
  loadPlans: () => Promise<PlansCatalog | null>,
  loadPreview: () => Promise<RoomPreviewController | null> | null,
): Promise<void> {
  const initial = store.value;
  if (initial.workflow !== "none") return;
  let active = true;
  const unsubscribe = store.subscribe((state) => {
    if (state.workflow !== "none" || state.generation !== initial.generation
      || state.selection.entryId !== initial.selection.entryId) active = false;
  });
  try {
    const catalog = await loadPlans();
    if (!active || !catalog?.rooms.length) return;
    const preview = await loadPreview();
    if (active) await preview?.clean(catalog.rooms.map(({ roomId }) => roomId));
  } finally {
    unsubscribe();
  }
}
