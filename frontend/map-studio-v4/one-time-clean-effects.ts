import type { RoomPreviewController } from "./room-preview-controller";
import type { PlansCatalog } from "./backend-contracts";
import type { WorkspaceStore } from "./state";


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
