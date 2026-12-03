import type { MaticBackend } from "./backend";
import type { CatalogWriteHelpers } from "./catalog-writes";
import type {
  AcknowledgeQueueUncertainAction,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import { canReadFloorResources, type WorkspaceStore } from "./state";

type QueueActions = InstanceType<typeof import("./queue-action-controller").QueueActionController>;

/** Admits queue actions only after the Home chunk and map are ready. */
export class QueueActionAdmission {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #helpers: CatalogWriteHelpers;
  readonly #getWrites: () => Promise<typeof import("./catalog-writes") | null>;
  readonly #projection: () => { readonly entityId: string | null; readonly entryKey: string | null } | null;
  readonly #allowed: () => boolean;
  readonly #disposed: () => boolean;
  #controller: QueueActions | null = null;
  #loading: Promise<void> | null = null;

  constructor(options: {
    readonly store: WorkspaceStore;
    readonly backend: MaticBackend;
    readonly helpers: CatalogWriteHelpers;
    readonly getWrites: () => Promise<typeof import("./catalog-writes") | null>;
    readonly projection: () => { readonly entityId: string | null; readonly entryKey: string | null } | null;
    readonly allowed: () => boolean;
    readonly disposed: () => boolean;
  }) {
    this.#store = options.store;
    this.#backend = options.backend;
    this.#helpers = options.helpers;
    this.#getWrites = options.getWrites;
    this.#projection = options.projection;
    this.#allowed = options.allowed;
    this.#disposed = options.disposed;
  }

  observe(state: WorkspaceState): void {
    if (!this.#eligible(state) || this.#controller || this.#loading
      || state.queueControllerStatus === "error") return;
    this.#loading = Promise.resolve();
    this.#store.dispatch({ type: "result", queueControllerStatus: "loading" });
    this.#loading = this.#admit();
  }

  change(action: QueueChangeAction): Promise<void> {
    return this.#controller?.changeQueue(action) ?? Promise.resolve();
  }

  recover(action: AcknowledgeQueueUncertainAction): void {
    this.#controller?.recoverUncertain(action);
  }

  dispose(): void {
    this.#controller?.dispose();
    this.#controller = null;
  }

  #eligible(state: WorkspaceState): boolean {
    return !this.#disposed() && this.#allowed() && this.#projection() !== null
      && state.optionalUiReady && state.activity === "cleaning"
      && state.resources.plans.status === "ready" && canReadFloorResources(state)
      && state.host.connected && state.host.administrator && state.host.robotConnected
      && state.pageActive;
  }

  async #admit(): Promise<void> {
    try {
      const writes = await this.#getWrites();
      if (this.#disposed()) return;
      if (!writes) {
        this.#store.dispatch({ type: "result", queueControllerStatus: "error" });
        return;
      }
      const state = this.#store.value;
      if (!this.#eligible(state)) {
        this.#store.dispatch({ type: "result", queueControllerStatus: "idle" });
        return;
      }
      const controller = writes.createQueueActionController({
        store: this.#store,
        backend: this.#backend,
        helpers: this.#helpers,
        projection: this.#projection,
        allowed: this.#allowed,
        disposed: this.#disposed,
      });
      if (this.#disposed()) {
        controller.dispose();
        return;
      }
      this.#controller = controller;
      this.#store.dispatch({ type: "result", queueControllerStatus: "ready" });
    } catch {
      if (!this.#disposed()) this.#store.dispatch({ type: "result", queueControllerStatus: "error" });
    } finally {
      this.#loading = null;
    }
  }
}
