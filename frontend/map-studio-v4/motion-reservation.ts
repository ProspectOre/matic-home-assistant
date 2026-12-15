import type { HassProjection, WorkspaceState } from "./contracts";
import { canPauseMotion, canResumeMotion, canStartMotion, type WorkspaceStore } from "./state";
import { entryCoherenceIdentity } from "./backend-contracts";

// Read/write transactions on one object store serialize across same-origin
// tabs, including HA served over plain HTTP where Web Locks are unavailable.
// Store only the last admission time. Never queue an action for later replay.
function claim(robot: string, kind: string, reported = 0): Promise<boolean> {
  return new Promise(resolve => {
    const open = indexedDB.open("matic.motion", 1);
    let transaction: IDBTransaction | undefined;
    let done = false;
    const finish = (accepted: boolean) => {
      done = true;
      clearTimeout(timer);
      resolve(accepted);
    };
    const timer = setTimeout(() => {
      finish(false);
      try { transaction?.abort(); } catch { /* Already completed. */ }
    }, 3000);
    open.onupgradeneeded = () => open.result.createObjectStore("claims");
    open.onerror = open.onblocked = () => finish(false);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (done) return;
        transaction = db.transaction("claims", "readwrite");
        const store = transaction.objectStore("claims");
        const key = [robot, kind];
        const read = store.get(key);
        let claimed = false;
        read.onsuccess = () => {
          const now = Date.now();
          const last = read.result as number | undefined;
          if (done || (last !== undefined && now - last <= 15_000
            && (kind === "start" || !(reported > last && reported <= now)))) return;
          store.put(now, key);
          claimed = true;
        };
        transaction.oncomplete = () => finish(claimed);
        transaction.onabort = () => finish(false);
      } catch { finish(false); }
      finally { db.close(); }
    };
  });
}

export async function reserveMotion(store: WorkspaceStore, projection: HassProjection, kind: string,
  at: number, initial: WorkspaceState, revision: number): Promise<boolean> {
  const robot = projection.entryKey;
  if (!robot || Date.now() - at > 3000 || !await claim(robot, kind, projection.vacuumReportedAt)) return false;
  const state = store.value;
  const stopped = Number(localStorage.getItem("matic.stop." + robot));
  // Include a preflight that finished just after another tab pressed Stop.
  if (stopped && (stopped >= at || (at - stopped < 15_000
    && !((projection.vacuumReportedAt ?? 0) > stopped)))) return false;
  if (state.command !== "starting" || state.generation !== initial.generation
    || state.owner?.userKey !== initial.owner?.userKey || state.selection.entryId !== robot
    || store.navigationRevision !== revision || Date.now() - at > 3000) return false;
  const ready = { ...state, command: "idle" as const };
  if (kind === "pause") return canPauseMotion(ready);
  if (kind === "send_command") return canResumeMotion(ready);
  const before = initial.resources.entry, after = state.resources.entry;
  return !!before && !!after && entryCoherenceIdentity(before) === entryCoherenceIdentity(after)
    && initial.selection.floorId === state.selection.floorId && canStartMotion(ready);
}
