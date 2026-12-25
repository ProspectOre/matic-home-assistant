import { notice, type HassProjection, type WorkspaceNotice, type WorkspaceState } from "./contracts";
import { canCleanFloor, canPauseMotion, canResumeMotion, canStartMotion, type WorkspaceStore } from "./state";
import { entryCoherenceIdentity } from "./backend-contracts";
import { type Doing, quietCovers, readMotionStatus, readQuietMotion, renewQuiet, type ReadMotionStatus } from "./motion-recovery-evidence";

// A single record per robot, never an instruction to execute. IndexedDB
// serializes read/write transactions even for HA served over plain HTTP.
type Claim = { at: number; activity: string };
// A numeric fence still blocks Start unless the explicit recheck can renew it.
// Null gave up with no verdict: too slow, no storage, or the panel moved on.
type Decision = boolean | number | null | { readonly staleIdleThrough: number };
/** Admission won: when its claim was written, which other tabs may already remember as a start. */
export type Admission = { readonly claimed: number };
/** Nothing was sent, but the robot or another tab may be busy: the notice that asks for a check. */
export type Refusal = { readonly held: WorkspaceNotice };
const refused: Refusal = { held: notice("error", "v4_notice_not_sent_held", "Command not sent. The robot is busy. Try again in a moment.") };
const SETTLEMENT_MS = 20_000;
const fresh = (reported: number, now: number) => reported <= now && now - reported < 90_000;
const identity = (state: WorkspaceState) => state.resources.entry && entryCoherenceIdentity(state.resources.entry);

export async function reserveMotion(store: WorkspaceStore, projection: HassProjection, kind: string,
  at: number, initial: WorkspaceState, revision: number, current: () => boolean, read: ReadMotionStatus): Promise<null | number | Admission | Refusal> {
  const robot = projection.entryKey;
  if (!robot) return refused;
  const reported = projection.vacuumReportedAt ?? 0;
  // A start needs a robot at rest; Pause and Resume need the clean they act on.
  const doing: Doing = kind === "pause" ? "cleaning" : kind === "send_command" ? "paused" : "quiet";
  let verifiedThrough: number | null = null;
  let claimed = 0;
  // A tab that lost to this claim remembers its time as an unconfirmed start.
  const ownMark = (written: number) => written > 0
    && Number(localStorage.getItem("matic.start." + JSON.stringify([projection.userKey, robot]))) === written;
  const validate = (previous?: Claim, written = 0): Decision => {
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
      || (!shortcut && store.navigationRevision !== revision)) return null;
    const ready = { ...state, command: "idle" as const, unconfirmedStart: !!state.unconfirmedStart && !ownMark(written) };
    if (!(kind === "pause" ? canPauseMotion(ready)
      : kind === "send_command" ? canResumeMotion(ready)
        // A start admitted with a current map must still have it.
        : canStartMotion({ ...initial, command: "idle" }) ? canStartMotion(ready) : canCleanFloor(ready))) return false;

    const stopped = Number(localStorage.getItem("matic.stop." + robot));
    const fence = Math.max(previous?.at ?? 0, stopped);
    const toggle = Number(localStorage.getItem("matic.toggle." + robot));
    if (verifiedThrough !== null) {
      if (state.selection.roomIds !== initial.selection.roomIds
        || state.selection.roomSettings !== initial.selection.roomSettings
        || state.selection.useRoomSchedule !== initial.selection.useRoomSchedule) return null;
      // An on-demand read is evidence for this click only. A different tab
      // can claim motion or Stop while it is in flight; never outvote it.
      // Pause and Resume leave their own mark, which a settled one still covers.
      return kind === "start" ? (previous?.at ?? 0) === verifiedThrough && !stopped && !toggle
        : Math.max(fence, toggle) === verifiedThrough;
    }
    if (Math.max(fence, toggle) < at
      && quietCovers(store, projection, Math.max(fence, toggle), now, doing)) return true;
    // An active or recently issued claim still needs the normal recovery.
    // An old claim can be checked only once its settlement window has passed:
    // the last report may be long ago, or come from a clean that ended at once.
    if (kind === "start" && !stopped && !toggle && (!fence || fence <= at - SETTLEMENT_MS)
      && reported && reported <= now && (!fresh(reported, now) || (reported > fence && reported < fence + SETTLEMENT_MS)))
      return { staleIdleThrough: fence };
    // Home Assistant writes a report only when the robot's state changes, so a
    // robot paused for minutes, as for a full bag, has an old one that still
    // holds. Only a start needs a recent one.
    const known = kind === "start" ? fresh(reported, now) : reported <= now;
    // A status received after the last command can authorize a different
    // action. An unchanged state must also outlast the acknowledgement wait.
    if (fence && (fence >= at || !known || reported <= fence
      || ((kind === "start" || previous?.activity === state.activity || stopped === fence)
        && reported < fence + SETTLEMENT_MS))) return fence;
    return !reported || known;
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
      finish(null);
      try { transaction?.abort(); } catch { /* Already completed. */ }
    }, 3000);
    open.onupgradeneeded = () => open.result.createObjectStore("claims");
    open.onerror = open.onblocked = () => finish(null);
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
        transaction.onabort = () => { db.close(); finish(null); };
        transaction.oncomplete = () => {
          try {
            if (decision === true && !done) {
              try {
                decision = validate(previous, written);
                // A toggle cannot dispatch without its reload guard. If storage
                // fails, roll back only our own unsent claim below.
                if (decision === true && kind !== "start")
                  localStorage.setItem("matic.toggle." + robot, String(written));
              } catch { decision = null; }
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
            if (decision === true) claimed = written;
            finish(decision);
          } catch { finish(null); }
          finally { db.close(); }
        };
      } catch { db.close(); finish(null); }
    };
  });
  const outcome = (decision: Decision) => decision === true ? { claimed }
    : decision === false || (decision && typeof decision === "object") ? refused : decision;
  // The fresh-report path needs only one storage transaction.
  const decision = await reserve();
  if (decision && typeof decision === "object") {
    // A docked robot's HA entity can legitimately stop changing. Read the
    // robot, not its cache, then repeat admission under the same deadline.
    const remaining = 2250 - (Date.now() - at);
    if (remaining <= 0 || !current()) return null;
    const limit = AbortSignal.timeout(remaining);
    try {
      if (!await readQuietMotion(robot, read, limit) || !current()) return refused;
    } catch { return limit.aborted ? null : refused; }
    verifiedThrough = decision.staleIdleThrough;
    return outcome(await reserve());
  }
  if (typeof decision === "number") {
    if (await renewQuiet(store, projection, decision, at, current, read, doing)) return outcome(await reserve());
    // A reloaded page has no such evidence. Once the last command has had its
    // time, the robot's own answer settles a Pause or Resume, as it does a start.
    const remaining = 2250 - (Date.now() - at);
    if (doing !== "quiet" && decision <= at - SETTLEMENT_MS && remaining > 0 && current()
      && await readMotionStatus(robot, read, AbortSignal.timeout(remaining)).catch(() => null) === doing) {
      verifiedThrough = decision;
      return outcome(await reserve());
    }
  }
  return outcome(decision);
}
