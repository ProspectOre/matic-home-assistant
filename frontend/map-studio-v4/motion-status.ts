import { notice, type HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";
import { auxiliaryFences, fenceTime, rememberQuiet } from "./motion-recovery-evidence";
import type { RobotMotionController } from "./robot-motion-controller";

/** Loaded only when the command guard needs a fresh robot read. */
async function readQuietMotion(entryId: string, read: (path: string) => Promise<unknown>): Promise<boolean> {
  const response = await read(`/api/matic_robot/motion_status/${encodeURIComponent(entryId)}`);
  return !!response && typeof response === "object" && "quiet" in response && response.quiet === true;
}

export function quietMotionStillCurrent(previous: HassProjection, current: HassProjection | null,
  state: WorkspaceStore["value"]): boolean {
  return current?.entryKey === previous.entryKey && current.userKey === previous.userKey
    && state.host.administrator && state.host.connected && state.host.robotConnected
    && state.resources.catalog.status === "ready" && state.coherence === "current"
    && (current.activity === "idle" || current.activity === "docked");
}


const SETTLEMENT_MS = 20_000;
const fresh = (reported: number | undefined, sent: number): boolean => {
  const now = Date.now();
  return reported !== undefined && reported >= sent + SETTLEMENT_MS
    && reported <= now && now - reported < 90_000;
};

async function recheckMotion(store: WorkspaceStore, motion: RobotMotionController,
  projection: () => HassProjection | null, read: (path: string) => Promise<unknown>,
  disposed: () => boolean): Promise<boolean> {
  const [start, revision, scope] = motion.motionFence();
  const p = projection();
  if (!p?.entryKey) return !start;
  try {
    const keys = auxiliaryFences(p.entryKey);
    const sent = Math.max(start, ...keys.map(fenceTime));
    // A reservation that failed before dispatch leaves no fence. Clear only
    // the failed UI state even when the robot is still cleaning or paused.
    if (!sent) return true;
    if (p.activity !== "idle" && p.activity !== "docked") return false;
    const generation = store.value.generation;
    const direct = !fresh(p.vacuumReportedAt, sent);
    if (direct) {
      if (!fresh(Date.now(), sent) || !await readQuietMotion(p.entryKey, read)) return false;
      const [currentSent, currentRevision, currentScope] = motion.motionFence();
      if (disposed() || currentSent !== start || currentRevision !== revision || currentScope !== scope
        || store.value.generation !== generation
        || !quietMotionStillCurrent(p, projection(), store.value)) return false;
    }
    // Re-read all tabs' Stop and Pause/Resume fences after the robot evidence.
    // Never erase a newer timestamp or use it as proof of the earlier command.
    if (keys.some(key => fenceTime(key) > sent)) return false;
    for (const key of keys) localStorage.removeItem(key);
    if (direct) rememberQuiet(store, p, sent);
    motion.releaseMotionFence();
    return true;
  } catch {
    return false;
  }
}

export async function settleStatusRecheck(store: WorkspaceStore, entryId: string | null,
  motion: RobotMotionController, projection: () => HassProjection | null,
  read: (path: string) => Promise<unknown>, disposed: () => boolean): Promise<void> {
  const state = store.value;
  if (disposed() || state.selection.entryId !== entryId || state.resources.catalog.status !== "ready"
    || !state.host.connected || !state.host.robotConnected
    || state.coherence !== "current" || state.command !== "failed") return;
  const recovered = await recheckMotion(store, motion, projection, read, disposed);
  const current = store.value;
  if (disposed() || current.selection.entryId !== entryId || current.command !== "failed") return;
  if (recovered && !current.unconfirmedStart) {
    store.dispatch({ type: "result", command: "idle", notice: notice("info", "v4_notice_status_refreshed", "Status updated.") });
  } else {
    store.dispatch({ type: "result", notice: notice("warning", "v4_no_new_report", "No new robot status. Check the robot before sending another command.") });
  }
}
