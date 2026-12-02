import type { RoomPreviewController, RoomPreviewHelpers } from "./room-preview-controller";
import type { HassProjection, WorkspaceState } from "./contracts";
import type { MaticBackend } from "./backend";
import type { WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";

export interface RoomPreviewAdmissionOptions {
  projection(): HassProjection | null;
  disposed(): boolean;
  dispatchMotion(domain: string, service: string, data: Record<string, unknown>): Promise<void>;
}

export class RoomPreviewAdmission {
  #store: WorkspaceStore;
  #backend: MaticBackend;
  #requests: ResourceRequests;
  #options: RoomPreviewAdmissionOptions;
  #helpers: RoomPreviewHelpers;
  #preview: RoomPreviewController | null = null;
  #loading: Promise<RoomPreviewController | null> | null = null;
  #failureRevision = -1;

  constructor(store: WorkspaceStore, backend: MaticBackend, requests: ResourceRequests, options: RoomPreviewAdmissionOptions, helpers: RoomPreviewHelpers) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#options = options;
    this.#helpers = helpers;
  }

  reconcile(): void {
    this.#preview?.reconcile();
  }

  load(): Promise<RoomPreviewController | null> | null {
    const retry = this.#store.value.manualRoomPreviewRetry;
    if (retry === this.#failureRevision) {
      this.#showFailure();
      return null;
    }
    return this.#loading ??= import("./room-preview-controller").then(({ RoomPreviewController }) => {
      if (this.#options.disposed()) return null;
      const preview = new RoomPreviewController(this.#store, this.#backend, this.#requests, {
        projection: () => this.#options.projection(),
        disposed: () => this.#options.disposed(),
        dispatchMotion: (domain, service, data) => this.#options.dispatchMotion(domain, service, data),
      }, this.#helpers);
      this.#preview = preview;
      preview.reconcile();
      return preview;
    }).catch(() => {
      this.#loading = null;
      this.#failureRevision = retry;
      this.#showFailure();
      return null;
    });
  }

  #showFailure(): void {
    const state: WorkspaceState = this.#store.value;
    if (!this.#options.disposed() && state.workflow === "rooms" && state.manualRoomPreview.status !== "error") {
      this.#store.dispatch({ type: "result", manualRoomPreview: { status: "error", value: null, problem: "preview-unavailable" } });
    }
  }
}
