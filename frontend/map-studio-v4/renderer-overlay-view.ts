import type { AreaCircle, SceneModel } from "./backend-contracts";
import type { CoordinateEditCapture, WorkspaceState } from "./contracts";
import { canShowExactPose, hasCoordinateEditAdmission } from "./state";
import { rgba, type CanvasPalette } from "./theme-probe";
import type { OverlayGeometry } from "./overlay-geometry";
import type { MapPoint, RendererCamera } from "./renderer-camera";
import { selectedRoomNames } from "./selected-room-names";
import type { RendererModules } from "./renderer-modules";
import { layersNeeded, roomColours } from "./renderer-overlays";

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

interface OverlayHost {
  readonly scene: () => SceneModel | null;
  readonly state: () => WorkspaceState | null;
  readonly fallback: () => boolean;
  readonly fallbackCanvas: () => HTMLCanvasElement | null;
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
  readonly #host: OverlayHost;
  #circlePreview: { readonly circles: readonly AreaCircle[]; readonly capture: CoordinateEditCapture } | null = null;
  #cursor: MapPoint | null = null;
  #marker: MapPoint | null = null;
  palette: CanvasPalette = DEFAULT_PALETTE;
  /** The translated label beside the last-seen marker; the host sets it from Home Assistant's language. */
  #lastSeenLabel = "Last seen during last clean";
  #labelOffsets = new Map<string, readonly [x: number, y: number]>();

  constructor(canvas: HTMLCanvasElement, camera: RendererCamera, modules: RendererModules, host: OverlayHost) {
    this.#context = canvas.getContext("2d", { alpha: true });
    this.#camera = camera;
    this.#modules = modules;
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
    if (point?.x === this.#marker?.x && point?.y === this.#marker?.y) return;
    this.#marker = point;
    this.#host.requestRender(false);
  }

  clearLabels(): void {
    this.#labelOffsets.clear();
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
    if (this.#host.fallback() && this.#host.fallbackCanvas() && !(geometry && roomColours(state))) {
      // A WebGL canvas cannot acquire a 2D context after context loss.
      context.drawImage(this.#host.fallbackCanvas()!, 0, 0, bounds.width, bounds.height);
    }
    if (geometry?.painted) geometry.paint(context, (x, height, z) => camera.projectWorld(x, height, z, false));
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
      );
      this.#labelOffsets = result.offsets;
      if (result.retryWithoutHistory) {
        this.#labelOffsets.clear();
        this.render(geometry);
        return;
      }
    }
    if (!state.labelsVisible) this.#labelOffsets.clear();
    const preview = this.#circlePreview;
    const circles = preview && hasCoordinateEditAdmission(state, preview.capture)
      ? preview.circles
      : state.draw.circles;
    this.#modules.drawOverlays?.drawTaskOverlays(context, state, circles, this.#cursor, palette,
      bounds.width, bounds.height,
      (x, y, height, clip) => camera.projectMeters(x, y, height, clip));
    this.#modules.layers?.drawViewpoints(context, state, palette,
      (x, y, height, clip) => camera.projectMeters(x, y, height, clip));
    if (this.#marker) {
      this.#modules.layers?.drawInspectMarker(context, this.#marker, palette,
        (x, y) => camera.projectMeters(x, y, 0, false));
    }
    const pose = state.resources.pose.value;
    if (state.seen) {
      this.#modules.layers?.drawLastSeenDuringRun(context, state, palette,
        (x, y, height, clip) => camera.projectMeters(x, y, height, clip), this.#lastSeenLabel);
    }
    if (canShowExactPose(state) && pose?.position) {
      // Pose coordinates share the floor-plan's meter space. Scene geometry is
      // stored in origin-relative cells, so it must cross the same conversion
      // boundary as custom-area coordinates before projection.
      const marker = camera.projectMeters(pose.position[0], pose.position[1], 3);
      const heading = pose.heading;
      if (marker && typeof heading === "number") {
        this.#modules.loadRobot();
        if (this.#host.robotInScene()) return;
        const [x, y] = pose.position;
        const metersPerCell = scene.metadata.metersPerCell;
        if (this.#modules.robot?.drawVectorRobot(context, (forward, left, height) => camera.projectMeters(
          x + forward * Math.cos(heading) - left * Math.sin(heading),
          y + forward * Math.sin(heading) + left * Math.cos(heading),
          height / metersPerCell,
          false,
        ), heading, palette)) return;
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
  }
}
