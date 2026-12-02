import { mapCameraIdentity } from "./camera-preferences";
import type { CameraPreference, MapQuality, MapView, WorkspaceState } from "./contracts";
import type { ModuleCallbacks } from "./renderer-modules";
import type { CameraOrigin, CameraState } from "./renderer-camera";

export type RendererSurfaceDetail = "limited" | "sampled" | null;

export interface RendererDiagnostics {
  readonly mode: "webgl2" | "canvas2d" | "unavailable";
  readonly contextGeneration: number;
  readonly sceneRevision: number | null;
  readonly sourcePoints: number;
  readonly renderedPoints: number;
  readonly frameMs: number;
  readonly detailScale: number;
  readonly cameraDistance: number;
  readonly fitDistance: number;
  readonly fitActive: boolean;
  readonly topPixelsPerMeter: number;
}

export interface RendererCallbacks extends ModuleCallbacks {
  readonly onCamera?: (camera: CameraState, zoomPercent: number, origin?: CameraOrigin) => void;
  readonly onCameraPreferences?: (cameras: Readonly<Partial<Record<MapView, CameraPreference>>>) => void;
  readonly onViewport?: () => void;
  readonly onMotionChange?: (moving: boolean) => void;
  readonly onProblem?: (problem: string) => void;
  readonly onMode?: (mode: RendererDiagnostics["mode"]) => void;
  readonly onSurfaceDetail?: (detail: RendererSurfaceDetail) => void;
}

export const qualityScale = (quality: MapQuality): number =>
  quality === "efficient" ? .35 : quality === "balanced" ? .65 : 1;

export const sceneContext = (state: WorkspaceState): string =>
  `${state.dataMode}|${state.selection.entryId ?? "none"}|${state.selection.floorId}`
    + `|${state.selection.historyId ?? "none"}|${mapCameraIdentity(state)}`;

// Touch-device qualification showed GPU/presentation delay despite short
// JavaScript frames. Auto bounds point work and, at 150% tablet zoom, the
// canvas backing store to meet the measured touch-to-present budget.
export const AUTO_TOUCH_POINT_LIMIT = 350_000;
export const AUTO_TOUCH_CANVAS_PIXELS = 1_100_000;
// A saved map's photo is faded so it is not taken for the live map.
export const SAVED_MAP_SATURATION = 0.35;
