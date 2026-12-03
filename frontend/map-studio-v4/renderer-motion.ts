import type { PoseModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import type { PoseMotion } from "./pose-motion";

/** Owns interpolated poses, animation frames and the moving-state transition. */
export class RendererMotion {
  #motion: PoseMotion | null = null;
  #unwatch: (() => void) | null = null;
  #active = false;
  readonly #requestFrame: () => void;
  readonly #onMotionChange: ((moving: boolean) => void) | undefined;

  constructor(
    requestFrame: () => void,
    onMotionChange?: (moving: boolean) => void,
  ) {
    this.#requestFrame = requestFrame;
    this.#onMotionChange = onMotionChange;
  }

  get active(): boolean {
    return this.#motion !== null;
  }

  get moving(): boolean {
    return this.#motion?.moving() ?? false;
  }

  set(motion: PoseMotion | null): void {
    this.#unwatch?.();
    this.#motion = motion;
    this.#report(motion?.moving() ?? false);
    this.#unwatch = motion?.subscribe(() => {
      this.#report(motion.moving());
      this.#requestFrame();
    }) ?? null;
  }

  report(moving: boolean): void {
    this.#report(moving);
  }

  pose(pose: PoseModel | null, now: number): PoseModel | null {
    const live = pose && this.#motion?.at(now);
    return live && live.mapSessionKey === pose.mapSessionKey ? live : pose;
  }

  state(state: WorkspaceState, now: number): WorkspaceState {
    const pose = state.resources.pose;
    const live = this.pose(pose.value, now);
    return live === pose.value ? state : { ...state, resources: { ...state.resources, pose: { ...pose, value: live } } };
  }

  dispose(): void {
    this.#unwatch?.();
    this.#unwatch = null;
  }

  #report(moving: boolean): void {
    if (moving === this.#active) return;
    this.#active = moving;
    this.#onMotionChange?.(moving);
  }
}
