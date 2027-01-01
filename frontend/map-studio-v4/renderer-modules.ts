import type { ChunkStatus } from "./lazy-chunk";
import { CHUNK_TIMEOUT_MS } from "./shared-primitives";

export type RendererModuleName = "renderer-layers" | "draw-overlays" | "camera-follow" | "surface-geometry";
export type RendererModuleStatus = ChunkStatus;

export interface ModuleCallbacks {
  readonly onModuleStatus?: (module: RendererModuleName, status: RendererModuleStatus) => void;
  readonly loadRendererLayers?: () => Promise<typeof import("./renderer-layers")>;
  readonly loadDrawOverlays?: () => Promise<typeof import("./draw-overlays")>;
  readonly loadCameraFollow?: () => Promise<typeof import("./camera-follow")>;
  readonly loadSurfaceGeometry?: () => Promise<typeof import("./surface-geometry")>;
}

interface ModuleHost {
  readonly disposed: () => boolean;
  readonly requestRender: () => void;
}

/** The renderer's lazily loaded chunks and the status each reports. */
export class RendererModules {
  readonly #callbacks: ModuleCallbacks;
  readonly #host: ModuleHost;
  layers: typeof import("./renderer-layers") | null = null;
  layersStatus: RendererModuleStatus = "idle";
  drawOverlays: typeof import("./draw-overlays") | null = null;
  drawOverlaysStatus: RendererModuleStatus = "idle";
  cameraFollowStatus: RendererModuleStatus = "idle";
  surface: typeof import("./surface-geometry") | null = null;
  surfaceStatus: RendererModuleStatus = "idle";
  robot: typeof import("./robot-model") | null = null;
  #robotRequested = false;
  #surfaceNeeded = false;
  #surfaceSupported = true;
  readonly #pending = new Set<(error: Error) => void>();

  constructor(callbacks: ModuleCallbacks, host: ModuleHost) {
    this.#callbacks = callbacks;
    this.#host = host;
  }

  loadLayers(): void {
    if (this.layersStatus !== "idle" || this.#host.disposed()) return;
    this.#load("renderer-layers", this.#callbacks.loadRendererLayers ?? (() => import("./renderer-layers")),
      (layers) => { this.layers = layers; });
  }

  loadDrawOverlays(): void {
    if (this.drawOverlaysStatus !== "idle" || this.#host.disposed()) return;
    this.#load("draw-overlays", this.#callbacks.loadDrawOverlays ?? (() => import("./draw-overlays")),
      (overlays) => { this.drawOverlays = overlays; });
  }

  loadSurface(): void {
    if (this.surfaceStatus !== "idle" || this.#host.disposed()) return;
    this.#load("surface-geometry", this.#callbacks.loadSurfaceGeometry ?? (() => import("./surface-geometry")),
      (module) => { this.surface = module; });
  }

  /** The robot model, once a heading needs it; a dot stands in until it loads, or if it fails. */
  loadRobot(): void {
    if (this.#robotRequested || this.#host.disposed()) return;
    this.#robotRequested = true;
    void this.#loadOptional(() => import("./robot-model")).then((robot) => {
      if (this.#host.disposed()) return;
      this.robot = robot;
      this.#host.requestRender();
    }, () => undefined);
  }

  loadCameraFollow(): Promise<typeof import("./camera-follow")> {
    return this.#loadOptional(this.#callbacks.loadCameraFollow ?? (() => import("./camera-follow")));
  }

  setStatus(module: RendererModuleName, status: RendererModuleStatus): void {
    if (module === "renderer-layers") this.layersStatus = status;
    else if (module === "draw-overlays") this.drawOverlaysStatus = status;
    else if (module === "camera-follow") this.cameraFollowStatus = status;
    else this.surfaceStatus = status;
    this.#callbacks.onModuleStatus?.(module, module === "surface-geometry"
      ? !this.#surfaceNeeded ? "idle" : this.#surfaceSupported ? status : "failed" : status);
  }

  setSurfaceNeeded(needed: boolean, supported: boolean): void {
    if (this.#surfaceNeeded === needed && this.#surfaceSupported === supported) return;
    this.#surfaceNeeded = needed;
    this.#surfaceSupported = supported;
    this.#callbacks.onModuleStatus?.("surface-geometry", !needed ? "idle" : supported ? this.surfaceStatus : "failed");
  }

  #load<T>(module: RendererModuleName, load: () => Promise<T>, accept: (value: T) => void): void {
    this.setStatus(module, "loading");
    void this.#loadOptional(load).then((value) => {
      if (this.#host.disposed()) return;
      accept(value);
      this.setStatus(module, "ready");
      this.#host.requestRender();
    }, () => {
      if (!this.#host.disposed()) this.setStatus(module, "failed");
    });
  }

  async #loadOptional<T>(load: () => Promise<T>): Promise<T> {
    // A stalled native import retains only the promise resolvers. Disposal
    // settles the wrapper and releases the renderer even if the import hangs.
    let cancel!: (error: Error) => void;
    const pending = new Promise<T>((resolve, reject) => {
      cancel = reject;
      void Promise.resolve().then(load).then(resolve, reject);
    });
    this.#pending.add(cancel);
    const timer = window.setTimeout(() => cancel(new Error("renderer-module-timeout")), CHUNK_TIMEOUT_MS);
    try {
      return await pending;
    } finally {
      window.clearTimeout(timer);
      this.#pending.delete(cancel);
    }
  }

  dispose(): void {
    for (const cancel of this.#pending) cancel(new Error("renderer-module-disposed"));
    this.#pending.clear();
  }
}
