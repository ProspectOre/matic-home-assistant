import { entryCoherenceIdentity, type PlansCatalog } from "./backend-contracts";
import type { RoomPreviewController } from "./room-preview-controller";
import type { WorkspaceStore } from "./state";
import { canStartMotion } from "./state";

interface RoomCleanAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly vacuumEntityId: () => string | null | undefined;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
}
/** Preserve the accepted room preview or drawn outline while its controller loads. */
export async function cleanAdmittedSelection(
  action: "clean-rooms" | "clean-area-once", store: WorkspaceStore, callbacks: RoomCleanAdmissionCallbacks,
): Promise<void> {
  const initial = store.value;
  const revision = store.navigationRevision;
  const entityId = callbacks.vacuumEntityId();
  const area = action === "clean-area-once";
  // Keep the exact ready result through the import. The loaded controller
  // validates its full settings, floor and mission key before preflight.
  const preview = initial.manualRoomPreview.status === "ready" && initial.manualRoomPreview.value;
  const entry = initial.resources.entry;
  if (!entityId || (area ? !entry || initial.workflow !== "areaReview" || initial.areaDraft.id !== null
    || !initial.draw.circles.length : !preview || initial.workflow !== "rooms")) return;
  const map = entry && entryCoherenceIdentity(entry);
  const valid = (state: typeof initial): boolean => !callbacks.disposed() && store.navigationRevision === revision
    && callbacks.vacuumEntityId() === entityId && canStartMotion(state)
    && (area ? state.host.administrator && state.areaDraft === initial.areaDraft && state.draw === initial.draw
      && !!state.resources.entry && entryCoherenceIdentity(state.resources.entry) === map
      : state.manualRoomPreview.status === "ready" && state.manualRoomPreview.value === preview
        && state.generation === initial.generation && state.selection === initial.selection
        && !!state.resources.entry && entryCoherenceIdentity(state.resources.entry) === map
        && state.manualRoomPreviewRetry === initial.manualRoomPreviewRetry);
  if (!valid(initial)) return;
  let active = true;
  const unsubscribe = store.subscribe((state) => { active &&= valid(state); });
  const current = () => active && valid(store.value);
  try {
    const controller = await callbacks.loadPreview();
    if (!current() || !controller) return;
    if (area) await controller.cleanAreaOnce(current);
    else await controller.clean();
  } finally {
    unsubscribe();
  }
}

/** Leaving Home retires a clean even when its lazy preflight is still pending. */
export async function cleanFromHome(
  store: WorkspaceStore,
  callbacks: Pick<RoomCleanAdmissionCallbacks, "disposed" | "loadPreview">,
  // A room, the floor's catalog, or null when the page has no current map to read one through.
  target: string | (() => Promise<PlansCatalog | null>) | null,
): Promise<void> {
  if (store.value.workflow !== "none" || callbacks.disposed()) return;
  const revision = store.navigationRevision;
  const roomIds = typeof target === "function" ? (await target())?.rooms.map(({ roomId }) => roomId) : null;
  if (store.navigationRevision !== revision || callbacks.disposed() || (typeof target === "function" && !roomIds?.length)) return;
  const preview = await callbacks.loadPreview();
  if (store.navigationRevision !== revision || callbacks.disposed() || !preview) return;
  if (typeof target === "string") await preview.cleanInspectedRoom(target);
  else await (roomIds ? preview.clean(roomIds) : preview.cleanFloor());
}
