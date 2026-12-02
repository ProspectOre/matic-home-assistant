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
    const scope = `${state.generation}:${entry.entryId}:${state.owner?.userKey ?? ""}:${state.selection.floorId}:${runId}:${state.currentArea ?? ""}`;
    if (scope !== this.#scope) {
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
      && state.dataMode === "live" && state.activity === "cleaning";
  }

  #stop(): void {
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
    try {
      const snapshot = await this.#backend.queue(url, controller.signal);
      const state = this.#store.value;
      if (!this.#current(controller.signal.aborted, generation, entryId, scope)
        || state.activity !== "cleaning" || snapshot.entryId !== entryId
        || state.lastRun?.outcome === "running" && snapshot.runId !== state.lastRun.runId) return;
      this.#store.dispatch({ type: "result", resources: { queue: resource("ready", snapshot) } });
    } catch (error) {
      const state = this.#store.value;
      if (!this.#current(controller.signal.aborted, generation, entryId, scope)) return;
      this.#store.dispatch({ type: "result", resources: { queue: resource(
        "error", state.resources.queue.value, problemCode(error, "queue-read-failed"),
      ) } });
    } finally {
      this.#requests.release("queue", controller);
      if (!this.#disposed() && this.#scope === scope) {
        this.#timer = setTimeout(() => {
          this.#timer = null;
          this.observe(this.#store.value);
        }, QUEUE_POLL_MS);
      }
    }
  }

  #current(aborted: boolean, generation: number, entryId: string, scope: string): boolean {
    const state = this.#store.value;
    return !aborted && !this.#disposed() && !this.#accessDenied() && this.#scope === scope
      && state.generation === generation && state.resources.entry?.entryId === entryId;
  }
}
