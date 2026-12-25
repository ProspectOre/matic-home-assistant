import type { AreaCircle, PoseModel, SceneModel } from "./backend-contracts";
import type { CoordinateEditCapture, MapQuality, WorkspaceState } from "./contracts";
import { canShowExactPose, hasCoordinateEditAdmission, topView } from "./state";
import { rgba, type CanvasPalette } from "./theme-probe";
import type { OverlayGeometry } from "./overlay-geometry";
import type { MapPoint, RendererCamera } from "./renderer-camera";
import { selectedRoomNames } from "./renderer-hit-test";
import type { RendererModules } from "./renderer-modules";

/** Zones belong to the current live map and follow its Layers switch. */
export const visibleZones = (state: WorkspaceState) =>
  state.zonesVisible !== false && state.dataMode === "live" && state.selection.floorId === "current"
    ? state.resources.areas.value?.zones : undefined;

/** Room colors replace the photo wherever the map shows the top view. */
export const roomColours = (state: WorkspaceState | null): boolean =>
  !!state && topView(state) === "top" && state.appearance === "rooms";

export const trailFrameKey = (state: WorkspaceState): string | null => {
  if (state.dataMode === "history") {
    const scene = state.resources.scene.value;
    return scene?.historyRecordId === state.selection.historyId ? scene?.trailMapSessionKey ?? null : null;
  }
  return state.floor.readOnly ? null : state.resources.entry?.mapSessionKey ?? null;
};

/**
 * A trail is drawn only over the map session it was recorded on
 * (run_history.py); a past run's trail only while Cleaning history is open.
 */
export const trailVisible = (state: WorkspaceState): boolean => {
  const trail = state.trail;
  return !!trail && (trail.id === "live" ? state.dataMode === "live" : state.workflow === "runs")
    && trail.mapSessionKey === trailFrameKey(state);
};

/** A past clean's trail is on the map, which then shows where the robot was, not where it is. */
export const replaying = (state: WorkspaceState): boolean => trailVisible(state) && state.trail!.id !== "live";

export interface RobotPose extends Pick<PoseModel, "position" | "heading"> {
  /** It leads a replay, so it is drawn larger on a wide view and over walls, as the trail is. */
  readonly replay?: boolean;
}

/** The robot the map draws: where the replay has it, else where it is. The layers chunk draws a replay's trail too. */
export const robotPose = (state: WorkspaceState, layers: Pick<typeof import("./trail-path"), "replayPose"> | null): RobotPose | null | undefined =>
  replaying(state) ? layers?.replayPose(state.trail!, state.trailPoint) : canShowExactPose(state) ? state.resources.pose.value : null;

/**
 * Why the map needs the layers chunk: "now" for a layer the user turned on,
 * "soon" for the outlines every map draws and the live map's layer toggles,
 * which wait for the first map to be admitted so its first frames carry the
 * startup graph alone.
 */
export const layersNeeded = (state: WorkspaceState, scene: SceneModel | null): "now" | "soon" | null => {
  const live = state.dataMode === "live" && state.selection.floorId === "current";
  if (state.seen || trailVisible(state) || (state.workflow === "photos" && state.photoMarks)
    || (live && !state.floor.readOnly && (state.wifiSignal || state.floorTypes || state.liveCoverage))) return "now";
  return state.optionalUiReady && state.map.available && (live
    || scene?.metadata.rooms.length
      && (state.labelsVisible || roomColours(state) || selectedRoomNames(state).size)) ? "soon" : null;
};

interface RasterHost {
  readonly scene: () => SceneModel | null;
  /** The page is active and the renderer is drawing without WebGL. */
  readonly active: () => boolean;
  readonly rendered: (points: number) => void;
  readonly requestRender: () => void;
}

interface RasterProjection {
  readonly scene: SceneModel;
  readonly matrix: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly maximum: boolean;
  readonly density: number;
}

// Matches the literal colours the overlay shipped with, so nothing changes
// until a host wires `readCanvasPalette()` through `setPalette()`.
const DEFAULT_PALETTE: CanvasPalette = {
  accent: [6, 120, 206],
  onAccent: [255, 255, 255],
  text: [38, 50, 56],
  quiet: [75, 92, 105],
  plate: [250, 252, 253],
  roomFill: [231, 238, 242],
  forced: false,
};

/** The point cloud drawn with Canvas 2D when WebGL2 is unavailable. */
export class FallbackRaster {
  readonly #camera: RendererCamera;
  readonly #host: RasterHost;
  canvas: HTMLCanvasElement | null = null;
  #context: CanvasRenderingContext2D | null = null;
  #projection: RasterProjection | null = null;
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
  update(scene: SceneModel, quality: MapQuality): void {
    const projection = this.#projection;
    const { viewport, matrix } = this.#camera;
    const maximum = quality === "maximum";
    const density = Math.min(window.devicePixelRatio || 1, maximum ? 3 : Infinity);
    if (!projection || projection.scene !== scene || projection.maximum !== maximum
      || projection.width !== viewport.width || projection.height !== viewport.height
      || projection.density !== density || !projection.matrix.every((value, index) => value === matrix[index])) {
      this.cancel();
      this.#build({ scene, matrix: new Float32Array(matrix), width: viewport.width, height: viewport.height, maximum, density });
    }
  }

  #build(projection: RasterProjection): void {
    const preview = this.#context;
    if (!preview) return;
    this.#projection = projection;
    const { scene, matrix, width, height, maximum, density } = projection;
    const view = new DataView(scene.buffer, scene.pointOffset, scene.total * 8);
    const axis = Math.max(1, width, height);
    const previewScale = Math.min(density, 1024 / axis);
    const fullScale = Math.min(density, 3072 / axis, 2000 / Math.sqrt(Math.max(1, width * height)));
    const previewStep = Math.max(1, Math.ceil(scene.total / 50_000));
    this.#host.rendered(0);

    // Keep the current projection visible as it refines. A single timer owns
    // both passes, so a floor change or a pan cancels either one immediately.
    const draw = (target: CanvasRenderingContext2D, step: number, scale: number): void => {
      const refining = target !== preview;
      const pixels = refining ? Math.floor : Math.round;
      target.canvas.width = Math.max(1, pixels(width * scale));
      target.canvas.height = Math.max(1, pixels(height * scale));
      target.setTransform(scale, 0, 0, scale, 0, 0);
      let index = 0;
      const chunk = (): void => {
        this.#frame = null;
        if (projection !== this.#projection || !this.#host.active() || scene !== this.#host.scene()) return;
        const started = performance.now();
        for (let count = 1; index < scene.total; count++) {
          const offset = index * 8;
          const point = this.#camera.projectCell(view.getUint16(offset, true), view.getUint16(offset + 2, true),
            view.getUint8(offset + 4), true, matrix, projection);
          if (point) {
            target.fillStyle = `rgb(${view.getUint8(offset + 5)} ${view.getUint8(offset + 6)} ${view.getUint8(offset + 7)})`;
            target.fillRect(point.x - 0.75, point.y - 0.75, 1.5, 1.5);
          }
          index += step;
          if (count === 2000 || (count % 64 === 0 && performance.now() - started >= 4)) break;
        }
        if (!refining || index >= scene.total) {
          this.canvas = target.canvas;
          this.#context = target;
          this.#host.rendered(index / step);
          this.#host.requestRender();
        }
        if (index < scene.total) this.#frame = window.setTimeout(chunk, 0);
        else if (!refining && maximum && (step > 1 || fullScale > previewScale)) {
          const detail = document.createElement("canvas").getContext("2d", { alpha: true });
          if (detail) draw(detail, 1, fullScale);
        }
      };
      this.#frame = window.setTimeout(chunk, 0);
    };
    draw(preview, previewStep, previewScale);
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

interface OverlayHost {
  readonly scene: () => SceneModel | null;
  readonly state: () => WorkspaceState | null;
  readonly fallback: () => boolean;
  /** WebGL draws the robot, so this canvas leaves it out. */
  readonly robotInScene: () => boolean;
  readonly pixelRatio: () => number;
  /** `scene` is false when only this canvas changed. */
  readonly requestRender: (scene: boolean) => void;
  readonly scheduleLayers: () => void;
}

/** Everything drawn on the 2D canvas above the scene. */
export class RendererOverlay {
  #context: CanvasRenderingContext2D | null;
  readonly #camera: RendererCamera;
  readonly #modules: RendererModules;
  readonly #raster: FallbackRaster;
  readonly #host: OverlayHost;
  #circlePreview: { readonly circles: readonly AreaCircle[]; readonly capture: CoordinateEditCapture } | null = null;
  #cursor: MapPoint | null = null;
  #marker: MapPoint | null = null;
  palette: CanvasPalette = DEFAULT_PALETTE;
  /** The translated label beside the last-seen marker; the host sets it from Home Assistant's language. */
  #lastSeenLabel = "Last seen during last clean";
  #labelOffsets = new Map<string, readonly [x: number, y: number]>();
  // Rooms the last pass without history could not name; repacking would repeat it.
  #unplacedFresh: ReadonlySet<string> = new Set();

  constructor(canvas: HTMLCanvasElement, camera: RendererCamera, modules: RendererModules, raster: FallbackRaster, host: OverlayHost) {
    this.#context = canvas.getContext("2d", { alpha: true });
    this.#camera = camera;
    this.#modules = modules;
    this.#raster = raster;
    this.#host = host;
  }

  setCirclePreview(circles: readonly AreaCircle[] | null, capture?: CoordinateEditCapture): void {
    this.#circlePreview = circles && capture ? { circles, capture } : null;
    this.#host.requestRender(false);
  }

  setPalette(palette: CanvasPalette): void {
    this.palette = palette;
    this.#host.requestRender(true);
  }

  setLastSeenLabel(label: string): void {
    if (label === this.#lastSeenLabel) return;
    this.#lastSeenLabel = label;
    this.#host.requestRender(false);
  }

  setCursor(point: MapPoint | null): void {
    this.#cursor = point;
    this.#host.requestRender(false);
  }

  /** Rings the map point the user is inspecting (map-inspect.ts). */
  setMarker(point: MapPoint | null): void {
    if (point === this.#marker) return;
    this.#marker = point;
    this.#host.requestRender(false);
  }

  clearLabels(): void {
    this.#labelOffsets.clear();
    this.#unplacedFresh = new Set();
  }

  /** `geometry` is null until the layers chunk that carries it has loaded. */
  render(geometry: OverlayGeometry | null): void {
    const context = this.#context;
    const scene = this.#host.scene();
    const state = this.#host.state();
    if (!context) return;
    const camera = this.#camera;
    const ratio = this.#host.pixelRatio();
    const bounds = camera.viewport;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, bounds.width, bounds.height);
    if (!scene || !state) return;
    if (state.workflow === "draw" || state.workflow === "areaReview") this.#modules.loadDrawOverlays();
    const needed = layersNeeded(state, scene);
    if (needed === "now") this.#modules.loadLayers();
    else if (needed) this.#host.scheduleLayers();
    const palette = this.palette;
    // Room colors replace the photo once the chunk that draws them is here.
    if (this.#host.fallback() && this.#raster.canvas && !(geometry && roomColours(state))) {
      // A WebGL canvas cannot acquire a 2D context after context loss.
      context.drawImage(this.#raster.canvas, 0, 0, bounds.width, bounds.height);
    }
    if (geometry?.painted) geometry.paint(context, (x, height, z) => camera.projectWorld(x, height, z, false));
    const preview = this.#circlePreview;
    const circles = preview && hasCoordinateEditAdmission(state, preview.capture)
      ? preview.circles
      : state.draw.circles;
    const projectMeters = (x: number, y: number, height?: number, clip?: boolean) => camera.projectMeters(x, y, height, clip);
    // Names stay readable over the shapes and markers under them.
    this.#modules.drawOverlays?.drawTaskOverlays(context, state, circles, this.#cursor, palette, projectMeters);
    this.#modules.layers?.drawMapMarkers(context, state, palette, camera, this.#marker, this.#lastSeenLabel);
    if (state.labelsVisible && state.optionalUiReady && this.#modules.layers) {
      const result = this.#modules.layers.drawRoomNames(
        context,
        scene.metadata.rooms,
        palette,
        { width: bounds.width, height: bounds.height },
        state,
        selectedRoomNames(state),
        this.#labelOffsets,
        (x, y, height, clip) => camera.projectCell(x, y, height, clip),
        circles,
        projectMeters,
        this.#unplacedFresh,
      );
      if (!this.#labelOffsets.size) this.#unplacedFresh = result.unplaced;
      this.#labelOffsets = result.offsets;
      if (result.retryWithoutHistory) {
        this.#labelOffsets.clear();
        this.render(geometry);
        return;
      }
    }
    if (!state.labelsVisible) this.#labelOffsets.clear();
    const pose = robotPose(state, this.#modules.layers);
    if (pose?.position) {
      // Pose coordinates share the floor-plan's meter space. Scene geometry is
      // stored in origin-relative cells, so it must cross the same conversion
      // boundary as custom-area coordinates before projection.
      const marker = camera.projectMeters(pose.position[0], pose.position[1], 3);
      if (marker && typeof pose.heading === "number") {
        this.#modules.loadRobot();
        if (this.#host.robotInScene()) return;
        if (this.#modules.robot?.drawRobotAtPose(context, camera, pose, scene.metadata.metersPerCell, palette)) return;
      }
      if (marker) {
        context.beginPath();
        context.arc(marker.x, marker.y, 7, 0, Math.PI * 2);
        context.fillStyle = rgba(palette.accent, 1);
        context.fill();
        context.strokeStyle = rgba(palette.onAccent, 1);
        context.lineWidth = 3;
        context.stroke();
      }
    }
  }

  dispose(): void {
    this.#context = null;
    this.#circlePreview = null;
    this.#labelOffsets.clear();
    this.#unplacedFresh = new Set();
  }
}
