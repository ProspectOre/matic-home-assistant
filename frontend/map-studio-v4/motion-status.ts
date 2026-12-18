import { notice, type HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";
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
  const [sent, revision, scope] = motion.motionFence();
  if (!sent) return true;
  const p = projection();
  if (!p?.entryKey || (p.activity !== "idle" && p.activity !== "docked")) return false;
  try {
    if (!fresh(p.vacuumReportedAt, sent)) {
      if (!fresh(Date.now(), sent) || !await readQuietMotion(p.entryKey, read)) return false;
      const [currentSent, currentRevision, currentScope] = motion.motionFence();
      if (disposed() || currentSent !== sent || currentRevision !== revision || currentScope !== scope
        || !quietMotionStillCurrent(p, projection(), store.value)) return false;
    }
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
