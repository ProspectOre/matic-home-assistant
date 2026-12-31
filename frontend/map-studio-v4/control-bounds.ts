/** Room labels avoid the controls over the map, in canvas CSS pixels. */
export type Box = readonly [left: number, top: number, right: number, bottom: number];

// An open panel stretches .map-tools across the strip. Measure the buttons
// and panel individually so names can still use the space between them.
const FLOATING = ".map-context, .map-tools > *, .map-control-panel, .map-controls-pending, .camera-tools-float, .map-legends > *";

export interface ControlBounds {
  readonly boxes: readonly Box[];
  dispose(): void;
}

/**
 * The camera moves the map underneath stationary controls. Read their boxes
 * when the layout changes, never while placing a name or advancing a frame.
 */
export function watchControls(canvas: HTMLCanvasElement, redraw: () => void): ControlBounds {
  const root = canvas.getRootNode();
  if (!(root instanceof ShadowRoot)) return { boxes: [], dispose() {} };

  let boxes: readonly Box[] = [];
  let controls: Element[] = [];
  let ready = false;
  const measure = () => {
    const origin = canvas.getBoundingClientRect();
    const next: Box[] = [];
    for (const element of controls) {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height) next.push([rect.left - origin.left, rect.top - origin.top,
        rect.right - origin.left, rect.bottom - origin.top]);
    }
    if (next.length === boxes.length && next.every((box, index) => box.every((n, side) => n === boxes[index]![side]))) return;
    boxes = next;
    if (ready) redraw();
  };
  const sizes = new ResizeObserver(measure);
  // Observe the canvas afresh to schedule one read after layout, even when a
  // replacement control has the same size. Opening a panel can cause several
  // mutations and a scroll before the browser paints it.
  const invalidate = () => {
    sizes.unobserve(canvas);
    sizes.observe(canvas);
  };
  const refresh = () => {
    sizes.disconnect();
    sizes.observe(canvas);
    controls = [...root.querySelectorAll(FLOATING)];
    for (const element of controls) sizes.observe(element);
    for (const container of root.querySelectorAll(".map-rail, .map-tools, .map-legends")) sizes.observe(container);
  };
  // Lit can replace a panel without resizing it. Ignore text changes and the
  // rotating compass's transform, neither of which moves its bounding box.
  const changes = new MutationObserver((records) => {
    if (records.some((record) => record.type === "childList"
      && [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === Node.ELEMENT_NODE))) refresh();
    else if (records.some((record) => record.type === "attributes")) invalidate();
  });
  changes.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "hidden", "dir"] });
  changes.observe(root.host, { attributes: true, attributeFilter: ["dir", "narrow", "data-sheet-full", "style"] });
  changes.observe(canvas.ownerDocument.documentElement, { attributes: true, attributeFilter: ["dir"] });
  root.addEventListener("scroll", invalidate, true);
  refresh();
  measure();
  ready = true;
  return {
    get boxes() { return boxes; },
    dispose() {
      changes.disconnect();
      sizes.disconnect();
      root.removeEventListener("scroll", invalidate, true);
    },
  };
}
