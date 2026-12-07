import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const VIEWPORT = { width: 1200, height: 800 };
const DPR = 2;
const POINTS = 100_003;

test("Canvas2D Auto is bounded and Maximum restores full raster and scene detail", async ({ page }) => {
  await page.setViewportSize(VIEWPORT);
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  await page.route("**/maximum-raster-renderer.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });

  const result = await page.evaluate(async ({ pointCount, dpr }) => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
    const nativeMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === "(any-pointer: coarse)"
      ? { matches: true, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }
      : nativeMatchMedia(query);

    const { RendererController, createGalleryState } = await import("/maximum-raster-renderer.js");
    const base = createGalleryState("ready");
    const bytes = new ArrayBuffer(pointCount * 8);
    const view = new DataView(bytes);
    for (let index = 0; index < pointCount; index += 1) {
      const x = 150 + index % 500;
      const y = 150 + Math.floor(index / 500) % 500;
      const offset = index * 8;
      view.setUint16(offset, x, true);
      view.setUint16(offset + 2, y, true);
      view.setUint8(offset + 4, (index * 17) % 24);
      // A repeatable, high-frequency synthetic floor texture.
      view.setUint8(offset + 5, 75 + (index * 19) % 100);
      view.setUint8(offset + 6, 82 + (index * 37) % 96);
      view.setUint8(offset + 7, 88 + (index * 53) % 92);
    }
    // A distinct final sample proves the last source page/batch is included.
    const sentinelOffset = (pointCount - 1) * 8;
    view.setUint16(sentinelOffset, 400, true);
    view.setUint16(sentinelOffset + 2, 400, true);
    view.setUint8(sentinelOffset + 5, 251);
    view.setUint8(sentinelOffset + 6, 1);
    view.setUint8(sentinelOffset + 7, 3);
    const scene = {
      ...base.resources.scene.value,
      buffer: bytes,
      pointOffset: 0,
      total: pointCount,
      floorCount: pointCount,
      surfaceCount: 0,
      revision: base.resources.scene.value.revision + 1,
      metadata: {
        ...base.resources.scene.value.metadata,
        origin: [0, 0],
        span: [800, 800],
        metersPerCell: 0.05,
        rooms: [],
      },
    };
    const sceneCanvas = document.createElement("canvas");
    const overlayCanvas = document.createElement("canvas");
    for (const canvas of [sceneCanvas, overlayCanvas]) {
      Object.assign(canvas.style, { position: "fixed", inset: "0", width: `${innerWidth}px`, height: `${innerHeight}px` });
      document.body.append(canvas);
    }

    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      if (kind === "webgl2" || kind === "webgl" || kind === "experimental-webgl") return null;
      return originalGetContext.call(this, kind, ...args);
    };
    const rasterCanvases = new Set();
    const generations = new WeakMap();
    const countsByCanvas = new Map();
    const stylesByCanvas = new Map();
    let shownRaster = null;
    let supersededCanvas = null;
    const originalCreateElement = Document.prototype.createElement;
    Document.prototype.createElement = function (name, ...args) {
      const element = originalCreateElement.call(this, name, ...args);
      if (name.toLowerCase() === "canvas" && element !== sceneCanvas && element !== overlayCanvas) rasterCanvases.add(element);
      return element;
    };
    const originalFillRect = CanvasRenderingContext2D.prototype.fillRect;
    const originalDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width");
    const records = { auto: { count: 0, lastStyle: "" }, maximum: { count: 0, lastStyle: "" } };
    let mode = "auto";
    Object.defineProperty(HTMLCanvasElement.prototype, "width", {
      configurable: true,
      enumerable: widthDescriptor.enumerable,
      get() { return widthDescriptor.get.call(this); },
      set(value) {
        if (rasterCanvases.has(this)) generations.set(this, (generations.get(this) ?? 0) + 1);
        widthDescriptor.set.call(this, value);
      },
    });
    CanvasRenderingContext2D.prototype.fillRect = function (...args) {
      if (rasterCanvases.has(this.canvas)) {
        const current = records[mode];
        const generation = generations.get(this.canvas) ?? 0;
        current.count += 1;
        current.lastStyle = String(this.fillStyle);
        const counts = countsByCanvas.get(this.canvas) ?? new Map();
        counts.set(generation, (counts.get(generation) ?? 0) + 1);
        countsByCanvas.set(this.canvas, counts);
        const styles = stylesByCanvas.get(this.canvas) ?? new Map();
        styles.set(generation, String(this.fillStyle));
        stylesByCanvas.set(this.canvas, styles);
      }
      return originalFillRect.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (this.canvas === overlayCanvas && rasterCanvases.has(source)) shownRaster = source;
      return originalDrawImage.call(this, source, ...args);
    };

    const renderer = new RendererController(sceneCanvas, overlayCanvas);
    const state = (quality) => ({
      ...base,
      pageActive: true,
      view: "top",
      quality,
      appearance: "photo",
      resources: { ...base.resources, scene: { ...base.resources.scene, status: "ready", value: scene, problem: null } },
    });
    const waitFor = async (predicate, timeoutMs = 15_000) => {
      const deadline = performance.now() + timeoutMs;
      while (!predicate() && performance.now() < deadline) {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      }
      if (!predicate()) throw new Error("Timed out waiting for fallback raster");
    };
    const dimensions = (canvas) => {
      if (!canvas) throw new Error("Renderer did not allocate its Canvas2D scene raster");
      return { width: canvas.width, height: canvas.height, pixels: canvas.width * canvas.height,
        generation: generations.get(canvas) };
    };
    let autoDimensions;
    let autoCanvas;
    let maximumDimensions;
    let maximumCanvas;
    let oldGenerationWritesAtPan;
    let oldGenerationWritesAfterReplacement;
    const writes = (canvas, generation = generations.get(canvas)) => countsByCanvas.get(canvas)?.get(generation) ?? 0;
    const lastStyle = (canvas, generation = generations.get(canvas)) => stylesByCanvas.get(canvas)?.get(generation) ?? "";
    try {
      renderer.setState(state("auto"));
      if (renderer.diagnostics().mode !== "canvas2d") throw new Error("Canvas2D fallback was not selected");
      await waitFor(() => /^(#fb0103|rgb\(251,\s*1,\s*3\))$/u.test(records.auto.lastStyle));
      await waitFor(() => shownRaster !== null);
      autoCanvas = shownRaster;
      autoDimensions = dimensions(autoCanvas);

      mode = "maximum";
      renderer.setState(state("maximum"));
      await waitFor(() => [...rasterCanvases].some((canvas) => canvas !== autoCanvas
        && canvas.width * canvas.height > autoDimensions.pixels && writes(canvas) > 0 && writes(canvas) < pointCount));
      maximumCanvas = [...rasterCanvases].find((canvas) => canvas !== autoCanvas
        && canvas.width * canvas.height > autoDimensions.pixels && writes(canvas) > 0);
      const oldGeneration = generations.get(maximumCanvas);
      oldGenerationWritesAtPan = writes(maximumCanvas, oldGeneration);
      if (oldGenerationWritesAtPan === 0) throw new Error("Pan did not interrupt an active Maximum raster");
      // Pan while the full raster is still being built. The superseded
      // offscreen canvas must stop receiving writes after its replacement starts.
      supersededCanvas = maximumCanvas;
      renderer.panBy(18, -12);
      await waitFor(() => [...rasterCanvases].some((canvas) => canvas !== supersededCanvas
        && canvas.width * canvas.height > autoDimensions.pixels && writes(canvas) > 0));
      maximumCanvas = [...rasterCanvases].find((canvas) => canvas !== supersededCanvas
        && canvas.width * canvas.height > autoDimensions.pixels && writes(canvas) > 0);
      oldGenerationWritesAfterReplacement = writes(supersededCanvas, oldGeneration);
      const finalGeneration = generations.get(maximumCanvas);
      await waitFor(() => writes(maximumCanvas, finalGeneration) === pointCount
        && /^(#fb0103|rgb\(251,\s*1,\s*3\))$/u.test(lastStyle(maximumCanvas, finalGeneration)), 15_000);
      await waitFor(() => shownRaster === maximumCanvas, 15_000);
      const coarseWritesAtSwap = writes(autoCanvas);
      const maximumWritesAtSwap = writes(maximumCanvas, finalGeneration);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      const diagnostics = renderer.diagnostics();
      return {
        mode: diagnostics.mode,
        sourcePoints: diagnostics.sourcePoints,
        auto: { writes: records.auto.count, ...autoDimensions, lastStyle: records.auto.lastStyle },
        maximum: { writes: writes(maximumCanvas, finalGeneration), ...dimensions(maximumCanvas),
          lastStyle: lastStyle(maximumCanvas, finalGeneration), oldGenerationWritesAtPan,
          oldGenerationWritesAfterReplacement,
          supersededGenerationWritesAfterCompletion: writes(supersededCanvas, oldGeneration),
          replacedAutoRaster: maximumCanvas !== autoCanvas,
          coarseWritesAtSwap,
          coarseWritesAfterSwap: writes(autoCanvas),
          fullWritesAtSwap: maximumWritesAtSwap,
          fullWritesAfterSwap: writes(maximumCanvas, finalGeneration) },
      };
    } finally {
      renderer.dispose();
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      Document.prototype.createElement = originalCreateElement;
      CanvasRenderingContext2D.prototype.fillRect = originalFillRect;
      CanvasRenderingContext2D.prototype.drawImage = originalDrawImage;
      Object.defineProperty(HTMLCanvasElement.prototype, "width", widthDescriptor);
      sceneCanvas.remove();
      overlayCanvas.remove();
    }
  }, { pointCount: POINTS, dpr: DPR });

  expect(result.mode).toBe("canvas2d");
  expect(result.sourcePoints).toBe(POINTS);
  expect(result.auto.writes).toBeLessThanOrEqual(50_000);
  expect(result.auto.writes).toBeLessThan(POINTS);
  expect(result.auto.lastStyle).toMatch(/^(#fb0103|rgb\(251,\s*1,\s*3\))$/u);
  expect(result.auto.pixels).toBeLessThanOrEqual(1024 * 1024);
  expect(result.maximum.pixels).toBeGreaterThan(result.auto.pixels * 2);
  expect(result.maximum.width).toBeLessThanOrEqual(3072);
  expect(result.maximum.height).toBeLessThanOrEqual(3072);
  expect(result.maximum.writes).toBeGreaterThanOrEqual(POINTS);
  expect(result.maximum.lastStyle).toMatch(/^(#fb0103|rgb\(251,\s*1,\s*3\))$/u);
  expect(result.maximum.oldGenerationWritesAtPan).toBeGreaterThan(0);
  expect(result.maximum.supersededGenerationWritesAfterCompletion).toBe(result.maximum.oldGenerationWritesAfterReplacement);
  expect(result.maximum.coarseWritesAfterSwap).toBe(result.maximum.coarseWritesAtSwap);
  expect(result.maximum.fullWritesAfterSwap).toBe(result.maximum.fullWritesAtSwap);
  expect(result.maximum.replacedAutoRaster).toBe(true);
});
