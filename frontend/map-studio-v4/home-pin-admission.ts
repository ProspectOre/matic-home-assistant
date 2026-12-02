import type { HomePin } from "./contracts";
import type { WorkspaceStore } from "./state";
import type { WorkspaceConnection } from "./workspace-transport";
import { notice } from "./contracts";

interface HomePinAdmissionCallbacks {
  readonly disposed: () => boolean;
  readonly active: (state: WorkspaceStore["value"]) => boolean;
  readonly scope: (state: WorkspaceStore["value"]) => string;
  readonly startAdmission: () => void;
  readonly accessDenied: (error: unknown) => void;
  readonly loadAreas: () => Promise<unknown>;
  readonly loadPlans: () => Promise<unknown>;
  readonly resumeAreas: () => void;
}

/** Loads and owns home-pin resources after optional map admission. */
export class HomePinAdmission {
  readonly #store: WorkspaceStore;
  readonly #connection: WorkspaceConnection | null;
  readonly #callbacks: HomePinAdmissionCallbacks;
  #resources: InstanceType<typeof import("./home-pin-resources").HomePinResources> | null = null;
  #loading: Promise<HomePinAdmission | null> | null = null;
  #failureScope: string | null = null;

  constructor(
    store: WorkspaceStore,
    connection: WorkspaceConnection | null,
    callbacks: HomePinAdmissionCallbacks,
  ) {
    this.#store = store;
    this.#connection = connection;
    this.#callbacks = callbacks;
  }

  load(immediate: boolean, allowWithoutMap = false): Promise<HomePinAdmission | null> {
    if (this.#resources) return Promise.resolve(this);
    if (this.#callbacks.disposed()) return Promise.resolve(null);
    const scope = this.#callbacks.scope(this.#store.value);
    if (!immediate && this.#failureScope === scope) return Promise.resolve(null);
    if (!immediate && (!this.#callbacks.active(this.#store.value)
      || (!allowWithoutMap && !this.#store.value.map.available))) return Promise.resolve(null);
    if (!this.#loading) {
      this.#loading = import("./home-pin-resources").then(({ HomePinResources }) => {
        const state = this.#store.value;
        if (this.#callbacks.disposed() || scope !== this.#callbacks.scope(state)
          || !this.#callbacks.active(state)) {
          this.#loading = null;
          if (!this.#callbacks.disposed() && this.#callbacks.active(state)) this.#callbacks.startAdmission();
          return null;
        }
        this.#resources ??= new HomePinResources(this.#store, this.#connection, {
          disposed: this.#callbacks.disposed,
          requestFailed: this.#callbacks.accessDenied,
          loadAreas: this.#callbacks.loadAreas,
          loadPlans: this.#callbacks.loadPlans,
          resumeAreas: this.#callbacks.resumeAreas,
        });
        if (!immediate && this.#callbacks.active(state)) this.#resources.resume();
        return this;
      }).catch(() => {
        this.#loading = null;
        const current = this.#store.value;
        if (!this.#callbacks.disposed() && scope === this.#callbacks.scope(current)
          && this.#callbacks.active(current)) {
          this.#failureScope = scope;
          this.#store.dispatch({ type: "result", homePins: { status: "error", pins: [] },
            notice: notice("warning", "v4_shortcuts_unavailable", "Home Assistant couldn't load your home shortcuts.") });
        }
        return null;
      });
    }
    return this.#loading;
  }

  async loadHomePins(): Promise<void> {
    this.#failureScope = null;
    await this.load(true);
    await this.#resources?.loadHomePins();
  }

  resume(): void {
    const state = this.#store.value;
    if (!this.#callbacks.active(state) || !state.map.available) return;
    this.#resources?.resume();
  }

  clearFailure(): void { this.#failureScope = null; }
  invalidate(): void { this.#resources?.invalidate(); }
  syncOwner(): void { this.#resources?.syncOwner(); }
  dispose(): void { this.#resources?.dispose(); }

  saveHomePin(pin: HomePin, pinned: boolean, previous: readonly HomePin[]): void {
    this.#resources?.saveHomePin(pin, pinned, previous);
  }

  moveHomePin(pin: HomePin, direction: -1 | 1): void {
    this.#resources?.moveHomePin(pin, direction);
  }
}
