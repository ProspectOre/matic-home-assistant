import { notice, type HassProjection, type WorkspaceNotice } from "./contracts";
import type { WorkspaceStore } from "./state";
import { auxiliaryFences, fenceTime, readMotionStatus, rememberQuiet, type ReadMotionStatus } from "./motion-recovery-evidence";
import { STOP_UNCONFIRMED, unconfirmed, type MotionCallbacks, type RobotMotionController, type SentCommand } from "./robot-motion-controller";

const SETTLEMENT_MS = 20_000;
/** Why the hold goes on, as the status line says it. */
const HELD = {
  busy: { key: "v4_reason_robot_operation_waiting", fallback: "Waiting for the robot to finish what it's doing." },
  unreachable: { key: "v4_robot_unanswered", fallback: "The robot isn't answering. Matic Map keeps trying." },
} as const;
const RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
/** What the robot does when a command came to nothing, and the notice that says so. */
const LOST: Record<NonNullable<SentCommand>, readonly [string, WorkspaceNotice]> = {
  start: ["quiet", notice("warning", "v4_notice_not_started", "The robot didn't start. Try again.")],
  stop: ["cleaning paused", notice("error", "v4_notice_not_stopped", "The robot didn't stop. Press Stop again.")],
  dock: ["quiet problem cleaning paused", notice("warning", "v4_notice_not_home", "The robot didn't go home. Check it, then try again.")],
  pause: ["cleaning", notice("warning", "v4_notice_not_paused", "The robot didn't pause. Try again.")],
  resume: ["paused", notice("warning", "v4_notice_not_resumed", "The robot didn't resume. Try again.")],
};

/** Whether the robot can be asked if an unconfirmed command is still under way. */
export function canAskRobot(state: WorkspaceStore["value"], p: HassProjection | null): boolean {
  return !!p?.entryKey && state.selection.entryId === p.entryKey && !!state.unconfirmedStart && state.command === "failed"
    && state.pageActive && state.host.administrator && state.host.connected && state.host.robotConnected
    && /^(idle|docked|cleaning|paused|problem)$/.test(p.activity);
}

/** Asks the robot what it is doing, and lets go of the command it settles. Null while it is too soon to ask. */
export async function askRobot(store: WorkspaceStore, motion: RobotMotionController,
  projection: () => HassProjection | null, read: ReadMotionStatus, disposed: () => boolean): Promise<"cleared" | "busy" | "unreachable" | number> {
  const [start, revision, scope] = motion.motionFence();
  const p = projection();
  if (!p?.entryKey || !canAskRobot(store.value, p)) return "busy";
  try {
    const keys = auxiliaryFences(p.entryKey);
    const sent = Math.max(start, ...keys.map(fenceTime));
    const early = sent + SETTLEMENT_MS - Date.now();
    if (early > 0) return Math.min(early, 60_000);
    const answer = await readMotionStatus(p.entryKey, read);
    const working = answer === "cleaning" || answer === "paused" || answer === "problem";
    // A clean goes on: the command is over once the robot is doing what Home Assistant shows.
    const settled = (at: HassProjection): boolean => working ? at.activity === answer : answer === "quiet" && /^(idle|docked)$/.test(at.activity);
    if (!settled(p)) return answer === "unreachable" ? answer : "busy";
    const [currentSent, currentRevision, currentScope] = motion.motionFence();
    const now = projection();
    if (disposed() || currentSent !== start || currentRevision !== revision || currentScope !== scope
      || now?.userKey !== p.userKey || now.entryKey !== p.entryKey || !canAskRobot(store.value, now) || !settled(now)) return "busy";
    // Re-read all tabs' Stop and Pause/Resume fences after the robot evidence.
    // Never erase a newer timestamp or use it as proof of the earlier command.
    if (keys.some(key => fenceTime(key) > sent)) return "busy";
    for (const key of keys) localStorage.removeItem(key);
    rememberQuiet(store, p, sent, working ? answer : "quiet");
    const shown = store.value.notice;
    const sentHere = motion.releaseMotionFence();
    const [without, lost] = sentHere ? LOST[sentHere] : ["", null];
    // Finish after this room leaves the robot cleaning until the room is done.
    const failed = without.includes(answer) && !(sentHere === "stop" && now.smartStop) && !(sentHere === "dock" && now.activity === "docked");
    // A notice that explains a failure stays. A command from this page that came to nothing says so.
    store.dispatch(shown && shown.key !== unconfirmed.key && shown.key !== STOP_UNCONFIRMED.key ? { type: "result", command: "idle" }
      : { type: "result", command: "idle", notice: failed && lost ? { ...lost } : null });
    return "cleared";
  } catch {
    return "unreachable";
  }
}

/**
 * Clears an unconfirmed command as soon as the robot itself says it is at
 * rest, or cleaning or paused as shown, so nobody has to ask for it. A page that closed, slept or lost Home
 * Assistant before the robot's report leaves such a command behind, and a
 * docked robot sends nothing that would end it. A cached report never decides:
 * the robot is asked, at least the settlement time after the command, and again
 * until it answers. Starts wait for that; Stop does not.
 */
export function watchHold(store: WorkspaceStore, motion: RobotMotionController,
  projection: () => HassProjection | null, read: ReadMotionStatus, disposed: () => boolean): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking = false;
  let tries = 0;
  const ask = async (): Promise<void> => {
    timer = undefined;
    if (disposed()) return;
    asking = true;
    const answer = await askRobot(store, motion, projection, read, disposed);
    asking = false;
    if (disposed() || !canAskRobot(store.value, projection())) return void (tries = 0);
    if (typeof answer === "number") {
      timer = setTimeout(() => void ask(), answer);
      return;
    }
    timer = setTimeout(() => void ask(), RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    if (answer !== "cleared" && store.value.holdReason !== HELD[answer]) store.dispatch({ type: "result", holdReason: HELD[answer] });
  };
  const check = (): void => {
    // A replaced controller still holds the command in memory, and would restore it.
    if (disposed()) {
      clearTimeout(timer);
      return void queueMicrotask(() => unsubscribe());
    }
    if (!canAskRobot(store.value, projection())) {
      clearTimeout(timer);
      timer = undefined;
      if (!asking) tries = 0;
    } else if (!asking) timer ??= setTimeout(() => void ask());
  };
  const unsubscribe = store.subscribe(check);
  check();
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
    // Stopped where it stands with a full bag: the Stop is over, but the robot isn't free to start.
    if (goal === null && p.activity === "problem") return "under-way";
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
      // Home Assistant fenced the Stop it accepted. The map's entry says so only once it is read again.
      const shown = store.value.resources.entry;
      const fenced = ended && p.activity === "idle" && service === "stop_intelligent_cleaning" && shown?.entryId === entry;
      store.dispatch({ type: "result", command: "idle", notice: null,
        ...(fenced ? { resources: { entry: { ...shown, stopSettlePending: true } } } : {}) });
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
