import { type MaticBackend } from "./backend";
import { notice, type HassProjection, type WorkspaceNotice } from "./contracts";
import {
  canPauseMotion,
  canResumeMotion,
  canStartMotion,
  canStopMotion,
  type WorkspaceStore,
} from "./state";

interface MotionCallbacks {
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

export const unconfirmed = notice("error", "v4_notice_action_unconfirmed", "Command unconfirmed. Check the robot before sending another.");
export const STOP_UNCONFIRMED = notice(
  "error",
  "v4_notice_stop_unconfirmed",
  "Check whether the robot stopped.",
);
/** Owns command admission, supersession, and the transient motion indicator. */
export class RobotMotionController {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #callbacks: MotionCallbacks;
  #revision = 0;
  #scope = "";
  #sent = 0;
  #visit: { at: number; name: string } | undefined;

  // Only a timestamp is retained. Never store a command that could be replayed.
  #remember(at: number): void {
    this.#sent = at;
    try {
      if (at) localStorage.setItem(this.#scope, String(at));
      else localStorage.removeItem(this.#scope);
    } catch { /* Storage may be unavailable. Keep the in-memory guard. */ }
    this.#store.dispatch({ type: "result", unconfirmedStart: !!at });
  }

  #fresh(reported: number = 0, delay: number): boolean {
    const now = Date.now();
    return reported >= this.#sent + delay && reported <= now && now - reported < 90_000;
  }

  readonly #otherTab = (event: StorageEvent) => {
    // A peer can add a fence. Only this panel's own report can release it.
    if (event.key === this.#scope && event.newValue) this.observe();
  };

  observe(p = this.#callbacks.projection()): void {
    if (!p) return;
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
        if (this.#fresh(p.vacuumReportedAt, 20_000)) this.#sent = 0;
      } catch { /* Storage unavailable. */ }
    }
    // A second tab can have sent a start since the last host update.
    try { this.#sent = Math.max(timestamp(scope), this.#sent); } catch { /* memory only */ }
    if (!!this.#sent !== !!this.#store.value.unconfirmedStart)
      this.#store.dispatch({ type: "result", unconfirmedStart: !!this.#sent });
    if (!this.#sent) return;
    const command = this.#store.value.command;
    // A room visit parks without starting a clean. An idle report alone
    // cannot confirm arrival, nor can a room name cached before dispatch.
    const arrived = this.#visit?.at === this.#sent && p.activity === "idle"
      && p.currentArea === this.#visit.name && this.#fresh(p.areaReportedAt, 1);
    if ((arrived || p.activity === "cleaning" || p.activity === "paused") && this.#fresh(p.vacuumReportedAt, 1)) {
      this.#remember(0);
      if (command === "failed" || (arrived && command === "starting")) this.#store.dispatch({ type: "result", command: "idle", notice: null });
    } else if (command === "idle") {
      this.#store.dispatch({ type: "result", command: "failed", notice: unconfirmed });
    }
  }

  async rechecked(): Promise<boolean> {
    this.observe();
    if (!this.#sent) return true;
    const p = this.#callbacks.projection();
    if (!p || !p.entryKey || !["idle", "docked"].includes(p.activity)) return false;
    if (this.#fresh(p.vacuumReportedAt, 20_000)) {
      this.#remember(0);
      return true;
    }
    const sent = this.#sent, revision = this.#revision, scope = this.#scope;
    if (!this.#fresh(Date.now(), 20_000)) return false;
    try {
      if (await this.#backend.confirmQuietMotion(p.entryKey) !== true) return false;
    } catch {
      return false;
    }
    this.observe();
    const current = this.#callbacks.projection(), state = this.#store.value;
    if (this.#callbacks.disposed() || this.#sent !== sent || this.#revision !== revision
      || this.#scope !== scope || current?.entryKey !== p.entryKey || current.userKey !== p.userKey
      || !state.host.administrator || !state.host.connected || !state.host.robotConnected
      || state.resources.catalog.status !== "ready" || state.coherence !== "current"
      || !["idle", "docked"].includes(current.activity)) return false;
    this.#remember(0);
    return true;
  }
  #settleTimer: number | null = null;

  constructor(store: WorkspaceStore, backend: MaticBackend, callbacks: MotionCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#callbacks = callbacks;
    window.addEventListener("storage", this.#otherTab);
  }

  invalidate(): void {
    this.#visit = undefined;
    this.#revision += 1;
    this.#clearSettleTimer();
  }

  dispose(): void {
    window.removeEventListener("storage", this.#otherTab);
    this.invalidate();
  }

  #clearSettleTimer(): void {
    window.clearTimeout(this.#settleTimer ?? undefined);
    this.#settleTimer = null;
  }

  async dispatch(domain: string, service: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await this.dispatchConfirmed(domain, service, data);
  }

  async dispatchConfirmed(domain: string, service: string, data: Readonly<Record<string, unknown>>): Promise<boolean> {
    const projection = this.#callbacks.projection();
    if (projection) this.observe(projection);
    const state = this.#store.value;
    const entityId = projection?.vacuumEntityId;
    const stopping = service === "stop_intelligent_cleaning"
      || (domain === "vacuum" && service === "return_to_base");
    // Pause and Resume change the motion of a clean already under way and settle like a start.
    const pausing = domain === "vacuum" && service === "pause";
    const resuming = domain === "vacuum" && service === "send_command" && data.command === "resume";
    if (!projection || !entityId || state.selection.entryId !== projection.entryKey
      || !(stopping ? canStopMotion(state) : pausing ? canPauseMotion(state)
        : resuming ? canResumeMotion(state) : canStartMotion(state))) return false;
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
    const settlingCommand = stopping ? "settling" : "starting";
    this.#clearSettleTimer();
    this.#store.dispatch({ type: "result", command: settlingCommand, notice: null });
    try {
      // A lost acknowledgement must not hold the controls forever.
      const startingClean = !stopping && !toggle;
      // Stop never waits on storage. Injected transports without a browser
      // reservation own their own serialization.
      if (!stopping && this.#backend.reserveMotion) {
        const reserved = await this.#backend.reserveMotion(this.#store, projection, toggle ? service : "start", current);
        if (!current()) return false;
        this.observe();
        if (typeof reserved === "number" && !this.#sent) this.#remember(reserved);
        if (reserved !== true || (!toggle && this.#sent) || this.#store.value.activity !== state.activity) {
          if (this.#store.value.command === "starting") this.#store.dispatch({ type: "result", command: "failed", notice: unconfirmed });
          return false;
        }
      }
      this.#remember(Date.now());
      const rooms = service === "go_to_room" ? state.resources.plans.value?.rooms : undefined;
      const name = rooms?.find(room => room.roomId === data.room)?.name;
      this.#visit = name && rooms?.filter(room => room.name === name).length === 1 ? { at: this.#sent, name } : undefined;
      await this.#backend.service(domain, service, data, entityId, { acknowledgementTimeout: "mutation" });
      if (!current()) return false;
      if (stopping && data.stop_now !== true && this.#store.value.smartStop) {
        // The backend has confirmed that this run will finish its current
        // entry; the user can now choose the explicit immediate override.
        this.#store.dispatch({ type: "result", command: "idle" });
        return true;
      }
      if (startingClean) {
        // Service acceptance can precede the first robot update. Keep Start
        // locked through that gap, including when the response arrives last.
        void this.#callbacks.refreshCatalog();
        if ((service === "go_to_room" && !this.#sent) || this.#store.value.activity === "cleaning" || this.#store.value.activity === "paused") {
          this.#store.dispatch({ type: "result", command: "idle" });
          return true;
        }
      }
      // A Pause or Resume the robot already reported has settled; a later
      // report settles it as it enters or leaves paused (effects.ts).
      if (toggle && this.#store.value.activity !== state.activity) {
        this.#store.dispatch({ type: "result", command: "idle" });
        return true;
      }
      this.#store.dispatch({ type: "result", command: settlingCommand });

      this.#settleTimer = window.setTimeout(() => {
        this.#settleTimer = null;
        if (!current() || this.#store.value.command !== settlingCommand) return;
        this.#store.dispatch(this.#sent
          ? { type: "result", command: "failed", notice: unconfirmed }
          : { type: "result", command: "idle" });
      }, 15_000);
      return true;
    } catch (error) {
      if (!current()) return false;
      if (service === "go_to_room" && !this.#sent) return true;
      const failureNotice = stopping ? STOP_UNCONFIRMED
        : await this.#callbacks.failureNotice(error, { domain, service, data });
      if (!current() || (toggle && this.#store.value.command !== "starting")) return false;
      this.#store.dispatch({
        type: "result",
        command: "failed",
        notice: failureNotice,
      });
      return false;
    }
  }
}
