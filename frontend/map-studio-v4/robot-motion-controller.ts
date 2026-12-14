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

const STOP_UNCONFIRMED = notice(
  "error",
  "v4_notice_stop_unconfirmed",
  "Home Assistant can't confirm the robot stopped, so press Stop again if it's still moving.",
);
/** Owns command admission, supersession, and the transient motion indicator. */
export class RobotMotionController {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #callbacks: MotionCallbacks;
  #revision = 0;
  #settleTimer: number | null = null;

  constructor(store: WorkspaceStore, backend: MaticBackend, callbacks: MotionCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#callbacks = callbacks;
  }

  invalidate(): void {
    this.#revision += 1;
    this.#clearSettleTimer();
  }

  dispose(): void {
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
    const state = this.#store.value;
    const projection = this.#callbacks.projection();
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
    const entryKey = projection.entryKey;
    const current = (): boolean => !this.#callbacks.disposed()
      && revision === this.#revision && entryKey === this.#callbacks.projection()?.entryKey;
    const toggle = pausing || resuming;
    const settlingCommand = stopping ? "settling" : "starting";
    this.#clearSettleTimer();
    this.#store.dispatch({ type: "result", command: settlingCommand, notice: null });
    try {
      // A lost acknowledgement must not hold the controls forever.
      const managed = domain === "matic_robot" && (service === "clean_room_sequence" || service === "run_selected_plan");
      await this.#backend.service(domain, service, data, entityId, stopping || toggle || managed ? { acknowledgementTimeout: "mutation" } : undefined);
      if (!current()) return false;
      if (stopping && data.stop_now !== true && this.#store.value.smartStop) {
        // The backend has confirmed that this run will finish its current
        // entry; the user can now choose the explicit immediate override.
        this.#store.dispatch({ type: "result", command: "idle" });
        return true;
      }
      if (managed) {
        // Service acceptance can precede the first robot update. Keep Start
        // locked through that gap, including when the response arrives last.
        void this.#callbacks.refreshCatalog();
        if (this.#store.value.activity === "cleaning" || this.#store.value.activity === "paused") {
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
        this.#store.dispatch(managed
          ? { type: "result", command: "failed", notice: notice("error", "v4_notice_action_unconfirmed", "Home Assistant can't confirm that command, so check the robot before trying again.") }
          : { type: "result", command: "idle" });
      }, 15_000);
      return true;
    } catch (error) {
      if (!current()) return false;
      const failureNotice = stopping ? STOP_UNCONFIRMED
        : await this.#callbacks.failureNotice(error, { domain, service, data });
      if (!current() || (toggle && this.#store.value.command !== "starting")) return false;
      this.#store.dispatch({
        type: "result",
        command: toggle ? "idle" : "failed",
        notice: failureNotice,
      });
      return false;
    }
  }
}
