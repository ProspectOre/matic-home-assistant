import { entryCoherenceIdentity, type PlansCatalog } from "./backend-contracts";
import type { RoomPreviewController } from "./room-preview-controller";
import type { WorkspaceStore } from "./state";
import { admittedManualRoomPreview, canStartMotion } from "./state";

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
  const preview = admittedManualRoomPreview(initial);
  const entry = initial.resources.entry;
  if (!entityId || (area ? !entry || initial.workflow !== "areaReview" || initial.areaDraft.id !== null
    || !initial.draw.circles.length : !preview || initial.workflow !== "rooms")) return;
  const map = entry && entryCoherenceIdentity(entry);
  const valid = (state: typeof initial): boolean => !callbacks.disposed() && store.navigationRevision === revision
    && callbacks.vacuumEntityId() === entityId && canStartMotion(state)
    && (area ? state.host.administrator && state.areaDraft === initial.areaDraft && state.draw === initial.draw
      && !!state.resources.entry && entryCoherenceIdentity(state.resources.entry) === map
      : admittedManualRoomPreview(state) === preview && state.manualRoomPreviewRetry === initial.manualRoomPreviewRetry);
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

/** Keep Home's clean preflight retired after it leaves the Home context. */
export async function cleanEverything(
  store: WorkspaceStore,
  loadPlans: () => Promise<PlansCatalog | null>,
  loadPreview: () => Promise<RoomPreviewController | null> | null,
): Promise<void> {
  if (store.value.workflow !== "none") return;
  const origin = store.navigationRevision;
  const catalog = await loadPlans();
  if (store.navigationRevision !== origin || !catalog?.rooms.length) return;
  const preview = await loadPreview();
  if (store.navigationRevision === origin) await preview?.clean(catalog.rooms.map(({ roomId }) => roomId));
}
