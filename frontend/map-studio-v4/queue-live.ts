import type { MaticBackend } from "./backend";
import type { CatalogWriteHelpers } from "./catalog-writes";
import type {
  AcknowledgeQueueUncertainAction,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import type { ResourceRequests } from "./resource-requests";
import type { WorkspaceStore } from "./state";
import { QueueActionAdmission } from "./queue-action-admission";
import { QueuePollingController } from "./queue-polling";

/** Owns live queue reads and actions for the loaded Home workflow. */
export class QueueLiveController {
  readonly #polling: QueuePollingController;
  readonly #actions: QueueActionAdmission;

  constructor(options: {
    readonly store: WorkspaceStore;
    readonly backend: MaticBackend;
    readonly requests: ResourceRequests;
    readonly helpers: CatalogWriteHelpers;
    readonly getWrites: () => Promise<typeof import("./catalog-writes") | null>;
    readonly projection: () => { readonly entityId: string | null; readonly entryKey: string | null } | null;
    readonly allowed: () => boolean;
    readonly disposed: () => boolean;
  }) {
    this.#polling = new QueuePollingController({
      store: options.store,
      backend: options.backend,
      requests: options.requests,
      disposed: options.disposed,
      accessDenied: () => !options.allowed(),
    });
    this.#actions = new QueueActionAdmission({
      store: options.store,
      backend: options.backend,
      helpers: options.helpers,
      getWrites: options.getWrites,
      projection: options.projection,
      allowed: options.allowed,
      disposed: options.disposed,
    });
  }

  observe(state: WorkspaceState): void {
    this.#polling.observe(state);
    this.#actions.observe(state);
  }

  change(action: QueueChangeAction): Promise<void> {
    return this.#actions.change(action);
  }

  recover(action: AcknowledgeQueueUncertainAction): void {
    this.#actions.recover(action);
  }

  dispose(): void {
    this.#polling.dispose();
    this.#actions.dispose();
  }
}
