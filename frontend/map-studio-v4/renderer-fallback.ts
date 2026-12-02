import type { SceneModel } from "./backend-contracts";
import type { RendererCamera } from "./renderer-camera";

interface RasterHost {
  readonly scene: () => SceneModel | null;
  /** The page is active and the renderer is drawing without WebGL. */
  readonly active: () => boolean;
  readonly rendered: (points: number) => void;
  readonly requestRender: () => void;
}

/** The point cloud drawn with Canvas 2D when WebGL2 is unavailable. */
export class FallbackRaster {
  readonly #camera: RendererCamera;
  readonly #host: RasterHost;
  canvas: HTMLCanvasElement | null = null;
  #context: CanvasRenderingContext2D | null = null;
  #projection: {
    readonly scene: SceneModel;
    readonly matrix: Float32Array;
    readonly width: number;
    readonly height: number;
  } | null = null;
  #frame: number | null = null;

  constructor(camera: RendererCamera, host: RasterHost) {
    this.#camera = camera;
    this.#host = host;
  }

  /** False when the browser offers no 2D context either. */
  init(): boolean {
    this.canvas = document.createElement("canvas");
    this.#context = this.canvas.getContext("2d", { alpha: true });
    return this.#context !== null;
  }

  /** Rebuilds the raster when the scene, viewport or camera changed. */
  update(scene: SceneModel): void {
    const projection = this.#projection;
    const { viewport, matrix } = this.#camera;
    if (!projection || projection.scene !== scene
      || projection.width !== viewport.width || projection.height !== viewport.height
      || !projection.matrix.every((value, index) => value === matrix[index])) {
      this.#build(scene);
    }
  }

  #build(scene: SceneModel): void {
    const context = this.#context;
    const canvas = this.canvas;
    if (!context || !canvas) return;
    this.cancel();
    const projection = {
      scene,
      matrix: new Float32Array(this.#camera.matrix),
      width: this.#camera.viewport.width,
      height: this.#camera.viewport.height,
    };
    this.#projection = projection;
    // Cache the camera-aligned raster, capped at four MiB regardless of zoom
    // or display density. Animation frames only composite this cached layer.
    const scale = Math.min(window.devicePixelRatio || 1,
      1024 / Math.max(1, projection.width), 1024 / Math.max(1, projection.height));
    canvas.width = Math.max(1, Math.round(projection.width * scale));
    canvas.height = Math.max(1, Math.round(projection.height * scale));
    context.setTransform(scale, 0, 0, scale, 0, 0);
    this.#host.rendered(0);
    const view = new DataView(scene.buffer, scene.pointOffset, scene.total * 8);
    const step = Math.max(1, Math.ceil(scene.total / 50_000));
    let index = 0;
    let rendered = 0;
    const drawChunk = (): void => {
      if (!this.#host.active() || scene !== this.#host.scene() || projection !== this.#projection) return;
      this.#frame = null;
      const started = performance.now();
      let processed = 0;
      while (index < scene.total && processed < 2_000) {
        const offset = index * 8;
        const point = this.#camera.projectCell(view.getUint16(offset, true), view.getUint16(offset + 2, true),
          view.getUint8(offset + 4), true, projection.matrix, projection);
        if (point) {
          context.fillStyle = `rgb(${view.getUint8(offset + 5)} ${view.getUint8(offset + 6)} ${view.getUint8(offset + 7)})`;
          context.fillRect(point.x - 0.75, point.y - 0.75, 1.5, 1.5);
        }
        index += step;
        processed += 1;
        rendered += 1;
        if (processed % 64 === 0 && performance.now() - started >= 4) break;
      }
      this.#host.rendered(rendered);
      this.#host.requestRender();
      if (index < scene.total) this.#frame = window.setTimeout(drawChunk, 0);
    };
    this.#frame = window.setTimeout(drawChunk, 0);
  }

  cancel(): void {
    if (this.#frame !== null) window.clearTimeout(this.#frame);
    this.#frame = null;
    this.#projection = null;
  }

  dispose(): void {
    this.cancel();
    this.canvas = null;
    this.#context = null;
  }
}
