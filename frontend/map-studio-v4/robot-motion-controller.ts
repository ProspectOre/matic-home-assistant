import { type MaticBackend } from "./backend";
import { notice, type HassProjection, type WorkspaceNotice } from "./contracts";
import { needsDraftConfirmation } from "./draft-navigation";
import type { Admission, Refusal } from "./motion-reservation";
import {
  canDockRobot,
  canPauseMotion,
  canResumeMotion,
  canCleanFloor,
  canStartMotion,
  canStartMapping,
  canStopMotion,
  roomKey,
  type WorkspaceStore,
} from "./state";

export interface MotionCallbacks {
  readonly projection: () => HassProjection | null;
  readonly disposed: () => boolean;
  readonly refreshCatalog: () => void;
  readonly failureNotice: (error: unknown, request: MotionRequest) => Promise<WorkspaceNotice>;
}

interface MotionRequest {
  readonly domain: string;
  readonly service: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export type SentCommand = "start" | "stop" | "dock" | "pause" | "resume" | null;

/** Drives that map a floor or look for the robot's place on one. */
const explores = (service: string): boolean => service === "start_mapping" || service === "find_on_map";
/** Whether an action only drives the robot, which then reports returning and never cleaning. */
export const isDrive = (service: string): boolean => service.startsWith("go_to_") || explores(service);

export const unconfirmed = notice("error", "v4_notice_action_unconfirmed", "Checking the robot.");
const WATCHED_MS = 60_000;
const notSent = notice("error", "v4_notice_not_sent", "Command not sent. Try again.");
export const STOP_UNCONFIRMED = notice(
  "error",
  "v4_notice_stop_unconfirmed",
  "Stop wasn't confirmed. The robot may still be moving.",
);
/** Owns command admission, supersession, and the transient motion indicator. */
export class RobotMotionController {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #callbacks: MotionCallbacks;
  #revision = 0;
  #scope = "";
  #sent = 0;
  /** The last command this page sent, while it has watched the robot ever since. */
  #last: readonly [number, SentCommand] = [0, null];
  #visit: { at: number; room: string | null; accepted: boolean } | undefined;
  /** Leaves the page a clean was started from, once Home Assistant or the robot shows that it began. */
  #began: (() => void) | undefined;

  // Only a timestamp is retained. Never store a command that could be replayed.
  #remember(at: number): void {
    this.#sent = at;
    try {
      if (at) localStorage.setItem(this.#scope, String(at));
      else localStorage.removeItem(this.#scope);
    } catch { /* Storage may be unavailable. Keep the in-memory guard. */ }
    this.#store.dispatch({ type: "result", unconfirmedStart: !!at, ...(at ? {} : { holdReason: null }) });
  }

  #fresh(reported: number = 0, delay: number, age = 90_000): boolean {
    const now = Date.now();
    return reported >= this.#sent + delay && reported <= now && now - reported < age;
  }

  readonly #otherTab = (event: StorageEvent) => {
    if (event.key !== this.#scope) return;
    if (event.newValue) this.observe();
    // A tab lets go of a command only on the robot's report, which settles that same command here.
    else if (Number(event.oldValue) === this.#sent) this.#release();
  };

  #release(settled?: boolean): void {
    this.#visit = undefined;
    this.#remember(0);
    if (settled || this.#store.value.command === "failed") this.#store.dispatch({ type: "result", command: "idle", notice: null });
  }

  observe(p = this.#callbacks.projection()): void {
    if (!p) return;
    // A clean can start and end while the robot is out of sight.
    if (!this.#store.value.pageActive || !p.host.connected || !p.host.robotConnected) this.#last = [0, null];
    const timestamp = (key: string) => Number(localStorage.getItem(key)) || 0;
    const scope = "matic.start." + JSON.stringify([p.userKey, p.entryKey]);
    if (this.#scope !== scope) {
      this.#scope = scope;
      this.#visit = undefined;
      this.#sent = 0;
      // Restore Stop and Pause/Resume fences before enabling a new clean on reload.
      try {
        this.#sent = Math.max(timestamp("matic.stop." + p.entryKey),
          timestamp("matic.toggle." + p.entryKey));
        if (this.#sent && this.#fresh(p.vacuumReportedAt, 20_000)) {
          this.#sent = 0;
          // Settled for good: kept, it would hold a start once this report is old.
          for (const key of ["matic.stop.", "matic.toggle."]) localStorage.removeItem(key + p.entryKey);
        }
      } catch { /* Storage unavailable. */ }
    }
    // A second tab can have sent a start since the last host update.
    try { this.#sent = Math.max(timestamp(scope), this.#sent); } catch { /* memory only */ }
    if (!!this.#sent !== !!this.#store.value.unconfirmedStart)
      this.#store.dispatch({ type: "result", unconfirmedStart: !!this.#sent });
    if (!this.#sent) return;
    const command = this.#store.value.command;
    // A room visit parks without starting a clean. The robot reports returning
    // while it drives there, which confirms a visit Home Assistant accepted.
    // An idle report alone cannot confirm arrival, nor can a room name cached
    // before dispatch.
    const visit = this.#visit?.at === this.#sent ? this.#visit : undefined;
    const visited = !!visit && (p.activity === "returning" ? visit.accepted
      : p.activity === "idle" && !!visit.room && roomKey(p.currentArea) === visit.room && this.#fresh(p.areaReportedAt, 1));
    // A clean may stay paused, or go on unchanged, long after its last report.
    // A plan's photo trip comes before its clean, so the start went through.
    const photographing = p.goingTo === "photo" && this.#last[1] === "start" && this.#last[0] === this.#sent;
    if (visited || photographing ? this.#fresh(p.vacuumReportedAt, 1)
      : (p.activity === "cleaning" || p.activity === "paused") && this.#fresh(p.vacuumReportedAt, 1, Infinity)) {
      this.#release((visited || photographing) && command === "starting");
      // A clean paused before Home Assistant answered gets no answer until it goes on.
      this.#leave();
    } else if (command === "idle") {
      this.#store.dispatch({ type: "result", command: "failed", notice: unconfirmed });
    }
  }

  #leave(): void {
    const began = this.#began;
    this.#began = undefined;
    began?.();
  }

  motionFence(): readonly [number, number, string] {
    this.observe();
    return [this.#sent, this.#revision, this.#scope];
  }

  /** Lets go of a command the robot is known to be done with, and names it if this page sent it and saw all that followed. */
  releaseMotionFence(): SentCommand {
    const [at, command] = this.#last;
    // A device can also sleep without a word to the page, which only the time shows.
    const sent = !!this.#sent && at === this.#sent && Date.now() - at < WATCHED_MS ? command : null;
    this.#remember(0);
    return sent;
  }
  #settleTimer: number | undefined;

  constructor(store: WorkspaceStore, backend: MaticBackend, callbacks: MotionCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#callbacks = callbacks;
    window.addEventListener("storage", this.#otherTab);
  }

  invalidate(): void {
    this.#visit = this.#began = undefined;
    this.#last = [0, null];
    this.#revision += 1;
    window.clearTimeout(this.#settleTimer);
  }

  dispose(): void {
    window.removeEventListener("storage", this.#otherTab);
    this.invalidate();
  }

  /** Sends one robot command. True once Home Assistant accepted it. */
  async dispatch(domain: string, service: string, data: Readonly<Record<string, unknown>>): Promise<boolean> {
    const projection = this.#callbacks.projection();
    if (projection) this.observe(projection);
    const state = this.#store.value;
    const entityId = projection?.vacuumEntityId;
    // Send to dock moves a parked robot, but like Stop it only ever ends motion.
    const docking = service === "return_to_base";
    const stopping = docking || service === "stop_intelligent_cleaning";
    // Pause and Resume change the motion of a clean already under way and settle like a start.
    const pausing = domain === "vacuum" && service === "pause";
    const resuming = domain === "vacuum" && service === "send_command" && data.command === "resume";
    if (!projection || !entityId || state.selection.entryId !== projection.entryKey
      || !(docking ? canDockRobot(state) : stopping ? canStopMotion(state) : pausing ? canPauseMotion(state)
        : resuming ? canResumeMotion(state) : explores(service) && !data.room ? canStartMapping(state) : service === "clean_room_sequence" ? canCleanFloor(state) : canStartMotion(state))) return false;
    // Stop must be reachable before a start acknowledges, even while the last
    // vacuum state still says docked. A newer Stop owns all subsequent UI
    // updates; a late start response must never replace its outcome.
    const revision = ++this.#revision;
    if (stopping) {
      try { localStorage.setItem("matic.stop." + projection.entryKey, String(Date.now())); } catch { /* Never block Stop. */ }
    }
    const current = (): boolean => !this.#callbacks.disposed()
      && revision === this.#revision && projection.entryKey === this.#callbacks.projection()?.entryKey;
    const toggle = pausing || resuming;
    const startingClean = !stopping && !toggle;
    const visiting = isDrive(service);
    const settlingCommand = stopping ? "settling" : "starting";
    let sent = 0;
    window.clearTimeout(this.#settleTimer);
    this.#store.dispatch({ type: "result", command: settlingCommand, notice: null });
    try {
      // A lost acknowledgement must not hold the controls forever.
      // Stop never waits on storage. Injected transports without a browser
      // reservation own their own serialization.
      if (!stopping && this.#backend.reserveMotion) {
        const reserved = await this.#backend.reserveMotion(this.#store, projection, toggle ? service : "start", current);
        if (!current()) return false;
        this.observe();
        if (typeof reserved === "number" && !this.#sent) this.#remember(reserved);
        // A tab that lost to this claim may have remembered it as a start already.
        const { claimed, held }: Partial<Admission & Refusal> = Object(reserved);
        if (!claimed || (!toggle && this.#sent && this.#sent !== claimed) || this.#store.value.activity !== state.activity) {
          // Nothing was sent and no command is known to be under way, so nothing holds the panel.
          if (this.#store.value.command === "starting") this.#store.dispatch({ type: "result",
            command: this.#sent ? "failed" : "idle", notice: this.#sent ? unconfirmed : held ?? notSent });
          return false;
        }
      }
      sent = Date.now();
      this.#remember(sent);
      // A drive can end before anyone sees it, so an idle robot never shows that it didn't go.
      this.#last = [sent, visiting ? null : docking ? "dock" : stopping ? "stop" : pausing ? "pause" : resuming ? "resume" : "start"];
      const rooms = visiting ? state.resources.plans.value?.rooms : undefined;
      const room = roomKey(rooms?.find(({ roomId }) => roomId === data.room)?.name ?? null);
      this.#visit = visiting ? { at: sent, accepted: false,
        room: rooms?.filter(({ name }) => roomKey(name) === room).length === 1 ? room : null } : undefined;
      // The clean is on Home now, so its own page would only hold a spent form.
      // Unsaved edits stay: room-preview-controller.ts drops an area drawn for this clean alone.
      const home = { type: "open-workflow", workflow: "none" } as const;
      this.#began = !startingClean || visiting || !/^(rooms|plan|areaReview)$/.test(state.workflow) ? undefined : () => {
        if (this.#store.value.workflow === state.workflow && !needsDraftConfirmation(this.#store.value, home)) this.#store.dispatch(home);
      };
      const reply = this.#backend.service(domain, service, data, entityId, { acknowledgementTimeout: "mutation" });
      // The robot's report, or a Smart Stop's phase, settles these. Without
      // the chunk the hold stays.
      if (!startingClean || visiting) void import("./motion-status").then(({ settleAccepted }) =>
        settleAccepted(this.#store, this, this.#callbacks, projection, service, data, sent, reply)).catch(() => undefined);
      await reply;
      if (!current()) return false;
      if (this.#visit?.at === sent) {
        this.#visit.accepted = true;
        this.observe();
      }
      if (startingClean) {
        // Service acceptance can precede the first robot update. Keep Start
        // locked through that gap, including when the response arrives last.
        void this.#callbacks.refreshCatalog();
        this.#leave();
        if ((visiting && !this.#sent) || this.#store.value.activity === "cleaning" || this.#store.value.activity === "paused") {
          this.#store.dispatch({ type: "result", command: "idle" });
          return true;
        }
      }
      // A Pause or Resume the robot already reported has settled; a later
      // report settles it as it enters or leaves paused (effects.ts). A Smart
      // Stop's phase can settle it before the reply too (motion-status.ts).
      if (toggle ? this.#store.value.activity !== state.activity : stopping && this.#store.value.command !== settlingCommand) {
        this.#store.dispatch({ type: "result", command: "idle" });
        return true;
      }
      this.#store.dispatch({ type: "result", command: settlingCommand });

      this.#settleTimer = window.setTimeout(() => {
        if (!current() || this.#store.value.command !== settlingCommand) return;
        this.#store.dispatch(this.#sent
          ? { type: "result", command: "failed", notice: unconfirmed }
          : { type: "result", command: "idle" });
      }, 15_000);
      return true;
    } catch (error) {
      if (!current()) return false;
      if (visiting && !this.#sent) return true;
      const failureNotice = stopping && !docking ? STOP_UNCONFIRMED : !sent ? notSent
        : await this.#callbacks.failureNotice(error, { domain, service, data });
      if (!current() || (!startingClean && this.#store.value.command !== settlingCommand)) return false;
      // Home Assistant said why the robot stays where it is, so it can be asked again.
      if (docking && /^dock_held_by_/.test(Object(error).translation_key)) this.releaseMotionFence();
      // A start whose answer only never came is no failure once the robot cleans.
      const shown = startingClean && !this.#sent && failureNotice === unconfirmed;
      // Photos before a clean outlast that wait. If the clean is refused after them, say why.
      if (shown) void (error as { completion?: Promise<unknown> }).completion?.catch(async (late: unknown) => {
        const refused = await this.#callbacks.failureNotice(late, { domain, service, data });
        if (current()) this.#store.dispatch({ type: "result", command: "idle", notice: refused });
      });
      this.#store.dispatch({
        type: "result",
        // Nothing was sent, or the robot already showed its effect: nothing is left to wait for.
        command: this.#sent ? "failed" : "idle",
        notice: shown ? null : failureNotice,
      });
      return shown;
    }
  }
}
