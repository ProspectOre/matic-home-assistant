// Captures room and outline admission before the preview controller loads.
import { entryCoherenceIdentity, type PlansCatalog } from "./backend-contracts";
import type { WorkspaceStore } from "./state";
import { admittedManualRoomPreview, canStartMotion } from "./state";
import type { RoomPreviewController } from "./room-preview-controller";

interface RoomCleanAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly vacuumEntityId: () => string | null | undefined;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
}

interface OneTimeCleanCallbacks extends RoomCleanAdmissionCallbacks {
  readonly loadPlans: () => Promise<PlansCatalog | null>;
}

/** Preserve the accepted room preview or drawn outline while its controller loads. */
export async function cleanAdmittedSelection(
  action: "clean-rooms" | "clean-area-once",
  store: WorkspaceStore,
  callbacks: RoomCleanAdmissionCallbacks,
): Promise<void> {
  const initial = store.value;
  const revision = store.navigationRevision;
  const entityId = callbacks.vacuumEntityId();
  const area = action === "clean-area-once";
  const preview = admittedManualRoomPreview(initial);
  const entry = initial.resources.entry;
  if (!entityId || (area
    ? !entry || initial.workflow !== "areaReview" || initial.areaDraft.id !== null
      || !initial.draw.circles.length
    : !preview || initial.workflow !== "rooms")) return;

  const map = entry && entryCoherenceIdentity(entry);
  const valid = (state: typeof initial): boolean => !callbacks.disposed()
    && store.navigationRevision === revision
    && callbacks.vacuumEntityId() === entityId
    && canStartMotion(state)
    && (area
      ? state.workflow === "areaReview" && state.host.administrator
        && state.selection.entryId === initial.selection.entryId
        && state.areaDraft === initial.areaDraft && state.draw === initial.draw
        && !!state.resources.entry
        && entryCoherenceIdentity(state.resources.entry) === map
      : admittedManualRoomPreview(state) === preview
        && state.manualRoomPreviewRetry === initial.manualRoomPreviewRetry
        && state.owner?.userKey === initial.owner?.userKey
        && state.owner?.entryKey === initial.owner?.entryKey);
  if (!valid(initial)) return;

  let active = true;
  const unsubscribe = store.subscribe((state) => { active &&= valid(state); });
  const current = (): boolean => active && valid(store.value);
  try {
    const controller = await callbacks.loadPreview();
    if (!current() || !controller) return;
    if (area) await controller.cleanAreaOnce(current);
    else await controller.clean();
  } finally {
    unsubscribe();
  }
}

/** Run Clean everything through its lazy implementation. */
export const executeOneTimeCleanAction = (
  store: WorkspaceStore,
  callbacks: Pick<OneTimeCleanCallbacks, "loadPlans" | "loadPreview">,
): Promise<void> => import("./one-time-clean-effects").then(({ cleanEverything }) =>
  cleanEverything(store, callbacks.loadPlans, callbacks.loadPreview)
);
