import type { HassProjection, WorkspaceState } from "./contracts";
import type { RoomPreviewController } from "./room-preview-controller";
import type { WorkspaceStore } from "./state";
import { canStartMotion } from "./state";

interface AreaReviewAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly projection: () => HassProjection | null;
  readonly loadPreview: () => Promise<RoomPreviewController | null> | null;
}

/** Carry the clicked outline's ownership across the preview chunk load. */
export const cleanAreaOnce = async (
  store: WorkspaceStore,
  initial: WorkspaceState,
  callbacks: AreaReviewAdmissionCallbacks,
  actionCurrent: () => boolean,
): Promise<void> => {
  const projection = callbacks.projection();
  const draft = initial.areaDraft;
  const draw = initial.draw;
  const entry = initial.resources.entry;
  const navigationRevision = store.navigationRevision;
  const eligible = (state: WorkspaceState): boolean => {
    const currentProjection = callbacks.projection();
    return state.workflow === "areaReview"
      && state.generation === initial.generation
      && state.areaDraft === draft && state.draw === draw
      && state.selection.entryId === initial.selection.entryId
      && state.owner?.userKey === initial.owner?.userKey
      && state.owner?.entryKey === initial.owner?.entryKey
      && state.resources.entry === entry
      && state.dataMode === "live" && state.coherence === "current"
      && state.host.connected && state.host.administrator && state.host.robotConnected
      && state.command === "idle" && canStartMotion(state)
      && store.navigationRevision === navigationRevision
      && currentProjection?.entryKey === projection?.entryKey
      && currentProjection?.vacuumEntityId === projection?.vacuumEntityId
      && actionCurrent();
  };
  if (callbacks.disposed() || !projection?.vacuumEntityId || !entry
    || draft.id !== null || !draw.circles.length || !eligible(initial)) return;

  if (!eligible(initial)) return;
  const preview = await callbacks.loadPreview();
  if (eligible(store.value)) await preview?.cleanAreaOnce(() => eligible(store.value));
};
