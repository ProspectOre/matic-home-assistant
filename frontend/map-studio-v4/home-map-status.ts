import type { WorkspaceState } from "./contracts";

/** The live map did not load: nothing is shown, or a saved map stands in for it. */
export const liveMapFailed = (state: WorkspaceState): boolean =>
  state.dataMode === "live" && state.coherence === "degraded"
  && state.resources.scene.status !== "loading" && state.resources.scene.value?.source !== "live";
