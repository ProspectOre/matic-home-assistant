import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// The frame-cost gate (docs/performance-frame-cost.md). How long a frame takes
// on a CI runner's software GL says little about a phone, so the gate counts
// what a frame does, which is the same on every machine, and puts a generous
// ceiling on the script time of a frame. Every layer is on.
test.skip(({ browserName }) => browserName !== "chromium", "The counts are the renderer's, not the browser's; one engine measures them");

// One animation frame while the camera moves.
const CAMERA_FRAME = {
  // The viewport comes from the resize observer.
  layoutReads: 0,
  // Matrices and overlay geometry are reused.
  typedArrays: 0,
  bufferUploads: 0,
  programCalls: 0,
  // The 2D canvas holds labels and markers, which follow the camera.
  overlayRedraws: 1,
  // The robot's mesh is one draw call and six WebGL calls.
  drawCalls: 32,
  glCalls: 385,
  // A fixed label font lets the scene reuse the widths at every zoom.
  textMeasures: 0,
};
// Median script time of a camera frame, in milliseconds. The container that
// set the counts measured a median of 0.5 and at most 4.8; half a 60 Hz frame
// leaves room for a loaded runner without hiding a frame that starts to do
// real work.
const CAMERA_FRAME_MS = 8;

async function loadRenderer(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { PoseMotion } from "./frontend/map-studio-v4/pose-motion"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/frame-cost.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    // Counts what runs inside animation-frame callbacks, per frame timestamp.
    const frames = new Map();
    let current = null;
    const nativeFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => nativeFrame((time) => {
      current = frames.get(time) ?? { layoutReads: 0, typedArrays: 0, bufferUploads: 0, programCalls: 0,
        overlayRedraws: 0, drawCalls: 0, glCalls: 0, textMeasures: 0, ms: 0 };
      frames.set(time, current);
      const started = performance.now();
      try {
        callback(time);
      } finally {
        current.ms += performance.now() - started;
        current = null;
      }
    });
    const count = (owner, name, ...keys) => {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name);
      const wrap = (original) => function (...args) {
        if (current) for (const key of keys) current[key] += 1;
        return original.apply(this, args);
      };
      Object.defineProperty(owner, name, descriptor.get
        ? { ...descriptor, get: wrap(descriptor.get) } : { ...descriptor, value: wrap(descriptor.value) });
    };
    for (const name of ["getBoundingClientRect", "getClientRects", "clientWidth", "clientHeight", "scrollWidth", "scrollHeight"]) {
      count(Element.prototype, name, "layoutReads");
    }
    for (const name of ["offsetWidth", "offsetHeight", "offsetLeft", "offsetTop"]) count(HTMLElement.prototype, name, "layoutReads");
    count(window, "getComputedStyle", "layoutReads");
    for (const name of ["Float32Array", "Float64Array", "Uint8Array", "Uint16Array", "Uint32Array", "Int32Array", "ArrayBuffer"]) {
      window[name] = new Proxy(window[name], { construct(target, args) {
        if (current) current.typedArrays += 1;
        return new target(...args);
      } });
    }
    const gl = WebGL2RenderingContext.prototype;
    const kinds = {
      drawCalls: ["drawArrays", "drawArraysInstanced", "drawElements", "drawElementsInstanced", "drawRangeElements"],
      bufferUploads: ["bufferData", "bufferSubData", "texImage2D", "texSubImage2D", "texStorage2D"],
      programCalls: ["createShader", "compileShader", "createProgram", "linkProgram", "getUniformLocation", "getAttribLocation"],
    };
    for (const name of Object.getOwnPropertyNames(gl)) {
      const descriptor = Object.getOwnPropertyDescriptor(gl, name);
      if (typeof descriptor.value !== "function" || name === "constructor") continue;
      count(gl, name, "glCalls", ...Object.keys(kinds).filter((kind) => kinds[kind].includes(name)));
    }
    count(CanvasRenderingContext2D.prototype, "measureText", "textMeasures");

    const { RendererController, PoseMotion, createGalleryState } = await import("/frame-cost.js");
    const root = document.createElement("div");
    Object.assign(root.style, { position: "relative", width: "800px", height: "600px" });
    // The panel paints labels around the controls in its shadow tree. A
    // bare canvas skips this path and can hide a forced layout per frame.
    const host = document.createElement("div");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).append(root);
    root.innerHTML = `<div class="map-rail" style="position:absolute;inset:10px">
      <div class="map-context" style="width:96px;height:44px"></div>
      <div class="map-tools" style="position:absolute;right:0;top:0"><button>Map options</button></div>
    </div>`;
    const canvases = Array.from({ length: 2 }, () => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas.style, { position: "absolute", inset: "0", width: "800px", height: "600px" });
      root.append(canvas);
      return canvas;
    });
    // Every redraw of the 2D canvas starts by clearing it.
    const overlay = canvases[1].getContext("2d");
    const clearRect = overlay.clearRect;
    overlay.clearRect = function (...args) {
      if (current) current.overlayRedraws += 1;
      return clearRect.apply(this, args);
    };
    const statuses = new Map();
    const renderer = new RendererController(...canvases, {
      onModuleStatus: (module, status) => statuses.set(module, status),
    });
    const base = createGalleryState("ready");
    const key = base.resources.entry?.mapSessionKey ?? "frame";
    const ring = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
    const cells = [];
    for (let x = 0; x < 8; x += 1) for (let y = 0; y < 5; y += 1) {
      cells.push({ x: 4.6 + x * 0.5, y: 3.9 + y * 0.5, size: 0.3048, dbm: -45 - x * 4 - y * 3, samples: 5, updatedAt: Date.now() / 1000 });
    }
    const state = {
      ...base, pageActive: true, optionalUiReady: true, labelsVisible: true, appearance: "photo", quality: "maximum",
      floorTypes: { status: "ready", carpet: [ring(1, 1, 2.2, 1.4), ring(1.5, 1.3, 0.6, 0.5)], vent: [ring(7.6, 0.8, 0.4, 0.25)] },
      wifiSignal: { status: "ready", surveying: false, cells, rooms: [] },
      trail: { id: "live", mapSessionKey: key, segments: [
        Array.from({ length: 160 }, (_, index) => [0.9 + index * 0.045, 2 + Math.sin(index / 7) * 0.9 + index * 0.02]),
        [[8.2, 2.2]],
      ] },
      resources: { ...base.resources,
        entry: base.resources.entry && { ...base.resources.entry, mapSessionKey: key },
        // A heading turns the robot's dot into its mesh.
        pose: { ...base.resources.pose, value: { ...base.resources.pose.value, heading: 0.6 } },
        areas: { ...base.resources.areas, value: { ...base.resources.areas.value, zones: [
          { kind: "no_go", outline: ring(5.2, 1, 1.6, 1.2), holes: [[[5.6, 1.3], [6.2, 1.3], [5.9, 1.8]]], roomIds: [], areaIds: [] },
          { kind: "unknown", outline: ring(1, 4, 1.6, 1.4), holes: [], roomIds: [], areaIds: [] },
        ] } } },
    };
    const frame = () => new Promise((resolve) => nativeFrame(() => resolve()));
    const settle = async () => {
      // Nothing left loading and two frames in a row with nothing drawn.
      for (let quiet = 0, attempt = 0; quiet < 2 && attempt < 600; attempt += 1) {
        const before = frames.size;
        await frame();
        quiet = frames.size === before && ![...statuses.values()].includes("loading") ? quiet + 1 : 0;
      }
    };
    // Runs `step` before each of `count` frames and returns what those frames did.
    const measure = async (count, step) => {
      const measured = [];
      for (let index = 0; index < count; index += 1) {
        const before = new Set(frames.keys());
        step(index);
        await frame();
        measured.push(...[...frames].filter(([time]) => !before.has(time)).map(([, counts]) => counts));
      }
      return measured;
    };
    window.__frameCost = { root, renderer, state, settle, measure, frame, statuses, frames, PoseMotion };
  });
}

for (const view of ["three", "top"]) {
  test(`a camera frame in the ${view === "three" ? "3D" : "top"} view stays within its cost with every layer on`, async ({ page }) => {
    await loadRenderer(page);
    const result = await page.evaluate(async (view) => {
      const { renderer, state, settle, measure, statuses } = window.__frameCost;
      // A map task forces the top view, so the 3D view is measured on the overview.
      renderer.setState({ ...state, view, workflow: view === "three" ? "home" : "rooms" });
      await settle();
      // The first zoom in the 3D view loads the close-zoom surfaces, once.
      renderer.zoomAt(1.02);
      await settle();
      renderer.zoomAt(1 / 1.02);
      await settle();
      const idle = await measure(5, () => {});
      // The camera alternates between two positions, so every frame draws the same things.
      const camera = await measure(60, (index) => renderer.panBy(index % 2 ? -3 : 3, index % 2 ? -2 : 2));
      const zoom = await measure(20, (index) => renderer.zoomAt(index % 2 ? 1 / 1.02 : 1.02));
      const cursor = await measure(10, (index) => renderer.setCursor({ x: 2 + index * 0.01, y: 2 }));
      return { mode: renderer.diagnostics().mode, layers: statuses.get("renderer-layers"), idle,
        camera: [...camera, ...zoom], cursor };
    }, view);
    expect(result.mode).toBe("webgl2");
    expect(result.layers).toBe("ready");
    expect(result.idle, "a still map draws nothing").toEqual([]);
    expect(result.camera).toHaveLength(80);
    for (const key of Object.keys(CAMERA_FRAME)) {
      const most = Math.max(...result.camera.map((frame) => frame[key]));
      expect(most, `${key} in a camera frame`).toBeLessThanOrEqual(CAMERA_FRAME[key]);
    }
    expect(new Set(result.camera.map((frame) => frame.drawCalls)).size, "every camera frame draws the same things").toBe(1);
    const times = result.camera.map((frame) => frame.ms).sort((left, right) => left - right);
    test.info().annotations.push({ type: "camera frame script ms",
      description: `median ${times[40].toFixed(2)}, p95 ${times[75].toFixed(2)}, max ${times[79].toFixed(2)}` });
    expect(times[40], "median script time of a camera frame").toBeLessThan(CAMERA_FRAME_MS);
    // A pointer that only moves the cursor mark leaves the WebGL canvas alone.
    expect(result.cursor).toHaveLength(10);
    for (const frame of result.cursor) expect(frame).toMatchObject({ glCalls: 0, overlayRedraws: 1, layoutReads: 0 });
  });
}

test("one viewport read per pointer event, none for a centered pan or zoom", async ({ page }) => {
  await loadRenderer(page);
  const result = await page.evaluate(async () => {
    const { renderer, state, settle, root } = window.__frameCost;
    renderer.setState(state);
    await settle();
    const canvas = root.querySelector("canvas");
    const rect = canvas.getBoundingClientRect.bind(canvas);
    let reads = 0;
    canvas.getBoundingClientRect = () => { reads += 1; return rect(); };
    const count = (step) => { reads = 0; step(); return reads; };
    const keyboard = count(() => { renderer.panBy(3, 2); renderer.zoomAt(1.1); });
    // Scroll without resizing. The current origin matters even when a drag
    // starts above the horizon and needs several projections.
    root.style.left = "35px";
    const bounds = rect();
    const x = bounds.left + 350, y = bounds.top + 280;
    const drag = count(() => renderer.cameraAfterPan({ ...renderer.camera, pitch: 0.18 }, 8, -10, x, bounds.top));
    const before = renderer.screenToMap(x, y);
    const zoom = count(() => renderer.zoomAt(1.15, x, y));
    const after = renderer.screenToMap(x, y);
    return { keyboard, drag, zoom, before, after };
  });
  expect(result).toMatchObject({ keyboard: 0, drag: 1, zoom: 1 });
  for (const key of ["x", "y"]) expect(result.after[key]).toBeCloseTo(result.before[key], 3);
});

test("a control replacement, toggle and scroll share one layout read before paint", async ({ page }) => {
  await loadRenderer(page);
  const result = await page.evaluate(async () => {
    const { renderer, state, root, frames, settle, frame } = window.__frameCost;
    renderer.setState(state);
    await settle();
    const box = root.querySelector(".map-context");
    const tools = root.querySelector(".map-tools");
    const read = box.getBoundingClientRect.bind(box);
    let reads = 0;
    box.getBoundingClientRect = () => { reads += 1; return read(); };
    frames.clear();
    // Lit can replace a button with one of equal size in a different place.
    tools.style.right = "64px";
    tools.replaceChildren(tools.firstElementChild.cloneNode(true));
    await Promise.resolve();
    tools.toggleAttribute("open");
    tools.dispatchEvent(new Event("scroll"));
    await frame();
    await settle();
    renderer.dispose();
    return { reads, drawn: [...frames.values()].filter((item) => item.overlayRedraws || item.drawCalls) };
  });
  expect(result.reads).toBe(1);
  expect(result.drawn).toMatchObject([{ overlayRedraws: 1, drawCalls: 0 }]);
});

test("resizing a control updates only the overlay and releasing labels stops observing", async ({ page }) => {
  await loadRenderer(page);
  const result = await page.evaluate(async () => {
    const { renderer, state, root, frames, settle, frame } = window.__frameCost;
    renderer.setState(state);
    await settle();
    const box = root.querySelector(".map-context");
    const read = box.getBoundingClientRect.bind(box);
    let reads = 0;
    box.getBoundingClientRect = () => { reads += 1; return read(); };
    const resize = async (width) => {
      frames.clear();
      reads = 0;
      box.style.width = width;
      await frame();
      await settle();
      return { reads, drawn: [...frames.values()].filter((item) => item.overlayRedraws || item.drawCalls) };
    };
    const visible = await resize("215px");
    renderer.setState({ ...state, labelsVisible: false });
    await settle();
    const hidden = await resize("165px");
    renderer.setState(state);
    await settle();
    renderer.dispose();
    const disposed = await resize("140px");
    return { visible, hidden, disposed };
  });
  expect(result.visible.reads).toBeGreaterThan(0);
  expect(result.visible.drawn).toMatchObject([{ overlayRedraws: 1, drawCalls: 0 }]);
  expect(result.hidden).toEqual({ reads: 0, drawn: [] });
  expect(result.disposed).toEqual({ reads: 0, drawn: [] });
});

test("frames that only advance a scene upload leave the 2D canvas alone", async ({ page }) => {
  await loadRenderer(page);
  const result = await page.evaluate(async () => {
    const { renderer, state, settle, frame, frames } = window.__frameCost;
    renderer.setState(state);
    await settle();
    // 400,000 points are 3.2 MB, seven frames of the 512 KB a frame may upload.
    const scene = state.resources.scene.value;
    const total = 400_000;
    const next = { ...scene, buffer: new ArrayBuffer(total * 8), pointOffset: 0, total, floorCount: total, surfaceCount: 0,
      revision: scene.revision + 1 };
    const before = new Set(frames.keys());
    renderer.setState({ ...state, resources: { ...state.resources, scene: { ...state.resources.scene, value: next } } });
    for (let attempt = 0; attempt < 600 && renderer.diagnostics().sceneRevision !== next.revision; attempt += 1) await frame();
    await settle();
    return { revision: renderer.diagnostics().sceneRevision === next.revision,
      upload: [...frames].filter(([time]) => !before.has(time)).map(([, counts]) => counts) };
  });
  expect(result.revision).toBe(true);
  const uploads = result.upload.filter((frame) => frame.bufferUploads > 0);
  expect(uploads.length).toBeGreaterThanOrEqual(7);
  // The 2D canvas is redrawn for the new state and for the published scene.
  expect(result.upload.reduce((sum, frame) => sum + frame.overlayRedraws, 0)).toBeLessThanOrEqual(2);
  for (const frame of result.upload) expect(frame.layoutReads).toBe(0);
});

test("a moving robot redraws the scene at a camera frame's cost, and a robot that stops draws nothing", async ({ page }) => {
  await loadRenderer(page);
  const result = await page.evaluate(async () => {
    const { renderer, state, settle, measure, PoseMotion } = window.__frameCost;
    renderer.setState(state);
    const motion = new PoseMotion();
    renderer.setMotion(motion);
    const pose = state.resources.pose.value;
    const at = (x) => ({ ...pose, position: [x, pose.position[1]] });
    motion.push(at(pose.position[0]));
    await settle();
    // A sample every sixth frame, 5 cm apart: the robot moves on every frame.
    const moving = await measure(30, (index) => {
      if (index % 6 === 0) motion.push(at(pose.position[0] + 0.05 * (index / 6 + 1)));
    });
    await settle();
    const last = motion.at(performance.now());
    const still = await measure(10, () => motion.push({ ...last, ageSeconds: 0.1 }));
    return { moving, still };
  });
  // A frame can start before the sample that ends a pause arrived and hold the
  // robot where it is; such a frame draws nothing.
  const drawing = result.moving.filter((frame) => frame.drawCalls > 0);
  expect(drawing.length).toBeGreaterThanOrEqual(25);
  test.info().annotations.push({ type: "motion frame counts", description: JSON.stringify(drawing[0]) });
  // The robot is a mesh in the scene, so each frame that moves it redraws the
  // scene as a camera frame does, and uploads nothing.
  for (const frame of drawing) {
    expect(frame).toMatchObject({ drawCalls: CAMERA_FRAME.drawCalls, overlayRedraws: 1, layoutReads: 0, typedArrays: 0,
      bufferUploads: 0, programCalls: 0 });
    expect(frame.glCalls).toBeLessThanOrEqual(CAMERA_FRAME.glCalls);
  }
  for (const frame of result.moving.filter((frame) => frame.drawCalls === 0)) {
    expect(frame).toMatchObject({ overlayRedraws: 0, bufferUploads: 0, programCalls: 0, layoutReads: 0 });
  }
  expect(result.still, "samples where the robot already is draw nothing").toEqual([]);
});
