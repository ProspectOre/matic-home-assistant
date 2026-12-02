import { notice, type HomePin, type WorkspaceState } from "./contracts";
import type { WorkspaceStore } from "./state";
import type { WorkspaceConnection } from "./workspace-transport";
import { scheduleAfterMapAdmission } from "./map-admission-gate";
import { isAccessDeniedError } from "./backend";

type HomePins = InstanceType<typeof import("./home-pin-resources").HomePinResources>;

export interface HomePinAdmissionOptions {
  disposed(): boolean;
  accessDenied(): boolean;
  denyWorkspaceAccess(): void;
  loadAreas(): Promise<unknown>;
  loadPlans(): Promise<unknown>;
  resumeAreas(): void;
  canLoadPlans(state: WorkspaceState): boolean;
}

export class HomePinAdmission {
  #store: WorkspaceStore;
  #connection: WorkspaceConnection | null;
  #options: HomePinAdmissionOptions;
  #pins: HomePins | null = null;
  #loading: Promise<HomePins | null> | null = null;
  #failureScope: string | null = null;
  #cancelAdmission: (() => void) | null = null;
  #observedScope = "";

  constructor(store: WorkspaceStore, connection: WorkspaceConnection | null, options: HomePinAdmissionOptions) {
    this.#store = store;
    this.#connection = connection;
    this.#options = options;
  }

  start(): void {
    this.#observedScope = this.#scope(this.#store.value);
    this.#startAdmission();
  }

  observe(state: WorkspaceState): void {
    const scope = this.#scope(state);
    if (scope === this.#observedScope) return;
    this.#observedScope = scope;
    this.#startAdmission();
  }

  async load(): Promise<void> {
    this.#failureScope = null;
    const pins = await this.#resources(true);
    await pins?.loadHomePins();
  }

  save(pin: HomePin, pinned: boolean, previous: readonly HomePin[]): boolean {
    if (!this.#pins || this.#store.value.homePins.status !== "ready") {
      this.#store.dispatch({ type: "result", notice: notice("warning", "v4_pins_unavailable", "Home shortcuts are still loading. Try again shortly.") });
      return false;
    }
    this.#pins.saveHomePin(pin, pinned, previous);
    return true;
  }

  move(pin: HomePin, direction: -1 | 1): void {
    if (!this.#pins || this.#store.value.homePins.status !== "ready") {
      this.#store.dispatch({ type: "result", notice: notice("warning", "v4_pins_unavailable", "Home shortcuts are still loading. Try again shortly.") });
      return;
    }
    this.#pins.moveHomePin(pin, direction);
  }

  invalidate(): void {
    this.#pins?.invalidate();
  }

  syncOwner(): void {
    this.#pins?.syncOwner();
  }

  resume(): void {
    const state = this.#store.value;
    if (!this.#contextActive(state) || !state.map.available) return;
    this.#pins?.resume();
  }

  dispose(): void {
    this.#cancelAdmission?.();
    this.#cancelAdmission = null;
    this.#pins?.dispose();
    this.#pins = null;
  }

  #contextActive(state: WorkspaceState): boolean {
    return !this.#options.disposed() && !this.#options.accessDenied() && state.pageActive
      && state.host.connected && state.host.administrator;
  }

  #startAdmission(): void {
    this.#cancelAdmission?.();
    this.#store.dispatch({ type: "result", optionalUiReady: false });
    this.#cancelAdmission = scheduleAfterMapAdmission(
      this.#store,
      (state) => this.#contextActive(state),
      () => {
        this.#store.dispatch({ type: "result", optionalUiReady: true });
        void this.#resources(false, true);
        const state = this.#store.value;
        if (state.activity === "cleaning" && state.resources.plans.status === "idle"
          && this.#options.canLoadPlans(state)) void this.#options.loadPlans();
      },
    );
  }

  #scope(state: WorkspaceState): string {
    return `${state.generation}:${state.owner?.entryKey ?? ""}:${state.owner?.userKey ?? ""}:${state.selection.floorId}`;
  }

  #resources(immediate: boolean, allowWithoutMap = false): Promise<HomePins | null> {
    if (this.#pins) return Promise.resolve(this.#pins);
    if (this.#options.disposed()) return Promise.resolve(null);
    const scope = this.#scope(this.#store.value);
    if (!immediate && this.#failureScope === scope) return Promise.resolve(null);
    if (!immediate && (!this.#contextActive(this.#store.value)
      || (!allowWithoutMap && !this.#store.value.map.available))) return Promise.resolve(null);
    if (!this.#loading) {
      this.#loading = import("./home-pin-resources").then(({ HomePinResources }) => {
        const current = this.#store.value;
        if (this.#options.disposed() || scope !== this.#scope(current) || !this.#contextActive(current)) {
          this.#loading = null;
          if (!this.#options.disposed() && this.#contextActive(current)) this.#startAdmission();
          return null;
        }
        this.#pins ??= new HomePinResources(this.#store, this.#connection, {
          disposed: () => this.#options.disposed(),
          requestFailed: (error) => { if (isAccessDeniedError(error)) this.#options.denyWorkspaceAccess(); },
          loadAreas: () => this.#options.loadAreas(),
          loadPlans: () => this.#options.loadPlans(),
          resumeAreas: () => this.#options.resumeAreas(),
        });
        if (!immediate && this.#contextActive(this.#store.value)) this.#pins.resume();
        return this.#pins;
      }).catch(() => {
        this.#loading = null;
        const current = this.#store.value;
        if (!this.#options.disposed() && scope === this.#scope(current) && this.#contextActive(current)) {
          this.#failureScope = scope;
          this.#store.dispatch({ type: "result", homePins: { status: "error", pins: [] },
            notice: notice("warning", "v4_shortcuts_unavailable", "Home Assistant couldn't load your home shortcuts.") });
        }
        return null;
      });
    }
    return this.#loading;
  }
}
