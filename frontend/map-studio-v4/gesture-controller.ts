import { clamp } from "./shared-primitives";
import type { AreaCircle } from "./backend-contracts";
import type { CoordinateEditCapture, WorkspaceIntent, WorkspaceState } from "./contracts";
import { canEditCoordinates, captureCoordinateEdit, hasCoordinateEditAdmission } from "./state";
import {
  RendererController,
  topView,
  type CameraState,
  type MapPoint,
} from "./renderer-controller";

interface GestureCallbacks {
  readonly state: () => WorkspaceState;
  readonly drawReady: () => boolean;
  readonly onCircles: (
    circles: readonly AreaCircle[],
    coordinateEdit: CoordinateEditCapture,
  ) => void;
  readonly onCirclePreview: (circles: readonly AreaCircle[] | null, coordinateEdit?: CoordinateEditCapture) => void;
  readonly onRoom: (roomId: string) => void;
  readonly onRoomCandidates?: (roomIds: readonly string[]) => void;
  readonly onOutlinePoint?: (point: MapPoint, coordinateEdit: CoordinateEditCapture) => void;
  /** Fit map exits Ride along before restoring the overview. */
  readonly onFit?: () => void;
  /** A tap or click that moved the camera no further than a tap may. */
  readonly onTap?: (point: MapPoint) => void;
  /** The map stays behind a message, dimmed: it takes no gestures. */
  readonly paused: () => boolean;
}

interface PointerRecord {
  readonly type: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  lastTime: number;
  velocityX: number;
  velocityY: number;
}

const distance = (first: PointerRecord, second: PointerRecord): number =>
  Math.hypot(first.x - second.x, first.y - second.y);

const midpoint = (first: PointerRecord, second: PointerRecord): MapPoint => ({
  x: (first.x + second.x) / 2,
  y: (first.y + second.y) / 2,
});

const angle = (first: PointerRecord, second: PointerRecord): number =>
  Math.atan2(second.y - first.y, second.x - first.x);

interface SafariGestureEvent extends Event {
  readonly scale: number;
  readonly rotation: number;
  readonly clientX?: number;
  readonly clientY?: number;
}

const cloneCircles = (circles: readonly AreaCircle[]): AreaCircle[] =>
  circles.map((circle) => ({ ...circle }));

const sameRoomHitContext = (captured: WorkspaceState, current: WorkspaceState): boolean =>
  current.pageActive
  && captured.generation === current.generation
  && captured.owner?.userKey === current.owner?.userKey
  && captured.owner?.entryKey === current.owner?.entryKey
  && captured.dataMode === current.dataMode
  && captured.workflow === current.workflow
  && captured.planView === current.planView
  && captured.selection.entryId === current.selection.entryId
  && captured.selection.floorId === current.selection.floorId
  && captured.selection.historyId === current.selection.historyId
  && captured.selection.planId === current.selection.planId
  && captured.floor.readOnly === current.floor.readOnly
  && captured.host.administrator === current.host.administrator
  && captured.resources.entry?.mapSessionKey === current.resources.entry?.mapSessionKey
  && captured.resources.scene.value?.metadata?.rooms === current.resources.scene.value?.metadata?.rooms
  && captured.resources.plans.value?.rooms === current.resources.plans.value?.rooms
  && captured.resources.areas.value?.rooms === current.resources.areas.value?.rooms;

const INTERACTIVE_SELECTOR =
  "button, input, select, textarea, a, [contenteditable='true'], [role='button'], [role='menuitem'], [data-map-control]";

const MAX_TILT_PAIR_SPREAD_CHANGE_PX = 10;

// Walk the composed path rather than `target.closest(...)`: a press inside a
// custom element's shadow root is retargeted to the host, which matches
// nothing, so the map would swallow presses on shadow-root controls.
const isInteractiveControl = (event: Event): boolean =>
  event.composedPath().some((node) =>
    node instanceof Element && node.matches(INTERACTIVE_SELECTOR));

export const isNativeSelectControl = (event: Event): boolean =>
  event.composedPath().some((node) => node instanceof Element
    && node.matches("select"));

export class GestureController {
  readonly #host: HTMLElement;
  readonly #renderer: RendererController;
  readonly #callbacks: GestureCallbacks;
  readonly #pointers = new Map<number, PointerRecord>();
  #spacePressed = false;
  #mode: "idle" | "paint" | "erase" | "pan" | "orbit" | "pinch" | "outline" = "idle";
  #draft: AreaCircle[] = [];
  #lastMapPoint: MapPoint | null = null;
  #pinchDistance = 0;
  #pinchCenter: MapPoint | null = null;
  #pinchAngle = 0;
  #pinchCamera: CameraState | null = null;
  #twoFingerTilt = false;
  #twoFingerTransform = false;
  #dragCamera: CameraState | null = null;
  #gestureCamera: CameraState | null = null;
  #gestureRotation = 0;
  #motionFrame: number | null = null;
  #navigationUntilRelease = false;
  #touchArmTimer: number | null = null;
  #coordinateCapture: CoordinateEditCapture | null = null;
  #roomHitSequence = 0;
  #disposed = false;

  constructor(host: HTMLElement, renderer: RendererController, callbacks: GestureCallbacks) {
    this.#host = host;
    this.#renderer = renderer;
    this.#callbacks = callbacks;
    host.addEventListener("pointerdown", this.#pointerDown);
    host.addEventListener("pointermove", this.#pointerMove);
    host.addEventListener("pointerup", this.#pointerUp);
    host.addEventListener("pointercancel", this.#pointerUp);
    host.addEventListener("wheel", this.#wheel, { passive: false });
    host.addEventListener("gesturestart", this.#gestureStart as EventListener, { passive: false });
    host.addEventListener("gesturechange", this.#gestureChange as EventListener, { passive: false });
    host.addEventListener("gestureend", this.#gestureEnd as EventListener, { passive: false });
    host.addEventListener("dblclick", this.#doubleClick);
    host.addEventListener("contextmenu", this.#contextMenu);
    host.addEventListener("keydown", this.#keyDown);
    host.addEventListener("keyup", this.#keyUp);
    host.addEventListener("blur", this.#blur);
  }

  readonly #pointerDown = (event: PointerEvent): void => {
    if (this.#disposed) return;
    const currentState = this.#callbacks.state();
    if (!currentState.pageActive) {
      this.observeState(currentState);
      return;
    }
    if (!event.isPrimary && event.pointerType === "mouse") return;
    if (isInteractiveControl(event) || this.#callbacks.paused()) return;
    this.observeState(currentState);
    this.#host.focus({ preventScroll: true, focusVisible: false });
    this.#cancelMotion();
    if (event.pointerType === "touch" && !event.isPrimary && this.#pointers.size === 0
      && this.#callbacks.state().draw.tool === "outline") this.#navigationUntilRelease = true;
    const now = performance.now();
    const pointer: PointerRecord = {
      type: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      lastTime: now,
      velocityX: 0,
      velocityY: 0,
    };
    this.#pointers.set(event.pointerId, pointer);
    this.#host.setPointerCapture?.(event.pointerId);
    if (this.#pointers.size >= 2) {
      this.#cancelTouchArm();
      this.#callbacks.onCirclePreview(null);
      this.#coordinateCapture = null;
      this.#mode = "pinch";
      this.#twoFingerTilt = false;
      this.#twoFingerTransform = false;
      this.#host.classList.add("navigating");
      this.#navigationUntilRelease = true;
      const [first, second] = [...this.#pointers.values()];
      if (first && second) {
        // Rebase the pair and camera on join so earlier one-finger travel
        // doesn't leak into two-finger intent detection.
        first.startX = first.x;
        first.startY = first.y;
        second.startX = second.x;
        second.startY = second.y;
        this.#pinchDistance = Math.max(1, distance(first, second));
        this.#pinchCenter = midpoint(first, second);
        this.#pinchAngle = angle(first, second);
        this.#pinchCamera = this.#renderer.camera;
      }
      event.preventDefault();
      return;
    }
    const state = this.#callbacks.state();
    const drawing = state.workflow === "draw" && state.map.available && !state.floor.readOnly
      && this.#callbacks.drawReady();
    // One finger orbits in Ride along and otherwise moves the map. Two-finger
    // vertical drag tilts in 3D; in top view it remains a pan. Space-drag
    // moves while drawing. The effective view decides in review surfaces.
    const modifier = state.followMode !== "off" || event.shiftKey || event.button === 1 || event.button === 2;
    const navigation = this.#navigationUntilRelease
      || this.#spacePressed
      || modifier
      || state.draw.tool === "pan";
    if (navigation) {
      this.#mode = state.followMode !== "off" || (modifier && topView(state) === "three") ? "orbit" : "pan";
      this.#dragCamera = this.#renderer.camera;
    } else if (drawing && state.draw.tool === "outline"
      && (this.#coordinateCapture = captureCoordinateEdit(state, "outline"))) {
      this.#mode = "outline";
    } else if (drawing && (state.draw.tool === "paint" || state.draw.tool === "erase")
      && (this.#coordinateCapture = captureCoordinateEdit(state, state.draw.tool))) {
      this.#draft = cloneCircles(this.#coordinateCapture.baselineCircles);
      if (event.pointerType === "touch") {
        this.#mode = "idle";
        this.#touchArmTimer = window.setTimeout(() => {
          this.#touchArmTimer = null;
          if (this.#pointers.size !== 1 || this.#navigationUntilRelease
            || !this.#callbacks.drawReady()
            || !hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture)) {
            this.#cancelCoordinateGesture();
            return;
          }
          this.#mode = state.draw.tool;
          const current = this.#pointers.get(event.pointerId);
          if (current) this.#applyBrush(current.x, current.y);
        }, 110);
      } else {
        this.#mode = state.draw.tool;
        this.#applyBrush(event.clientX, event.clientY);
      }
    } else {
      this.#mode = "pan";
      this.#dragCamera = this.#renderer.camera;
    }
    if (this.#mode === "pan" || this.#mode === "orbit") this.#host.classList.add("navigating");
    event.preventDefault();
  };

  /** Drop coordinate work when edit admission changes, and all gestures
   * when the scene is no longer shown. */
  observeState(state: WorkspaceState): void {
    if (!state.pageActive || this.#callbacks.paused()) {
      this.#roomHitSequence += 1;
      this.#cancelMotion();
      this.#cancelTouchArm();
      this.#callbacks.onCirclePreview(null);
      this.#renderer.setCursor(null);
      this.#coordinateCapture = null;
      this.#draft = [];
      this.#lastMapPoint = null;
      this.#dragCamera = null;
      this.#gestureCamera = null;
      this.#gestureRotation = 0;
      this.#spacePressed = false;
      this.#navigationUntilRelease = false;
      this.#mode = "idle";
      this.#host.classList.remove("navigating");
      for (const id of this.#pointers.keys()) {
        if (this.#host.hasPointerCapture?.(id)) this.#host.releasePointerCapture?.(id);
      }
      this.#pointers.clear();
      return;
    }
    if (this.#coordinateCapture && (!this.#callbacks.drawReady()
      || !hasCoordinateEditAdmission(state, this.#coordinateCapture))) {
      this.#cancelCoordinateGesture();
    }
  }

  cancelCoordinateEdit(): void {
    if (this.#coordinateCapture || this.#mode === "paint" || this.#mode === "erase" || this.#mode === "outline") {
      this.#cancelCoordinateGesture();
    }
  }

  #cancelCoordinateGesture(): void {
    this.#cancelTouchArm();
    this.#callbacks.onCirclePreview(null);
    this.#coordinateCapture = null;
    this.#draft = [];
    this.#lastMapPoint = null;
    if (this.#mode === "paint" || this.#mode === "erase" || this.#mode === "outline" || this.#mode === "idle") {
      this.#mode = "idle";
      this.#navigationUntilRelease = false;
      this.#host.classList.remove("navigating");
      for (const id of this.#pointers.keys()) this.#host.releasePointerCapture?.(id);
      this.#pointers.clear();
    }
  }

  readonly #pointerMove = (event: PointerEvent): void => {
    const currentState = this.#callbacks.state();
    if (!currentState.pageActive || this.#callbacks.paused()) {
      this.observeState(currentState);
      return;
    }
    if (this.#coordinateCapture && (!this.#callbacks.drawReady()
      || !hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture))) {
      this.#cancelCoordinateGesture();
      return;
    }
    const pointer = this.#pointers.get(event.pointerId);
    if (!pointer) {
      const map = this.#renderer.screenToMap(event.clientX, event.clientY);
      this.#renderer.setCursor(map);
      return;
    }
    const samples = event.getCoalescedEvents?.() || [];
    const sample = samples.at(-1) || event;
    const now = performance.now();
    const elapsed = Math.max(1, now - pointer.lastTime);
    const instantaneousX = (sample.clientX - pointer.x) / elapsed;
    const instantaneousY = (sample.clientY - pointer.y) / elapsed;
    pointer.velocityX = pointer.velocityX * 0.62 + instantaneousX * 0.38;
    pointer.velocityY = pointer.velocityY * 0.62 + instantaneousY * 0.38;
    pointer.lastTime = now;
    pointer.x = sample.clientX;
    pointer.y = sample.clientY;
    if (this.#mode === "pinch") {
      // PointerEvents for two contacts may arrive in separate bursts. Sample
      // once per frame so the camera sees the latest pair together.
      this.#motionFrame ??= window.requestAnimationFrame(() => {
        this.#motionFrame = null;
        this.#applyTwoFingerGesture();
      });
      event.preventDefault();
      return;
    }
    if (this.#mode === "paint" || this.#mode === "erase") {
      this.#applyBrush(event.clientX, event.clientY);
    } else if (this.#mode === "pan") {
      if (this.#dragCamera) this.#renderer.setCamera(this.#renderer.cameraAfterPan(
        this.#dragCamera,
        sample.clientX - pointer.startX,
        sample.clientY - pointer.startY,
        pointer.startX,
        pointer.startY,
      ));
    } else if (this.#mode === "orbit") {
      if (this.#dragCamera) this.#renderer.setCamera({
        ...this.#dragCamera,
        yaw: this.#dragCamera.yaw + (sample.clientX - pointer.startX) * 0.0045,
        pitch: this.#dragCamera.pitch - (sample.clientY - pointer.startY) * 0.004,
      });
    }
    const map = this.#renderer.screenToMap(sample.clientX, sample.clientY);
    this.#renderer.setCursor(map);
    event.preventDefault();
  };

  #applyTwoFingerGesture(flushPending = false): void {
    if (this.#mode !== "pinch") return;
    const [first, second] = [...this.#pointers.values()] as [PointerRecord, PointerRecord];
    const start = this.#pinchCamera!;
    const center = this.#pinchCenter!;
    const nextDistance = Math.max(1, distance(first, second));
    const nextCenter = midpoint(first, second);
    const dx = nextCenter.x - center.x;
    const deltaY = nextCenter.y - center.y;
    const firstY = first.y - first.startY;
    const secondY = second.y - second.startY;
    const abs = Math.abs;
    // Compare the shortest angular distance so a pair crossing the atan2
    // branch cut doesn't suddenly look like a large twist.
    const rawRotation = angle(first, second) - this.#pinchAngle;
    const rotation = Math.atan2(Math.sin(rawRotation), Math.cos(rawRotation));
    const verticalMotion = abs(deltaY) > abs(dx) * 1.25;
    const sameDirection = firstY * secondY > 0;
    // Pair rotation and spread are noisy proxies for intent when one touch
    // reports a frame before the other: a few pixels of lateral sensor jitter
    // or a short vertical lag can make a parallel drag look like a twist.
    // Judge the contacts' own paths as well, so mostly-vertical movement stays
    // a tilt even when their travel is not identical.
    const firstX = first.x - first.startX;
    const secondX = second.x - second.startX;
    const firstVertical = abs(firstY) >= abs(firstX) * 1.25;
    const secondVertical = abs(secondY) >= abs(secondX) * 1.25;
    // Relative pair spacing distinguishes an intentional spread from shared
    // horizontal drift, while a small absolute allowance tolerates touch noise
    // even when contacts are close together.
    const spreadChange = abs(nextDistance - this.#pinchDistance);
    const tiltCandidate = !start.orthographic && verticalMotion && sameDirection
      && firstVertical && secondVertical && spreadChange < MAX_TILT_PAIR_SPREAD_CHANGE_PX;
    const bothFingersPastIntentThreshold = Math.min(abs(firstY), abs(secondY)) >= 12;
    const firstTravel = Math.hypot(first.x - first.startX, first.y - first.startY);
    const secondTravel = Math.hypot(second.x - second.startX, second.y - second.startY);
    // Ignore no-op and touch-sensor jitter before choosing a transform mode.
    // Otherwise a zero/one-pixel horizontal sample can latch pan before the
    // user's deliberate vertical tilt has enough movement to be recognized.
    if (!flushPending && !this.#twoFingerTilt && !this.#twoFingerTransform
      && !start.orthographic && Math.max(firstTravel, secondTravel) < 3) return;
    // Near-vertical pointer streams are commonly delivered one contact at a
    // time. Do not commit the first stale-pair sample to pan or twist while one
    // contact has yet to show meaningful vertical travel. Once both do, the
    // per-contact paths above distinguish tilt from pinch and twist.
    if (!flushPending && !this.#twoFingerTilt && !this.#twoFingerTransform
      && !start.orthographic && verticalMotion && !bothFingersPastIntentThreshold) return;
    if (!this.#twoFingerTilt && !this.#twoFingerTransform && tiltCandidate) {
      this.#twoFingerTilt = Math.min(abs(firstY), abs(secondY)) >= 12;
      if (!this.#twoFingerTilt && !flushPending) return;
    }
    // Outside the deliberate parallel vertical 3D gesture, preserve the
    // combined native transform: pinch scale, twist rotation, and centroid
    // translation may all change together. A stationary anchor is valid.
    if (!this.#twoFingerTilt) this.#twoFingerTransform = true;
    this.#renderer.setCamera(this.#twoFingerTilt
      ? { ...start, pitch: start.pitch - deltaY * 0.004 }
      : this.#renderer.cameraAfterPan({
        ...start,
        distance: start.distance * this.#pinchDistance / nextDistance,
        yaw: start.yaw + rotation,
      }, dx, deltaY, center.x, center.y));
  }

  readonly #pointerUp = (event: PointerEvent): void => {
    const currentState = this.#callbacks.state();
    if (!currentState.pageActive || this.#callbacks.paused()) {
      this.observeState(currentState);
      return;
    }
    if (this.#coordinateCapture && (!this.#callbacks.drawReady()
      || !hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture))) {
      this.#cancelCoordinateGesture();
      return;
    }
    const pointer = this.#pointers.get(event.pointerId);
    if (!pointer) return;
    const completedMode = this.#mode;
    if (this.#mode === "pinch") {
      this.#cancelMotion();
      this.#applyTwoFingerGesture(event.type !== "pointercancel");
    }
    this.#pointers.delete(event.pointerId);
    this.#host.releasePointerCapture?.(event.pointerId);
    this.#cancelTouchArm();
    if (this.#mode === "outline" && event.type !== "pointercancel"
      && this.#callbacks.drawReady()
      && hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture)
      && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) < 7) {
      const point = this.#renderer.screenToMap(pointer.x, pointer.y);
      if (point) this.#callbacks.onOutlinePoint?.(point, this.#coordinateCapture!);
    }
    if (event.type !== "pointercancel"
      && (this.#mode === "paint" || this.#mode === "erase")
      && this.#callbacks.drawReady()
      && hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture)
      && JSON.stringify(this.#draft) !== JSON.stringify(this.#coordinateCapture!.baselineCircles)) {
      this.#callbacks.onCircles(this.#draft, this.#coordinateCapture!);
    } else if (event.type !== "pointercancel"
      && this.#mode !== "pinch"
      && !this.#navigationUntilRelease
      && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) < 7
      // Rooms lets the reducer refuse, so a held tap can be announced;
      // plan keeps its gate.
      && (this.#callbacks.state().workflow === "rooms"
        || (this.#callbacks.state().workflow === "plan" && canEditCoordinates(this.#callbacks.state())))) {
      const roomId = this.#renderer.roomAt(pointer.x, pointer.y);
      if (roomId) {
        this.#roomHitSequence += 1;
        this.#callbacks.onRoom(roomId);
      }
      else {
        const admission = this.#callbacks.state();
        const request = ++this.#roomHitSequence;
        void this.#renderer.roomCandidatesAt(pointer.x, pointer.y).then((result) => {
          const latest = this.#callbacks.state();
          if (this.#disposed || this.#callbacks.paused() || request !== this.#roomHitSequence
            || !sameRoomHitContext(admission, latest)) return;
          if (result.status === "resolved") this.#callbacks.onRoom(result.roomId);
          else if (result.status === "ambiguous") this.#callbacks.onRoomCandidates?.(result.roomIds);
        }).catch(() => undefined);
      }
    }
    if (event.type !== "pointercancel" && (this.#mode === "pan" || this.#mode === "orbit") && !this.#navigationUntilRelease
      && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) < 7) {
      const point = this.#renderer.screenToMap(pointer.x, pointer.y);
      if (point) this.#callbacks.onTap?.(point);
    }
    if (this.#mode === "paint" || this.#mode === "erase") this.#callbacks.onCirclePreview(null);
    if (this.#pointers.size === 0) {
      this.#mode = "idle";
      this.#coordinateCapture = null;
      this.#host.classList.remove("navigating");
      this.#navigationUntilRelease = false;
      this.#dragCamera = null;
      this.#lastMapPoint = null;
      if (currentState.followMode === "off" && (completedMode === "pan" || completedMode === "orbit")
        && pointer.type !== "mouse") {
        this.#startInertia(pointer.velocityX, pointer.velocityY, completedMode);
      }
    } else if (this.#mode === "pinch") {
      this.#mode = "pan";
      this.#navigationUntilRelease = true;
      const remaining = this.#pointers.values().next().value as PointerRecord | undefined;
      if (remaining) {
        remaining.startX = remaining.x;
        remaining.startY = remaining.y;
        remaining.velocityX = 0;
        remaining.velocityY = 0;
      }
      this.#dragCamera = this.#renderer.camera;
    }
    event.preventDefault();
  };

  #applyBrush(clientX: number, clientY: number): void {
    if (!this.#callbacks.drawReady()
      || !hasCoordinateEditAdmission(this.#callbacks.state(), this.#coordinateCapture)) {
      this.#cancelCoordinateGesture();
      return;
    }
    const point = this.#renderer.screenToMap(clientX, clientY);
    if (!point) return;
    const state = this.#callbacks.state();
    const radius = state.draw.brushMeters / 2;
    if (this.#mode === "erase") {
      this.#draft = this.#draft.filter((circle) =>
        Math.hypot(circle.x - point.x, circle.y - point.y) > circle.radius + radius);
    } else {
      if (!this.#renderer.containsMapPoint(point)) return;
      const spacing = Math.max(0.04, radius * 0.55);
      const start = this.#lastMapPoint || point;
      const path = Math.hypot(point.x - start.x, point.y - start.y);
      const steps = Math.max(1, Math.ceil(path / spacing));
      for (let index = 0; index <= steps && this.#draft.length < 512; index += 1) {
        const progress = index / steps;
        const sample = {
          x: start.x + (point.x - start.x) * progress,
          y: start.y + (point.y - start.y) * progress,
        };
        if (this.#draft.some((circle) =>
          Math.hypot(circle.x - sample.x, circle.y - sample.y) < Math.max(0.025, radius * 0.28))) continue;
        this.#draft.push({
          x: Math.round(sample.x * 10_000) / 10_000,
          y: Math.round(sample.y * 10_000) / 10_000,
          radius: Math.round(radius * 100) / 100,
        });
      }
    }
    this.#lastMapPoint = point;
    this.#callbacks.onCirclePreview(this.#draft, this.#coordinateCapture!);
  }

  readonly #wheel = (event: WheelEvent): void => {
    if (this.#disposed || !this.#callbacks.state().pageActive || isInteractiveControl(event) || this.#callbacks.paused()) return;
    event.preventDefault();
    this.#host.focus({ preventScroll: true, focusVisible: false });
    this.#cancelMotion();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? Math.max(1, this.#host.clientHeight)
        : 1;
    const deltaX = event.deltaX * unit;
    const deltaY = event.deltaY * unit;
    if (event.ctrlKey || event.metaKey) {
      this.#renderer.zoomAt(
        Math.exp(clamp(-deltaY * 0.008, -0.28, 0.28)),
        event.clientX,
        event.clientY,
      );
      return;
    }
    if (event.altKey && topView(this.#callbacks.state()) === "three") {
      this.#renderer.orbitBy(0, clamp(deltaY, -80, 80) * 0.75);
      return;
    }
    const mouseWheel = event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL
      || (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) >= 50);
    if (mouseWheel) {
      this.#renderer.zoomAt(
        Math.exp(clamp(-deltaY * 0.0025, -0.28, 0.28)),
        event.clientX,
        event.clientY,
      );
      return;
    }
    this.#renderer.panBy(-clamp(deltaX, -80, 80), -clamp(deltaY, -80, 80));
  };

  readonly #gestureStart = (event: SafariGestureEvent): void => {
    if (this.#disposed || !this.#callbacks.state().pageActive || isInteractiveControl(event) || this.#callbacks.paused()) return;
    this.#host.focus({ preventScroll: true, focusVisible: false });
    this.#cancelMotion();
    this.#host.classList.add("navigating");
    this.#gestureCamera = this.#renderer.camera;
    this.#gestureRotation = Number.isFinite(event.rotation) ? event.rotation : 0;
    event.preventDefault();
  };

  readonly #gestureChange = (event: SafariGestureEvent): void => {
    if (this.#disposed || !this.#callbacks.state().pageActive || isInteractiveControl(event) || this.#callbacks.paused()) return;
    const start = this.#gestureCamera;
    if (!start || this.#pointers.size >= 2) return;
    const scale = Number.isFinite(event.scale) && event.scale > 0 ? Math.max(0.1, event.scale) : 1;
    const rotation = Number.isFinite(event.rotation) ? event.rotation : 0;
    this.#renderer.setCamera({
      ...start,
      distance: start.distance / scale,
      yaw: start.yaw + (rotation - this.#gestureRotation) * Math.PI / 180,
    });
    event.preventDefault();
  };

  readonly #gestureEnd = (event: SafariGestureEvent): void => {
    if (!this.#callbacks.state().pageActive) {
      this.observeState(this.#callbacks.state());
      return;
    }
    const owned = this.#gestureCamera !== null;
    this.#gestureCamera = null;
    this.#gestureRotation = 0;
    this.#host.classList.remove("navigating");
    if (owned && !isInteractiveControl(event)) event.preventDefault();
  };

  #keyboardBrush(event: KeyboardEvent): void {
    const state = this.#callbacks.state();
    if (event.repeat || this.#disposed || this.#pointers.size
      || event.composedPath()[0] !== this.#host || !this.#host.matches(":focus")
      || state.workflow !== "draw" || !this.#callbacks.drawReady() || !canEditCoordinates(state)
      || (state.command !== "idle" && state.command !== "failed")
      || (state.draw.tool !== "paint" && state.draw.tool !== "erase" && state.draw.tool !== "outline")) return;
    const canvas = this.#host.querySelector<HTMLCanvasElement>(".scene-canvas");
    const bounds = canvas?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    const capture = captureCoordinateEdit(state, state.draw.tool);
    if (!capture) return;
    event.preventDefault();
    this.#cancelMotion();
    if (state.draw.tool === "outline") {
      const point = this.#renderer.screenToMap(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      if (point) this.#callbacks.onOutlinePoint?.(point, capture);
      return;
    }
    this.#draft = cloneCircles(capture.baselineCircles);
    this.#lastMapPoint = null;
    this.#coordinateCapture = capture;
    this.#mode = state.draw.tool;
    this.#applyBrush(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    this.#mode = "idle";
    this.#lastMapPoint = null;
    this.#coordinateCapture = null;
    this.#callbacks.onCirclePreview(null);
    if (JSON.stringify(this.#draft) !== JSON.stringify(capture.baselineCircles)) {
      this.#callbacks.onCircles(this.#draft, capture);
    }
  }

  readonly #keyDown = (event: KeyboardEvent): void => {
    if (this.#disposed || !this.#callbacks.state().pageActive || isInteractiveControl(event) || this.#callbacks.paused()) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter") {
      this.#keyboardBrush(event);
      return;
    }
    if (event.code === "Space") {
      this.#spacePressed = true;
      event.preventDefault();
      return;
    }
    this.#cancelMotion();
    const state = this.#callbacks.state();
    const key = event.key.toLocaleLowerCase();
    if (event.key === "+" || event.key === "=") this.#renderer.zoomAt(1.25);
    else if (event.key === "-") this.#renderer.zoomAt(0.8);
    else if (event.key === "0") { this.#callbacks.onFit?.(); this.#renderer.fit(); }
    else if (key === "3") this.#dispatch({ type: "set-view", view: "three" });
    else if (key === "t") this.#dispatch({ type: "set-view", view: "top" });
    else if (event.key === "[") this.#renderer.orbitBy(-40, 0);
    else if (event.key === "]") this.#renderer.orbitBy(40, 0);
    else if (event.key === "PageUp") this.#renderer.orbitBy(0, -30);
    else if (event.key === "PageDown") this.#renderer.orbitBy(0, 30);
    else if (key === "d" && state.workflow === "draw" && this.#callbacks.drawReady()) this.#dispatch({ type: "set-draw-tool", tool: "paint" });
    else if (key === "e" && state.workflow === "draw" && this.#callbacks.drawReady()) this.#dispatch({ type: "set-draw-tool", tool: "erase" });
    else if (["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(key)) {
      if (topView(state) === "three" && event.shiftKey) {
        const horizontal = key === "arrowleft" ? -24 : key === "arrowright" ? 24 : 0;
        const vertical = key === "arrowup" ? -20 : key === "arrowdown" ? 20 : 0;
        this.#renderer.orbitBy(horizontal, vertical);
      } else {
        const horizontal = key === "arrowleft" ? 30 : key === "arrowright" ? -30 : 0;
        const vertical = key === "arrowup" ? 30 : key === "arrowdown" ? -30 : 0;
        this.#renderer.panBy(horizontal, vertical);
      }
    } else if (state.workflow !== "draw" && ["w", "a", "s", "d"].includes(key)) {
      this.#renderer.panBy(
        key === "a" ? 34 : key === "d" ? -34 : 0,
        key === "w" ? 34 : key === "s" ? -34 : 0,
      );
    } else if (state.workflow !== "draw" && (key === "q" || key === "e")) {
      this.#renderer.orbitBy(key === "q" ? -30 : 30, 0);
    }
    else return;
    event.preventDefault();
  };

  readonly #keyUp = (event: KeyboardEvent): void => {
    if (event.code === "Space") this.#spacePressed = false;
  };

  readonly #blur = (): void => {
    this.#spacePressed = false;
    this.#cancelCoordinateGesture();
    this.#cancelMotion();
    for (const id of this.#pointers.keys()) {
      if (this.#host.hasPointerCapture?.(id)) this.#host.releasePointerCapture?.(id);
    }
    this.#mode = "idle";
    this.#navigationUntilRelease = false;
    this.#pointers.clear();
    this.#renderer.setCursor(null);
    this.#host.classList.remove("navigating");
  };

  readonly #doubleClick = (event: MouseEvent): void => {
    if (this.#disposed || !this.#callbacks.state().pageActive || isInteractiveControl(event) || this.#callbacks.paused()) return;
    const point = this.#renderer.screenToMap(event.clientX, event.clientY);
    if (!point) return;
    this.#cancelMotion();
    if (this.#renderer.containsMapPoint(point)) {
      this.#renderer.zoomAt(event.shiftKey ? 1 / 1.6 : 1.6, event.clientX, event.clientY);
    } else {
      this.#callbacks.onFit?.();
      this.#renderer.fit();
    }
    event.preventDefault();
  };

  readonly #contextMenu = (event: MouseEvent): void => {
    if (!isInteractiveControl(event)) event.preventDefault();
  };

  #dispatch(intent: WorkspaceIntent): void {
    this.#host.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: intent,
      bubbles: true,
      composed: true,
    }));
  }

  #startInertia(velocityX: number, velocityY: number, mode: "pan" | "orbit"): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let x = clamp(velocityX, -0.55, 0.55);
    let y = clamp(velocityY, -0.55, 0.55);
    if (Math.hypot(x, y) < 0.02) return;
    let last = performance.now();
    const step = (now: number): void => {
      const elapsed = Math.min(32, now - last);
      last = now;
      if (mode === "orbit") this.#renderer.orbitBy(x * elapsed, y * elapsed);
      else this.#renderer.panBy(x * elapsed, y * elapsed);
      const decay = 0.9 ** (elapsed / 16);
      x *= decay;
      y *= decay;
      if (Math.hypot(x, y) >= 0.01) this.#motionFrame = window.requestAnimationFrame(step);
      else this.#motionFrame = null;
    };
    this.#motionFrame = window.requestAnimationFrame(step);
  }

  #cancelMotion(): void {
    if (this.#motionFrame !== null) window.cancelAnimationFrame(this.#motionFrame);
    this.#motionFrame = null;
  }

  #cancelTouchArm(): void {
    if (this.#touchArmTimer !== null) window.clearTimeout(this.#touchArmTimer);
    this.#touchArmTimer = null;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#cancelCoordinateGesture();
    this.#disposed = true;
    this.#roomHitSequence += 1;
    this.#cancelMotion();
    this.#host.removeEventListener("pointerdown", this.#pointerDown);
    this.#host.removeEventListener("pointermove", this.#pointerMove);
    this.#host.removeEventListener("pointerup", this.#pointerUp);
    this.#host.removeEventListener("pointercancel", this.#pointerUp);
    this.#host.removeEventListener("wheel", this.#wheel);
    this.#host.removeEventListener("gesturestart", this.#gestureStart as EventListener);
    this.#host.removeEventListener("gesturechange", this.#gestureChange as EventListener);
    this.#host.removeEventListener("gestureend", this.#gestureEnd as EventListener);
    this.#host.removeEventListener("dblclick", this.#doubleClick);
    this.#host.removeEventListener("contextmenu", this.#contextMenu);
    this.#host.removeEventListener("keydown", this.#keyDown);
    this.#host.removeEventListener("keyup", this.#keyUp);
    this.#host.removeEventListener("blur", this.#blur);
    this.#pointers.clear();
  }
}
