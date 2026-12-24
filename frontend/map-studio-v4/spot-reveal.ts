// Keeps what a map card is about in view: the card covers the lower half of a
// phone's map, which is where many taps land.
import { noChange } from "lit";
import { AsyncDirective, directive, type ElementPart } from "lit/async-directive.js";
import type { CircleDraft } from "./circle-form";
import type { MaticMapCanvasV4 } from "./map-canvas";
import type { CameraState, MapPoint } from "./renderer-camera";
import type { RendererController } from "./renderer-controller";
import { yieldSheet } from "./sheet-yield";

const GAP = 12;
// A tapped point's ring reaches 12 px.
const RING = 14;
const FRAMES = 30;

/** The shortest move that takes a span of `size` around `centre` into the free range, or centres one that can't fit. */
const shift = (centre: number, size: number, from: number, to: number): number =>
  size * 2 > to - from ? (from + to) / 2 - centre
    : Math.min(Math.max(centre, from + size), to - size) - centre;

/** How far to move the map so that the card leaves the spot free, or null when it does. */
const uncover = (canvas: MaticMapCanvasV4, card: Element, at: MapPoint | CircleDraft) => {
  const project = (point: MapPoint) => canvas.rendererController?.mapToScreen(point);
  const map = canvas.renderRoot.querySelector(".scene-canvas")?.getBoundingClientRect();
  const point = project(at);
  if (!map || !point) return null;
  const x = map.left + point.x, y = map.top + point.y;
  const edge = "radius" in at ? project({ x: at.x + at.radius, y: at.y }) : null;
  const size = edge ? Math.max(RING, Math.hypot(edge.x - point.x, edge.y - point.y)) : RING;
  const box = card.getBoundingClientRect();
  if (x + size <= box.left || x - size >= box.right || y + size <= box.top || y - size >= box.bottom) return null;
  // Beside the card where the map has room for it, as on a wide screen, else above it and below the map's own buttons.
  const rtl = getComputedStyle(canvas).direction === "rtl";
  const [from, to] = rtl ? [map.left + GAP, box.left - GAP] : [box.right + GAP, map.right - GAP];
  const tools = canvas.renderRoot.querySelector(".map-tools")?.getBoundingClientRect().bottom ?? map.top;
  return to - from >= size * 2 ? { x, y, dx: shift(x, size, from, to), dy: 0 }
    : { x, y, dx: 0, dy: shift(y, size, tools + GAP, box.top - GAP) };
};

interface View {
  readonly camera: CameraState;
  /** The camera's distance against the one that fits the whole map, which a resize keeps. */
  readonly zoom: number;
  readonly fit: boolean;
}

const viewOf = (renderer: RendererController): View => {
  const { fitActive, fitDistance } = renderer.diagnostics();
  return { camera: renderer.camera, zoom: renderer.camera.distance / fitDistance, fit: fitActive };
};

const sameView = (a: View, b: View): boolean => a.camera.targetX === b.camera.targetX && a.camera.targetZ === b.camera.targetZ
  && a.camera.yaw === b.camera.yaw && a.camera.pitch === b.camera.pitch && Math.abs(a.zoom - b.zoom) < .001;

class KeepInView extends AsyncDirective {
  #canvas: MaticMapCanvasV4 | null = null;
  #subject: unknown;
  /** Puts the sheet back. */
  #release: (() => void) | null = null;
  /** The household's view before the first move, and the one the last move left. */
  #before: View | null = null;
  #moved: View | null = null;

  override render(_subject: unknown, _at: MapPoint | CircleDraft | null, _form: boolean) { return noChange; }

  override update({ element }: ElementPart, [subject, at, form]: Parameters<this["render"]>) {
    if (subject !== this.#subject) {
      this.#subject = subject;
      // The element is in the document only after this render.
      queueMicrotask(() => void this.#follow(element, subject, at, form));
    }
    return noChange;
  }

  protected override disconnected(): void {
    this.#subject = undefined;
    this.#release?.();
    this.#release = null;
    const renderer = this.#canvas?.isConnected ? this.#canvas.rendererController : null;
    const before = this.#before;
    this.#before = null;
    // A map moved by hand since then stays where it was put.
    if (!renderer || !before || !this.#moved || !sameView(this.#moved, viewOf(renderer))) return;
    if (before.fit) renderer.fit(false);
    else renderer.setCamera({ ...before.camera, distance: before.zoom * renderer.diagnostics().fitDistance }, false);
  }

  async #follow(card: Element, subject: unknown, at: MapPoint | CircleDraft | null, form: boolean): Promise<void> {
    if (!card.isConnected || subject !== this.#subject) return;
    const canvas = this.#canvas = (card.getRootNode() as ShadowRoot).host as MaticMapCanvasV4;
    if (form) this.#release ??= yieldSheet(canvas);
    else {
      this.#release?.();
      this.#release = null;
    }
    if (!at) return;
    // Wait until the sheet, the map and the card are in their places.
    let last = "";
    for (let frame = 0; frame < FRAMES; frame += 1) {
      await new Promise(requestAnimationFrame);
      if (!card.isConnected || subject !== this.#subject) return;
      const next = JSON.stringify([card, canvas.renderRoot.querySelector(".scene-canvas")].map((element) => element?.getBoundingClientRect()));
      if (next === last) break;
      last = next;
    }
    const renderer = canvas.rendererController;
    const move = canvas.state.followMode === "off" ? uncover(canvas, card, at) : null;
    if (!renderer || !move) return;
    // A map moved by hand between two moves is the view to come back to.
    if (!this.#before || !this.#moved || !sameView(this.#moved, viewOf(renderer))) this.#before = viewOf(renderer);
    // Not saved: the household's own view comes back with the card's close.
    renderer.setCamera(renderer.cameraAfterPan(renderer.camera, move.dx, move.dy, move.x, move.y), false);
    this.#moved = viewOf(renderer);
  }
}

/** Put on a card: moves the map so the card doesn't cover the spot it is about, and lowers the sheet for a form. */
export const keepInView = directive(KeepInView);
