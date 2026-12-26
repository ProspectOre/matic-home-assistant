import type { PoseModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { canShowExactPose } from "./map-follow-state";
import { clamp } from "./shared-primitives";

interface CameraState {
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly targetX: number;
  readonly targetZ: number;
  readonly orthographic: boolean;
}

interface CameraFollowHost {
  readonly state: () => WorkspaceState | null;
  readonly camera: () => CameraState;
  readonly setCamera: (camera: CameraState) => void;
  readonly fitActive: () => boolean;
  readonly worldForMeters: (x: number, y: number) => readonly [number, number] | null;
  readonly radius: () => number;
  readonly setFitActive: (active: boolean) => void;
  readonly requestRender: () => void;
  readonly notifyCamera: () => void;
  readonly disposed: () => boolean;
}

const angle = (value: number): number => {
  let result = value;
  while (result > Math.PI) result -= Math.PI * 2;
  while (result < -Math.PI) result += Math.PI * 2;
  return result;
};

/** The camera before Ride along, which leaving it brings back. */
export interface FramingBefore {
  readonly camera: CameraState;
  readonly fitActive: boolean;
}

/** Ride along loads only when requested. */
export class CameraFollowController {
  readonly #host: CameraFollowHost;
  #mode: "off" | "follow" | "ride" = "off";
  #beforeFollow: FramingBefore | null;
  #frame: number | null = null;
  #lastTime = 0;
  #heading = 0;
  #framing: { offset: number; pitch: number; distance: number; straight: boolean } | null = null;
  #target: CameraState | null = null;
  /** The household turned the 2D map while following, so 3D opens turned the same way. */
  #turnedFlat = false;

  /** `before` is what showed when Ride along was pressed; the view can change while this loads. */
  constructor(host: CameraFollowHost, before: FramingBefore | null = null) {
    this.#host = host;
    this.#beforeFollow = before;
  }

  /**
   * Aims the camera at `pose`. With the frame `time` it eases there in that
   * frame, so the camera and the robot move together; otherwise on the next.
   */
  update(pose: PoseModel | null, mode: "off" | "follow" | "ride", reducedMotion: boolean, time?: number): void {
    if (mode === "off") {
      if (this.#mode !== "off") this.cancel(true);
      return;
    }
    const state = this.#host.state();
    const entry = state?.resources.entry;
    const admitted = Boolean(state?.pageActive && canShowExactPose(state)
      && state.resources.scene.value?.source === "live"
      && pose && pose.position && pose.floorCoherent
      && pose.mapSessionKey !== null && pose.mapSessionKey === entry?.mapSessionKey
      && (mode !== "ride" || (typeof pose.heading === "number" && Number.isFinite(pose.heading))));
    // The store keeps a mode on only while the same map waits for its next
    // pose: hold the camera, and the view to restore, until the pose returns.
    if (!admitted || !state || !pose?.position) {
      this.#stop();
      return;
    }
    let camera = this.#host.camera();
    if (this.#mode === "off") {
      this.#beforeFollow ??= { camera, fitActive: this.#host.fitActive() };
    }
    else if (this.#mode === "ride" && mode === "follow" && this.#beforeFollow && !(this.#framing && state.view === "three")
      // Switched to 2D: the view already has its own camera.
      && this.#beforeFollow.camera.orthographic === camera.orthographic) {
      camera = this.#beforeFollow.camera;
      this.#host.setCamera(camera);
      this.#host.setFitActive(false);
    }
    this.#mode = mode;
    // 2D and 3D swapped while following: the map keeps the turn it had.
    const swapped = this.#target && this.#target.orthographic !== camera.orthographic ? this.#target : null;
    if (swapped && camera.orthographic) {
      camera = { ...camera, yaw: swapped.yaw };
      this.#host.setCamera(camera);
    }
    const world = this.#host.worldForMeters(pose.position[0], pose.position[1]);
    if (!world) {
      this.cancel(false);
      return;
    }
    let yaw = camera.yaw;
    let pitch = camera.pitch;
    let distance = camera.distance;
    if (mode === "ride") {
      // Map heading 0 faces -world-X; positive heading rotates toward +world-Z.
      this.#heading = angle(pose.heading! + Math.PI / 2);
      const radius = this.#host.radius();
      distance = this.#framing?.distance ?? clamp(Math.min(4.5, radius * 0.22), Math.max(1.2, radius * 0.04), radius * 8);
      if (swapped && this.#turnedFlat) this.#framing = {
        offset: angle(swapped.yaw - this.#heading), pitch: this.#framing?.pitch ?? 1.04, distance, straight: swapped.yaw === 0 };
      yaw = this.#framing?.straight ? 0 : angle(this.#heading + (this.#framing?.offset ?? 0));
      pitch = this.#framing?.pitch ?? 1.04;
    }
    if (swapped) this.#turnedFlat = false;
    this.#target = {
      yaw,
      pitch,
      distance,
      targetX: world[0],
      targetZ: world[1],
      orthographic: mode === "ride" ? false : camera.orthographic,
    };
    if (reducedMotion) {
      this.#host.setCamera(this.#target);
      this.#host.setFitActive(false);
      this.#host.requestRender();
      this.#host.notifyCamera();
      return;
    }
    if (time === undefined) this.#scheduleFrame();
    else if (this.#step(time)) this.#scheduleFrame();
  }

  // Store an angle relative to Matic, never an absolute compass bearing.
  // The compass is the exception: a map it set to exactly 0 stays straight as
  // Matic turns, until the household turns it again.
  // Re-anchor immediately so a pinch or a drag cannot move the robot off center.
  adjust(): void {
    if (this.#mode === "off") return;
    const camera = this.#host.camera();
    if (!camera.orthographic && (this.#mode === "ride" || this.#framing)) {
      this.#framing = { offset: angle(camera.yaw - this.#heading), pitch: camera.pitch, distance: camera.distance,
        straight: camera.yaw === 0 && (this.#framing?.straight || this.#target?.yaw !== 0) };
    }
    if (!this.#target) return;
    if (camera.orthographic && camera.yaw !== this.#target.yaw) this.#turnedFlat = true;
    this.#target = { ...camera, targetX: this.#target.targetX, targetZ: this.#target.targetZ };
    this.#host.setCamera(this.#target);
  }

  cancel(restore: boolean): void {
    this.#stop();
    this.#mode = "off";
    if (restore && this.#beforeFollow) {
      this.#host.setCamera(this.#beforeFollow.camera);
      this.#host.setFitActive(this.#beforeFollow.fitActive);
      this.#host.requestRender();
      this.#host.notifyCamera();
    }
    this.#beforeFollow = null;
    this.#framing = null;
    this.#turnedFlat = false;
  }

  dispose(): void {
    this.cancel(false);
  }

  #stop(): void {
    if (this.#frame !== null) window.cancelAnimationFrame(this.#frame);
    this.#frame = null;
    this.#lastTime = 0;
    this.#target = null;
  }

  #scheduleFrame(): void {
    if (this.#frame !== null || this.#host.disposed()) return;
    this.#frame = window.requestAnimationFrame((time) => {
      this.#frame = null;
      if (this.#step(time)) this.#scheduleFrame();
    });
  }

  /** Eases the camera toward the target for the frame at `time`; true until it arrives. */
  #step(time: number): boolean {
    const target = this.#target;
    if (!target || this.#mode === "off" || !this.#host.state()?.pageActive) return false;
    const current = this.#host.camera();
    const elapsed = this.#lastTime ? Math.min(64, Math.max(0, time - this.#lastTime)) : 16;
    if (this.#lastTime && elapsed === 0) return true;
    this.#lastTime = time;
    const alpha = 1 - Math.exp(-elapsed / 150);
    const remaining = Math.max(Math.abs(target.targetX - current.targetX),
      Math.abs(target.targetZ - current.targetZ), Math.abs(angle(target.yaw - current.yaw)) * 2,
      Math.abs(target.pitch - current.pitch), Math.abs(target.distance - current.distance));
    this.#host.setCamera({
      ...target,
      yaw: angle(current.yaw + angle(target.yaw - current.yaw) * alpha),
      pitch: current.pitch + (target.pitch - current.pitch) * alpha,
      distance: current.distance + (target.distance - current.distance) * alpha,
      targetX: current.targetX + (target.targetX - current.targetX) * alpha,
      targetZ: current.targetZ + (target.targetZ - current.targetZ) * alpha,
    });
    this.#host.setFitActive(false);
    this.#host.requestRender();
    this.#host.notifyCamera();
    return remaining > 0.01;
  }
}
