import type { MaticBackend } from "./backend";
import type { ResourceRequests } from "./resource-requests";
import { isAbort } from "./shared-primitives";
import type { WorkspaceStore } from "./state";

interface MapLayerReadCallbacks {
  readonly disposed: () => boolean;
  readonly pageActive: () => boolean;
}

/** Reads the Wi-Fi signal and floor type layers, again and again while they show. */
export class MapLayerReads {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #requests: ResourceRequests;
  readonly #callbacks: MapLayerReadCallbacks;
  #wifiSignalTimer: number | null = null;
  #floorTypesTimer: number | null = null;

  constructor(store: WorkspaceStore, backend: MaticBackend, requests: ResourceRequests, callbacks: MapLayerReadCallbacks) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#callbacks = callbacks;
  }

  /** The Wi-Fi signal layer was turned on, or off, which stops its reads. */
  wifiSignal(): Promise<void> {
    this.#startWifiSignal();
    return this.#loadWifiSignal();
  }

  /** The floor type layer was turned on, or off, which stops its reads. */
  floorTypes(): Promise<void> {
    this.#startFloorTypes();
    return this.#loadFloorTypes();
  }

  resume(): void {
    if (this.#store.value.wifiSignal && this.#startWifiSignal()) void this.#loadWifiSignal();
    if (this.#store.value.floorTypes && this.#startFloorTypes()) void this.#loadFloorTypes();
  }

  /** The floor may have changed: what a layer shows is dropped and read again. */
  reload(): void {
    const { wifiSignal, floorTypes } = this.#store.value;
    if (wifiSignal) {
      this.#store.dispatch({ type: "result", wifiSignal: { ...wifiSignal, status: "loading", cells: [] } });
      void this.#loadWifiSignal();
    }
    if (floorTypes) {
      this.#stopFloorTypes();
      this.#startFloorTypes();
      this.#store.dispatch({ type: "result", floorTypes: { status: "loading", carpet: [], vent: [] } });
      void this.#loadFloorTypes();
    }
  }

  dispose(): void {
    this.#stopWifiSignal();
    this.#stopFloorTypes();
  }

  #startWifiSignal(): boolean {
    if (this.#wifiSignalTimer !== null) return false;
    this.#wifiSignalTimer = window.setInterval(() => {
      if (this.#callbacks.pageActive()) void this.#loadWifiSignal();
    }, 30_000);
    return true;
  }

  #stopWifiSignal(): void {
    this.#requests.current("wifi-signal")?.abort();
    if (this.#wifiSignalTimer !== null) window.clearInterval(this.#wifiSignalTimer);
    this.#wifiSignalTimer = null;
  }

  async #loadWifiSignal(): Promise<void> {
    const entry = this.#store.value.resources.entry;
    if (!this.#store.value.wifiSignal || !entry?.wifiHeatmapUrl) {
      this.#stopWifiSignal();
      return;
    }
    const controller = this.#requests.begin("wifi-signal");
    const current = (): boolean => !controller.signal.aborted && !this.#callbacks.disposed()
      && Boolean(this.#store.value.wifiSignal) && this.#store.value.resources.entry?.entryId === entry.entryId;
    try {
      const layer = await this.#backend.wifiSignal(entry.wifiHeatmapUrl, controller.signal);
      if (current()) this.#store.dispatch({ type: "result", wifiSignal: layer });
    } catch (error) {
      const shown = this.#store.value.wifiSignal;
      if (!isAbort(error) && current() && shown) this.#store.dispatch({ type: "result", wifiSignal: { ...shown, status: "failed" } });
    } finally {
      this.#requests.release("wifi-signal", controller);
    }
  }

  #startFloorTypes(delay = 60_000): boolean {
    if (this.#floorTypesTimer !== null) return false;
    this.#floorTypesTimer = window.setTimeout(() => {
      this.#floorTypesTimer = null;
      if (!this.#store.value.floorTypes || this.#callbacks.disposed()) return;
      this.#startFloorTypes();
      if (this.#callbacks.pageActive()) void this.#loadFloorTypes(false);
    }, delay);
    return true;
  }

  #stopFloorTypes(): void {
    this.#requests.current("floor-types")?.abort();
    if (this.#floorTypesTimer !== null) window.clearTimeout(this.#floorTypesTimer);
    this.#floorTypesTimer = null;
  }

  async #loadFloorTypes(initial = true): Promise<void> {
    const entry = this.#store.value.resources.entry;
    if (!this.#store.value.floorTypes || !entry?.floorTypesUrl) {
      this.#stopFloorTypes();
      return;
    }
    const controller = this.#requests.begin("floor-types");
    const current = (): boolean => !controller.signal.aborted && !this.#callbacks.disposed()
      && Boolean(this.#store.value.floorTypes) && this.#store.value.resources.entry?.entryId === entry.entryId;
    try {
      const layer = await this.#backend.floorTypes(entry.floorTypesUrl, controller.signal);
      if (current()) this.#store.dispatch({ type: "result", floorTypes: layer });
    } catch (error) {
      const shown = this.#store.value.floorTypes;
      if (!isAbort(error) && current() && shown?.status === "loading") {
        // The integration allows another cold read after FLOOR_LAYERS_RETRY_SECONDS.
        if (initial && error instanceof Error && "status" in error && error.status === 503) {
          this.#stopFloorTypes();
          this.#startFloorTypes(30_000);
          return;
        }
        this.#store.dispatch({ type: "result", floorTypes: { ...shown, status: "failed" } });
      }
    } finally {
      this.#requests.release("floor-types", controller);
    }
  }
}
