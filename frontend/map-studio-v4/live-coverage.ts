import type { MaticBackend } from "./backend";
import type { WorkspaceState } from "./contracts";
import { parseFloorTypes } from "./floor-types";
import { mapOverlay } from "./layer-choices";
import type { WorkspaceStore } from "./state";

const scope = (s: WorkspaceState) => {
  const e = s.resources.entry;
  return s.host.connected && s.host.robotConnected && s.host.administrator && s.pageActive && s.activity === "cleaning"
    && s.coherence === "current" && s.dataMode === "live" && s.selection.floorId === "current"
    && !s.floor.readOnly && mapOverlay(s) === "coverage" && !s.comparisonActive
    && e?.entryId === s.selection.entryId && e?.mapSessionKey && e.mapSessionVerified && e.mapFloorCoherent
    && s.resources.scene.value?.source === "live"
    ? JSON.stringify([s.generation, s.owner?.userKey, e.entryId, e.mapSessionKey, s.lastRun?.runId, s.resources.queue.value?.runId]) : "";
};

export function watchCoverage(store: WorkspaceStore, backend: MaticBackend) {
  let key = "";
  let timer: number | undefined;
  let current: AbortController | undefined;
  let dirty = false;
  const stop = () => {
    dirty = false;
    window.clearTimeout(timer);
    current?.abort();
    current = undefined;
  };
  const read = async () => {
    dirty = false;
    const entry = store.value.resources.entry!;
    const request = current = new AbortController();
    const deadline = window.setTimeout(() => request.abort(), 12000);
    let liveCoverage: WorkspaceState["liveCoverage"] = null;
    try {
      const data = await backend.runs(entry.entryId, null, request.signal, true) as {
        map_session_key: string; layers: {vacuum: unknown; mop: unknown; both: unknown};
      };
      if (!request.signal.aborted && data.map_session_key === entry.mapSessionKey) {
        const {vacuum, mop, both} = data.layers;
        const parsed = parseFloorTypes({layers: {carpet: vacuum, vent: mop}});
        liveCoverage = {vacuum: parsed.carpet, mop: parsed.vent, both: parseFloorTypes({layers: {carpet: both, vent: []}}).carpet};
      }
    } catch { /* A missing or incomplete frame replaces the old one. */ }
    finally { window.clearTimeout(deadline); }
    if (request !== current || !key || scope(store.value) !== key) return;
    current = undefined;
    timer = window.setTimeout(read, dirty ? 0 : 12000);
    store.dispatch({ type: "result", liveCoverage });
  };
  const unsubscribe = store.subscribe(s => {
    const next = scope(s);
    if (key === next) return;
    stop();
    key = next;
    if (s.liveCoverage !== undefined) store.dispatch({type: "result", liveCoverage: undefined});
    if (key) void read();
  });
  return {
    refresh: () => {
      if (!key || scope(store.value) !== key) return;
      if (current) {
        dirty = true;
        return;
      }
      window.clearTimeout(timer);
      void read();
    },
    dispose: () => { unsubscribe(); stop(); },
  };
}
