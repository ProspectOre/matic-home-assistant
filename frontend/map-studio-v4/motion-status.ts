import { notice, type HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";
import { auxiliaryFences, fenceTime, readQuietMotion, rememberQuiet } from "./motion-recovery-evidence";
import type { MotionCallbacks, RobotMotionController } from "./robot-motion-controller";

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

const noNewReport = notice("warning", "v4_no_new_report", "No new robot status. Check the robot before sending another command.");

export async function settleStatusRecheck(store: WorkspaceStore, entryId: string | null,
  motion: RobotMotionController, projection: () => HassProjection | null,
  read: (path: string) => Promise<unknown>, disposed: () => boolean): Promise<void> {
  const state = store.value;
  if (disposed() || state.selection.entryId !== entryId || state.command !== "failed") return;
  if (!state.host.administrator) return;
  if (state.resources.catalog.status !== "ready" || !state.host.connected || !state.host.robotConnected
    || state.coherence !== "current") {
    store.dispatch({ type: "result", notice: { ...noNewReport } });
    return;
  }
  const recovered = await recheckMotion(store, motion, projection, read, disposed);
  const current = store.value;
  if (disposed() || current.selection.entryId !== entryId || current.command !== "failed") return;
  if (recovered && !current.unconfirmedStart) {
    store.dispatch({ type: "result", command: "idle", notice: notice("success", "v4_notice_command_hold_cleared", "Command hold cleared.") });
  } else {
    store.dispatch({ type: "result", notice: { ...noNewReport } });
  }
}

const OUT: ReadonlySet<string> = new Set(["cleaning", "paused", "returning", "recharging", "heading_to_sink", "waiting_for_refill"]);
const HOME: ReadonlySet<string> = new Set(["returning", "docked", "idle"]);

/**
 * Settles a Stop, dock, Pause or Resume that Home Assistant accepted once the
 * robot reports its effect, so it leaves no hold on the next command. The robot
 * must have changed activity since the command was sent: one that was out is on
 * its way home or at rest, one sent to its dock is on its way or there, or it
 * paused or resumed as asked. Both reports carry Home Assistant's clock, so a
 * browser clock that is off cannot hide the change. Finish after this room
 * sends the robot nothing; the plan's own phase settles it, and shows that Home
 * Assistant accepted it even before the reply, so Stop now is offered at once.
 * A trip to a room or spot has ended once the robot is idle after it reported
 * the drive, so the next command need not wait out the time a start without any
 * report is given. A robot already in that room can report idle before it leaves.
 * A lost reply, a page reload and a Stop sent before the robot left the dock
 * never settle here and keep their hold.
 */
export function settleAccepted(store: WorkspaceStore, motion: RobotMotionController,
  callbacks: Pick<MotionCallbacks, "projection" | "disposed">, before: HassProjection,
  service: string, data: Readonly<Record<string, unknown>>, sent: number, reply: Promise<unknown>): void {
  const entry = before.entryKey;
  if (!entry) return;
  const goal = service === "pause" ? "paused" : service === "send_command" ? "cleaning" : null;
  const visiting = service.startsWith("go_to_");
  let accepted = false;
  let drove = false;
  const effect = (p: HassProjection): "ended" | "under-way" | "replaced" | null => {
    if (visiting) {
      if (p.activity === "returning") drove = true;
      if (!accepted || store.value.unconfirmedStart || p.activity === "returning") return null;
      return p.activity !== "idle" ? "replaced" : drove ? "ended" : null;
    }
    if (goal === null && data.stop_now !== true && p.smartStop) return "under-way";
    if (!accepted || p.activity === before.activity || !((p.vacuumReportedAt ?? 0) > (before.vacuumReportedAt ?? 0))) return null;
    if ((OUT.has(before.activity) || service === "return_to_base") && HOME.has(p.activity)) return "ended";
    return p.activity === goal ? "under-way" : null;
  };
  const settle = (p: HassProjection, ended: boolean): void => {
    // Reading the fence also moves the controller to this robot. After a
    // switch between robots the store changes first, and releasing the fence
    // then would drop the other robot's hold and keep this one's.
    const [held] = motion.motionFence();
    const keys = auxiliaryFences(entry);
    let newer = held > sent;
    try {
      newer ||= ["matic.start." + JSON.stringify([p.userKey, entry]), ...keys].some(key => fenceTime(key) > sent);
      for (const key of keys) if (fenceTime(key) <= sent) localStorage.removeItem(key);
    } catch { /* Without storage no other tab can hold a command. */ }
    // A newer command, from this tab or another, keeps its own hold.
    if (newer) return;
    const { command, unconfirmedStart } = store.value;
    if (ended) rememberQuiet(store, p, sent);
    motion.releaseMotionFence();
    if (command === "settling" || (command === "failed" && unconfirmedStart)) {
      store.dispatch({ type: "result", command: "idle", notice: null });
    }
  };
  let waiting = true;
  const stop = (): void => {
    waiting = false;
    queueMicrotask(() => unsubscribe());
  };
  const check = (): void => {
    if (!waiting) return;
    const p = callbacks.projection();
    const seen = p?.entryKey === entry && p.userKey === before.userKey ? effect(p) : null;
    if (!seen && !callbacks.disposed()) return;
    stop();
    if (p && seen && seen !== "replaced" && !callbacks.disposed()) settle(p, seen === "ended");
  };
  const unsubscribe = store.subscribe(check);
  void reply.then(() => { accepted = true; }, stop);
  check();
}
