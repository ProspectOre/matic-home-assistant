import type { HassProjection, WorkspaceState } from "./contracts";
import { canPauseMotion, canResumeMotion, canStartMotion, type WorkspaceStore } from "./state";
import { entryCoherenceIdentity } from "./backend-contracts";
import { quietCovers, renewQuiet, type ReadMotionStatus } from "./motion-recovery-evidence";

// A single record per robot, never an instruction to execute. IndexedDB
// serializes read/write transactions even for HA served over plain HTTP.
type Claim = { at: number; activity: string };
type Decision = boolean | number; // a timestamp requires a newer robot report
const fresh = (reported: number, now: number) => reported <= now && now - reported < 90_000;
const identity = (state: WorkspaceState) => state.resources.entry && entryCoherenceIdentity(state.resources.entry);

export async function reserveMotion(store: WorkspaceStore, projection: HassProjection, kind: string,
  at: number, initial: WorkspaceState, revision: number, current: () => boolean, read: ReadMotionStatus): Promise<Decision> {
  const robot = projection.entryKey;
  if (!robot) return false;
  const reported = projection.vacuumReportedAt ?? 0;
  const validate = (previous?: Claim): Decision => {
    const state = store.value, now = Date.now();
    // The Home shortcut's internal Run view returns to Home at Starting.
    const shortcut = initial.workflow === "plan" && initial.planOrigin === "home"
      && state.workflow === "none" && store.navigationRevision === revision + 1;
    if (!current() || now - at > 3000 || state.command !== "starting" || !state.pageActive
      || state.generation !== initial.generation || state.owner?.userKey !== initial.owner?.userKey
      || state.selection.entryId !== robot || state.selection.floorId !== initial.selection.floorId
      || state.activity !== initial.activity || identity(initial) !== identity(state)
      || state.lastRun?.runId !== initial.lastRun?.runId
      || (state.resources.queue.value?.runId ?? null) !== (initial.resources.queue.value?.runId ?? null)
      || (!shortcut && store.navigationRevision !== revision)) return false;
    const ready = { ...state, command: "idle" as const };
    if (!(kind === "pause" ? canPauseMotion(ready)
      : kind === "send_command" ? canResumeMotion(ready) : canStartMotion(ready))) return false;

    const stopped = Number(localStorage.getItem("matic.stop." + robot));
    const fence = Math.max(previous?.at ?? 0, stopped);
    const toggle = Number(localStorage.getItem("matic.toggle." + robot));
    if (kind === "start" && Math.max(fence, toggle) < at
      && quietCovers(store, projection, Math.max(fence, toggle), now)) return true;
    // A status received after the last command can authorize a different
    // action. An unchanged state must also outlast the acknowledgement wait.
    if (fence && (fence >= at || !fresh(reported, now) || reported <= fence
      || ((kind === "start" || previous?.activity === state.activity || stopped === fence)
        && reported < fence + 20_000))) return fence;
    return !reported || fresh(reported, now);
  };

  const reserve = () => new Promise<Decision>(resolve => {
    const open = indexedDB.open("matic.motion", 1);
    let transaction: IDBTransaction | undefined;
    let done = false;
    const finish = (decision: Decision) => {
      done = true;
      clearTimeout(timer);
      resolve(decision);
    };
    const timer = setTimeout(() => {
      finish(false);
      try { transaction?.abort(); } catch { /* Already completed. */ }
    }, 3000);
    open.onupgradeneeded = () => open.result.createObjectStore("claims");
    open.onerror = open.onblocked = () => finish(false);
    open.onsuccess = () => {
      const db = open.result;
      if (done) { db.close(); return; }
      let decision: Decision = false;
      let previous: Claim | undefined;
      let written = 0;
      try {
        transaction = db.transaction("claims", "readwrite");
        const claims = transaction.objectStore("claims");
        const read = claims.get(robot);
        read.onsuccess = () => {
          if (done) return;
          previous = read.result;
          decision = validate(previous);
          if (decision === true) {
            written = Date.now();
            claims.put({ at: written, activity: initial.activity }, robot);
          }
        };
        transaction.onabort = () => { db.close(); finish(false); };
        transaction.oncomplete = () => {
          try {
            if (decision === true && !done) {
              try {
                decision = validate(previous);
                // A toggle cannot dispatch without its reload guard. If storage
                // fails, roll back only our own unsent claim below.
                if (decision === true && kind !== "start")
                  localStorage.setItem("matic.toggle." + robot, String(written));
              } catch { decision = false; }
            }
            if (written && (done || decision !== true)) {
              // A superseding Stop or context switch during commit must not
              // leave an unsent command pending or erase another tab's claim.
              const rollback = db.transaction("claims", "readwrite").objectStore("claims");
              const latest = rollback.get(robot);
              latest.onsuccess = () => {
                if (latest.result?.at !== written) return;
                if (previous) rollback.put(previous, robot);
                else rollback.delete(robot);
              };
            }
            finish(decision);
          } catch { finish(false); }
          finally { db.close(); }
        };
      } catch { db.close(); finish(false); }
    };
  });
  // An ordinary Start need not wait for a robot read. Retry only a rejected
  // reservation covered by earlier evidence, in a new atomic transaction.
  const decision = await reserve();
  return kind === "start" && typeof decision === "number"
    && await renewQuiet(store, projection, decision, at, current, read) ? reserve() : decision;
}
