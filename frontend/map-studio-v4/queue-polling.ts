import type { MaticBackend } from "./backend";
import type { WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";
import { ResourceRequests } from "./resource-requests";
import { problemCode, resource } from "./shared-primitives";

const QUEUE_POLL_MS = 2_000;

/** Reads only the selected robot's current queue while it is cleaning. */
export class QueuePollingController {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #requests: ResourceRequests;
  readonly #disposed: () => boolean;
  readonly #accessDenied: () => boolean;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #scope: string | null = null;
  #expiry: ReturnType<typeof setTimeout> | undefined;
  #ack: WorkspaceState["notice"] = null;

  constructor(options: {
    readonly store: WorkspaceStore;
    readonly backend: MaticBackend;
    readonly requests: ResourceRequests;
    readonly disposed: () => boolean;
    readonly accessDenied: () => boolean;
  }) {
    this.#store = options.store;
    this.#backend = options.backend;
    this.#requests = options.requests;
    this.#disposed = options.disposed;
    this.#accessDenied = options.accessDenied;
  }

  observe(state: WorkspaceState): void {
    const entry = state.resources.entry;
    if (!this.#eligible(state) || !entry?.queueUrl) return this.#stop();
    const runId = state.lastRun?.outcome === "running" ? state.lastRun.runId : "";
    const scope = `${state.generation}:${entry.entryId}:${state.owner?.userKey ?? ""}:${entry.mapSessionKey}:${state.selection.floorId}:${runId}:${state.currentArea ?? ""}`;
    // Throw away any read started before an acknowledgement.
    const settled = state.notice !== this.#ack && state.notice?.tone === "success"
      && state.notice.key.includes("_notice_queue_");
    this.#ack = state.notice;
    if (scope !== this.#scope || settled) {
      this.#stop();
      this.#scope = scope;
      const controller = this.#requests.begin("queue");
      this.#store.dispatch({ type: "result", resources: { queue: resource("idle", null) } });
      void this.#read(entry.entryId, entry.queueUrl, state.generation, scope, controller);
      return;
    }
    if (this.#timer !== null || this.#requests.has("queue")) return;
    void this.#read(
      entry.entryId, entry.queueUrl, state.generation, scope,
      this.#requests.begin("queue"),
    );
  }

  dispose(): void {
    this.#stop();
  }

  #eligible(state: WorkspaceState): boolean {
    return !this.#disposed() && !this.#accessDenied() && state.pageActive
      && state.host.connected && state.host.administrator && state.host.robotConnected
      && state.dataMode === "live" && state.selection.floorId === "current" && !state.floor.readOnly && state.activity === "cleaning";
  }

  #stop(): void {
    clearTimeout(this.#expiry);
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#scope = null;
    this.#requests.cancel("queue");
  }

  async #read(
    entryId: string,
    url: string,
    generation: number,
    scope: string,
    controller: AbortController,
  ): Promise<void> {
    let delay = QUEUE_POLL_MS;
    try {
      const snapshot = await this.#backend.queue(url, controller.signal);
      const state = this.#store.value;
      if (!this.#current(controller.signal.aborted, generation, entryId, scope) || !this.#eligible(state)) return;
      const age = Date.now() / 1000 - (snapshot.observedAt ?? 0);
      if (snapshot.entryId !== entryId || age > 15 || age < -5
        || state.lastRun?.outcome === "running" && snapshot.runId !== state.lastRun.runId) {
        throw new Error("queue-outdated");
      }
      // Without a managed run the robot may report just its current room.
      // Only back off after two matching, non-editable replies. A new room,
      // run or acknowledgement still starts a fresh read in observe().
      const previous = state.resources.queue.value;
      if (snapshot.source === "current_room" && snapshot.runId === null && snapshot.currentRoomId
        && previous?.source === "current_room" && previous.runId === null
        && previous.currentRoomId === snapshot.currentRoomId
        && state.command === "idle" && !state.queuePending && state.queueUncertainToken === null) {
        delay *= 2;
      }
      clearTimeout(this.#expiry);
      this.#expiry = setTimeout(() => {
        if (this.#store.value.resources.queue.value === snapshot) {
          this.#store.dispatch({type:"result", resources:{queue:resource("error", null, "queue-outdated")}});
        }
      }, 1000 * (15 - Math.max(0, age)));
      this.#store.dispatch({ type: "result", resources: { queue: resource("ready", snapshot) } });
    } catch (error) {
      if (!this.#current(controller.signal.aborted, generation, entryId, scope)) return;
      this.#store.dispatch({ type: "result", resources: { queue: resource(
        "error", null, problemCode(error, "queue-read-failed"),
      ) } });
    } finally {
      this.#requests.release("queue", controller);
      if (!controller.signal.aborted && !this.#disposed() && this.#scope === scope) {
        this.#timer = setTimeout(() => {
          this.#timer = null;
          this.observe(this.#store.value);
        }, delay);
      }
    }
  }

  #current(aborted: boolean, generation: number, entryId: string, scope: string): boolean {
    const state = this.#store.value;
    return !aborted && !this.#disposed() && !this.#accessDenied() && this.#scope === scope
      && state.generation === generation && state.resources.entry?.entryId === entryId;
  }
}
