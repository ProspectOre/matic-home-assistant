import type { MaticBackend } from "./backend";
import type { CatalogWriteHelpers } from "./catalog-writes";
import type { QueueChangeAction, AcknowledgeQueueUncertainAction, WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";
import { resource } from "./shared-primitives";

type CatalogWrites = typeof import("./catalog-writes");
type QueueAction = InstanceType<typeof import("./queue-action-admission").QueueActionAdmission>;
type QueuePolling = InstanceType<typeof import("./queue-polling").QueuePollingController>;

export interface QueueLiveAdmissionOptions {
  disposed(): boolean;
  accessDenied(): boolean;
  projection(): { entityId: string | null; entryKey: string | null } | null;
  getWrites(): Promise<CatalogWrites | null>;
  helpers: CatalogWriteHelpers;
}

export class QueueLiveAdmission {
  #store: WorkspaceStore;
  #backend: MaticBackend;
  #requests: ResourceRequests;
  #options: QueueLiveAdmissionOptions;
  #polling: QueuePolling | null = null;
  #actions: QueueAction | null = null;
  #loading: Promise<void> | null = null;
  #retry: ReturnType<typeof setTimeout> | null = null;

  constructor(store: WorkspaceStore, backend: MaticBackend, requests: ResourceRequests, options: QueueLiveAdmissionOptions) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#options = options;
  }

  observe(state: WorkspaceState): void {
    this.#polling?.observe(state);
    this.#actions?.observe(state);
    if (!this.#eligible(state) || this.#polling || this.#loading || this.#retry !== null) return;
    this.#loading = import("./queue-live").then(({ QueueActionAdmission, QueuePollingController }) => {
      this.#loading = null;
      const current = this.#store.value;
      if (!this.#eligible(current)) return;
      this.#polling = new QueuePollingController({
        store: this.#store, backend: this.#backend, requests: this.#requests,
        disposed: () => this.#options.disposed(),
        accessDenied: () => this.#options.accessDenied(),
      });
      this.#actions = new QueueActionAdmission({
        store: this.#store, backend: this.#backend, helpers: this.#options.helpers,
        getWrites: () => this.#options.getWrites(),
        projection: () => this.#options.projection(),
        allowed: () => !this.#options.accessDenied(),
        disposed: () => this.#options.disposed(),
      });
      this.observe(current);
    }).catch(() => {
      this.#loading = null;
      if (!this.#eligible(this.#store.value)) return;
      const current = this.#store.value;
      this.#retry = setTimeout(() => {
        this.#retry = null;
        this.#store.dispatch({ type: "result", queueControllerStatus: "idle" });
        this.observe(this.#store.value);
      }, 2_000);
      this.#store.dispatch({ type: "result", resources: { queue: resource(
        "error", current.resources.queue.value, "queue-module-load-failed",
      ) }, queueControllerStatus: "error" });
    });
  }

  change(action: QueueChangeAction): Promise<void> {
    return this.#actions?.change(action) ?? Promise.resolve();
  }

  recover(action: AcknowledgeQueueUncertainAction): void {
    this.#actions?.recover(action);
  }

  dispose(): void {
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    this.#polling?.dispose();
    this.#polling = null;
    this.#actions?.dispose();
    this.#actions = null;
    this.#loading = null;
  }

  #eligible(state: WorkspaceState): boolean {
    return !this.#options.disposed() && !this.#options.accessDenied() && state.pageActive
      && state.host.connected && state.host.administrator && state.host.robotConnected
      && state.activity === "cleaning" && state.optionalUiReady && this.#options.projection() !== null;
  }
}
