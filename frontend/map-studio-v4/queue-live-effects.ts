import type { MaticBackend } from "./backend";
import type { CatalogWriteHelpers } from "./catalog-writes";
import type {
  AcknowledgeQueueUncertainAction,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import type { WorkspaceStore } from "./state";
import { ResourceRequests } from "./resource-requests";
import { QueueActionAdmission, QueuePollingController } from "./queue-live";

/** Owns queue work loaded only while the selected robot is cleaning. */
export class QueueLiveEffects {
  readonly #polling: QueuePollingController;
  readonly #admission: QueueActionAdmission;

  constructor(options: {
    readonly store: WorkspaceStore;
    readonly backend: MaticBackend;
    readonly helpers: CatalogWriteHelpers;
    readonly requests: ResourceRequests;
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
    this.#admission = new QueueActionAdmission({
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
    this.#admission.observe(state);
  }

  change(action: QueueChangeAction): Promise<void> {
    return this.#admission.change(action);
  }

  recover(action: AcknowledgeQueueUncertainAction): void {
    this.#admission.recover(action);
  }

  dispose(): void {
    this.#polling.dispose();
    this.#admission.dispose();
  }
}
