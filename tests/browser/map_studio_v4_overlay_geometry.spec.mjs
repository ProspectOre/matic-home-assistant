import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// The floor-plane shapes are drawn in WebGL, and painted on a 2D canvas where
// WebGL2 is missing. Both are read back here over mid grey, on a 200 px
// canvas that shows a 4 m map at 50 px per metre with vertices on pixel
// centres: the map point (x, y) in metres is the pixel (50x, 50y).

const GREY = [128, 128, 128];
const PALETTE = { accent: [12, 120, 200], onAccent: [255, 255, 255], text: [20, 30, 40], quiet: [70, 80, 90],
  plate: [250, 250, 250], roomFill: [231, 238, 242], forced: false };
// The Matic app's no-go red; every zone fills at 30%.
const NO_GO = [203, 50, 3];
const over = (colour, alpha, under = GREY) => colour.map((value, channel) => Math.round(value * alpha + under[channel] * (1 - alpha)));
const square = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];

async function loadGeometry(page) {
  const bundle = await build({
    stdin: { contents: 'export { OverlayGeometry } from "./frontend/map-studio-v4/overlay-geometry";', resolveDir: process.cwd() },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/overlay-geometry.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  return page.evaluate(async (palette) => {
    const { OverlayGeometry } = await import("/overlay-geometry.js");
    const SIZE = 200;
    const canvases = Array.from({ length: 2 }, () => Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE }));
    const gl = canvases[0].getContext("webgl2", { alpha: true, antialias: true, depth: true, stencil: true, preserveDrawingBuffer: true });
    if (!gl) return false;
    // The blend the renderer sets once for everything it draws.
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const context = canvases[1].getContext("2d");
    const drawn = new OverlayGeometry(gl);
    const painted = new OverlayGeometry(null);
    // World x is mirrored and world z runs down the screen; the last column is half a pixel.
    const matrix = new Float32Array(16);
    matrix[0] = -1 / 2; matrix[9] = -1 / 2; matrix[12] = 1 / SIZE; matrix[13] = -1 / SIZE; matrix[15] = 1;
    const read = (source) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
      const target = canvas.getContext("2d");
      target.fillStyle = "rgb(128, 128, 128)";
      target.fillRect(0, 0, SIZE, SIZE);
      target.drawImage(source, 0, 0);
      const { data } = target.getImageData(0, 0, SIZE, SIZE);
      return ([x, y]) => [...data.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3)];
    };
    window.__overlayGeometry = { OverlayGeometry, gl, sample(rooms, patch, points) {
      const scene = { metadata: { metersPerCell: 0.1, origin: [0, 0], span: [41, 41], rooms } };
      const state = {
        labelsVisible: false, view: "top", appearance: "photo", workflow: "home", dataMode: "live",
        floor: { readOnly: false }, selection: { floorId: "current", roomIds: [] }, planDraft: { rooms: [] },
        floorTypes: null, wifiSignal: null, trail: null,
        map: { floorCoherent: true, sessionVerified: true },
        ...patch,
        resources: {
          entry: { mapSessionKey: "session", mapFloorCoherent: true, mapSessionVerified: true },
          scene: { value: { ...scene, source: "live" } },
          plans: { value: null }, areas: { value: { rooms: [], zones: [] } },
          ...patch.resources,
        },
      };
      drawn.update(scene, state, palette);
      gl.viewport(0, 0, SIZE, SIZE);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      drawn.draw(matrix, SIZE, SIZE, 1, 50);
      painted.update(scene, state, palette);
      context.clearRect(0, 0, SIZE, SIZE);
      painted.paint(context, (x, _height, z) => ({ x: 50 * (2 - x) + 0.5, y: 50 * (z + 2) + 0.5 }));
      const webgl = read(canvases[0]);
      const canvas = read(canvases[1]);
      return points.map((point) => ({ webgl: webgl(point), canvas: canvas(point) }));
    } };
    return true;
  }, PALETTE);
}

const sample = (page, rooms, patch, points) => page.evaluate(
  ([rooms, patch, points]) => window.__overlayGeometry.sample(rooms, patch, points), [rooms, patch, points]);
const zones = (...list) => ({ resources: { areas: { value: { rooms: [], zones: list } } } });
const expectColour = (actual, expected, tolerance, message) => {
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs(actual[channel] - value), `${message}: ${actual} is not ${expected}`).toBeLessThanOrEqual(tolerance);
  }
};

test.beforeEach(async ({ page }) => {
  test.skip(!await loadGeometry(page), "WebGL2 is unavailable in this browser project");
});

test("a fill blends at its own opacity and leaves its holes clear", async ({ page }) => {
  const zone = { kind: "no_go", outline: square(0.4, 0.4, 1.2), holes: [square(0.8, 0.8, 0.4)] };
  const [inside, hole, outside] = await sample(page, [], zones(zone), [[30, 30], [50, 50], [10, 10]]);
  for (const [path, pixels] of Object.entries({ WebGL: [inside.webgl, hole.webgl, outside.webgl], "Canvas 2D": [inside.canvas, hole.canvas, outside.canvas] })) {
    expectColour(pixels[0], over(NO_GO, 0.3), 2, `${path} no-go shade`);
    expectColour(pixels[1], GREY, 0, `${path} hole`);
    expectColour(pixels[2], GREY, 0, `${path} outside`);
  }
});

test("an outline keeps one opacity at its corners and where it crosses itself", async ({ page }) => {
  // The edge along y = 2 m crosses the edge along x = 2 m at the canvas centre.
  const boundary = [[8, 20], [32, 20], [32, 32], [20, 32], [20, 8], [8, 8]];
  const rooms = [{ id: "room", roomId: "room", name: "Room", center: [14, 14], boundary }];
  const [edge, corner, crossing, beside] = await sample(page, rooms, { labelsVisible: true },
    [[70, 100], [160, 100], [100, 100], [70, 97]]);
  // The photo appearance leaves the floor visible on both sides of the outline.
  const quiet = over(PALETTE.quiet, 0.7);
  for (const path of ["webgl", "canvas"]) {
    expectColour(edge[path], quiet, 4, `${path} edge`);
    expectColour(corner[path], quiet, 4, `${path} corner`);
    expectColour(crossing[path], quiet, 4, `${path} crossing`);
    expectColour(beside[path], GREY, 0, `${path} three pixels inside the 1.5 px line`);
  }
});

test("a robot-made zone is outlined in dashes of five pixels with gaps of four", async ({ page }) => {
  const zone = { kind: "unknown", outline: square(2, 0.4, 1.2), holes: [] };
  const pixels = await sample(page, [], zones(zone), [[102, 20], [107, 20], [111, 20], [116, 20], [130, 50]]);
  const dash = over(PALETTE.text, 0.6);
  for (const path of ["webgl", "canvas"]) {
    expectColour(pixels[0][path], dash, 3, `${path} first dash`);
    expectColour(pixels[1][path], GREY, 0, `${path} first gap`);
    expectColour(pixels[2][path], dash, 3, `${path} second dash`);
    expectColour(pixels[3][path], GREY, 0, `${path} second gap`);
    expectColour(pixels[4][path], GREY, 0, `${path} inside: no shade`);
  }
});

test("the travel path is wide and amber where the robot was last, thin and violet once settled, and stops at a gap", async ({ page }) => {
  // The recorder starts a segment after a 2 m jump (trail-path.ts).
  const seen = 1_800_000_000;
  const trail = { id: "live", mapSessionKey: "session", segments: [
    [[0.4, 1, seen], [1.4, 1, seen + 5]], [[0.4, 3, seen + 400], [1.4, 3, seen + 401]], [[3, 3, seen + 401]]] };
  const [old, besideOld, late, lateSide, halo, gap, dot] = await sample(page, [], { trail },
    [[45, 50], [45, 53], [45, 150], [45, 152], [45, 146], [100, 150], [150, 150]]);
  for (const path of ["webgl", "canvas"]) {
    expectColour(old[path], [130, 92, 214], 3, `${path} settled travel`);
    expectColour(besideOld[path], GREY, 0, `${path} floor three pixels from settled travel`);
    expectColour(late[path], [255, 176, 40], 6, `${path} latest travel`);
    expectColour(lateSide[path], [255, 176, 40], 6, `${path} latest travel is wide`);
    expect(Math.max(...halo[path]), `${path} dark edge`).toBeLessThan(100);
    expectColour(gap[path], GREY, 0, `${path} two metres with no observation`);
    expectColour(dot[path], [255, 176, 40], 6, `${path} lone observation`);
  }
});

test("the trail shows the latest pass at a crossing in both renderers", async ({ page }) => {
  const seen = 1_800_000_000;
  const trail = { id: "live", mapSessionKey: "session",
    segments: [[[0.4, 3, seen], [1.4, 3, seen + 5]], [[0.9, 2, seen + 400], [0.9, 3.2, seen + 401]]] };
  const [crossing] = await sample(page, [], { trail }, [[45, 150]]);
  for (const path of ["webgl", "canvas"]) {
    expectColour(crossing[path], [255, 176, 40], 6, `${path} latest travel at a crossing`);
  }
});

test("forward travel is plain colour, and backing has a stripe down the middle", async ({ page }) => {
  const makeTrail = (segments) => ({ trail: { id: "live", mapSessionKey: "session", segments } });
  const seen = 1_800_000_000;
  const [forward, outside] = await sample(page, [], makeTrail([[[0.5, 1, seen], [3.5, 1, seen + 1]]]), [[30, 50], [30, 44]]);
  const [reverse, rail] = await sample(page, [], makeTrail([[
    [2.1, 1.4, seen, 0], [1.9, 1.4, seen + 1, 0], [1.7, 1.4, seen + 2, 0],
  ]]), [[100, 70], [100, 72]]);
  for (const path of ["webgl", "canvas"]) {
    expectColour(forward[path], [255, 176, 40], 6, `${path} forward travel`);
    expectColour(outside[path], GREY, 0, `${path} outside the line`);
    expect(reverse[path][0], `${path} centre stripe`).toBeLessThan(115);
    expect(rail[path][0], `${path} coloured rail`).toBeGreaterThan(160);
  }
});

test("the Wi-Fi surface leaves unsurveyed gaps and stops at the room outline", async ({ page }) => {
  const rooms = [{ id: "room", roomId: "room", name: "Room", center: [20, 20], boundary: [[4, 4], [36, 4], [36, 36], [4, 36]] }];
  const now = Date.now() / 1000;
  const wifiSignal = { status: "ready", rooms: [], cells: [
    { x: 1.5, y: 3, size: 0.3048, dbm: -50, samples: 5, updatedAt: now },
    { x: 3.55, y: 0.6, size: 0.3048, dbm: -50, samples: 5, updatedAt: now },
  ] };
  // Each 0.3048 m reading spans about 15 px. The room ends at x = 180 px.
  const pixels = await sample(page, rooms, { wifiSignal },
    [[75, 150], [95, 150], [115, 150], [176, 30], [190, 30]]);
  for (const path of ["webgl", "canvas"]) {
    const heat = pixels.map((pixel) => Math.hypot(...pixel[path].map((value, channel) => value - GREY[channel])));
    expect(heat[0], `${path} reading`).toBeGreaterThan(45);
    expect(heat[1], `${path} outside the sampled cell`).toBe(0);
    expect(heat[2], `${path} unsurveyed gap`).toBe(0);
    expect(heat.at(-2), `${path} just inside the outline`).toBeGreaterThan(20);
    expect(heat.at(-1), `${path} just outside the outline`).toBe(0);
  }
  for (const [index, pixel] of pixels.entries()) {
    expectColour(pixel.webgl, pixel.canvas, 3, `WebGL matches Canvas 2D at point ${index}`);
  }
});

test("a context that cannot link the overlay programs throws and frees what it made", async ({ page }) => {
  const outcome = await page.evaluate(() => {
    const { OverlayGeometry, gl } = window.__overlayGeometry;
    const made = [];
    const freed = [];
    const failing = new Proxy(gl, { get(target, name) {
      if (name === "getProgramParameter") return () => false;
      const value = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      return (...args) => {
        const result = value.apply(target, args);
        if (name === "createProgram" || name === "createVertexArray" || name === "createBuffer") made.push(result);
        if (name === "deleteProgram" || name === "deleteVertexArray" || name === "deleteBuffer") freed.push(args[0]);
        return result;
      };
    } });
    try {
      new OverlayGeometry(failing);
      return null;
    } catch (error) {
      return { message: error.message, made: made.length, leaked: made.filter((object) => !freed.includes(object)).length };
    }
  });
  expect(outcome).toEqual({ message: "overlay-program-failed", made: 3, leaked: 0 });
});

test("the renderer draws the shapes in WebGL and paints them in 2D only when their programs fail", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/overlay-renderer.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  const result = await page.evaluate(async (palette) => {
    const { RendererController, createGalleryState } = await import("/overlay-renderer.js");
    // Keep each WebGL frame readable after it is presented, and fail program links on request.
    const getContext = HTMLCanvasElement.prototype.getContext;
    let failLinks = false;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      const context = getContext.call(this, kind, kind === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options);
      return kind !== "webgl2" || !context ? context : new Proxy(context, { get(target, name) {
        if (name === "getProgramParameter" && failLinks) return () => false;
        const value = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    };
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const run = async (fail) => {
      const canvases = Array.from({ length: 2 }, () => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas.style, { position: "absolute", width: "400px", height: "300px" });
        document.body.append(canvas);
        return canvas;
      });
      let layers = "idle";
      const renderer = new RendererController(...canvases, {
        onModuleStatus: (module, status) => { if (module === "renderer-layers") layers = status; },
      });
      // The point programs are linked by now; the overlay's come with its chunk.
      failLinks = fail;
      renderer.setPalette(palette);
      const base = { ...createGalleryState("ready"), optionalUiReady: true, labelsVisible: false, view: "top" };
      const zone = { kind: "no_go", outline: [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]], holes: [], roomIds: [], areaIds: [] };
      const state = { ...base, resources: { ...base.resources, pose: { ...base.resources.pose, value: null },
        areas: { status: "ready", problem: null, value: { ...base.resources.areas.value, zones: [zone] } } } };
      renderer.setState(state);
      for (let attempt = 0; attempt < 120 && layers !== "ready"; attempt += 1) await frame();
      failLinks = false;
      renderer.requestRender();
      await frame();
      const point = renderer.mapToScreen({ x: 1.2, y: 1.2 });
      const pixel = (canvas) => {
        const copy = Object.assign(document.createElement("canvas"), { width: canvas.width, height: canvas.height });
        const context = copy.getContext("2d");
        context.drawImage(canvas, 0, 0);
        const ratio = canvas.width / 400;
        return [...context.getImageData(Math.floor(point.x * ratio), Math.floor(point.y * ratio), 1, 1).data];
      };
      const live = canvases.map(pixel);
      renderer.setState({ ...state, dataMode: "history" });
      await frame();
      const history = canvases.map(pixel);
      const mode = renderer.diagnostics().mode;
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
      return { mode, live, history };
    };
    return { drawn: await run(false), painted: await run(true) };
  }, PALETTE);
  expect(result.drawn.mode).toBe("webgl2");
  expect(result.painted.mode).toBe("webgl2");
  // Each pair is [WebGL canvas, 2D canvas] at a point inside the no-go zone; alpha is the fourth channel.
  const { drawn, painted } = result;
  expectColour(drawn.live[0], over(NO_GO, 0.3, drawn.history[0]), 2, "the WebGL canvas shades the live map only");
  expect(drawn.live[1][3], "the 2D canvas holds no shape").toBe(0);
  expect(painted.live[0], "the WebGL canvas is left to the map").toEqual(painted.history[0]);
  expect(Math.abs(painted.live[1][3] - 0.3 * 255), "the 2D canvas holds the shade").toBeLessThanOrEqual(2);
  expect(painted.history[1][3]).toBe(0);
});

test("a saved map fades its photo and keeps its room colors", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/saved-map.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  const result = await page.evaluate(async () => {
    const { RendererController, createGalleryState } = await import("/saved-map.js");
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      return getContext.call(this, kind, kind === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options);
    };
    const canvases = Array.from({ length: 2 }, () => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas.style, { position: "absolute", width: "400px", height: "300px" });
      document.body.append(canvas);
      return canvas;
    });
    let layers = "idle";
    const renderer = new RendererController(...canvases, {
      onModuleStatus: (module, status) => { if (module === "renderer-layers") layers = status; },
    });
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const base = createGalleryState("ready");
    // The gallery's floor has four flat colours, so rounding to 8 bits would shift the whole fit one way.
    // Give each point its own shade, as a photo has.
    const { buffer, pointOffset, total } = base.resources.scene.value;
    const bytes = new Uint8Array(buffer, pointOffset, total * 8);
    for (let point = 0; point < total; point += 1) {
      for (let channel = 0; channel < 3; channel += 1) bytes[point * 8 + 5 + channel] += (point * 7 + channel * 11) % 31;
    }
    const live = { ...base, optionalUiReady: true, labelsVisible: false, view: "top", quality: "maximum", trail: null,
      resources: { ...base.resources, pose: { ...base.resources.pose, value: null } } };
    const saved = { ...live, dataMode: "history", selection: { ...live.selection, historyId: "saved" },
      resources: { ...live.resources, history: { status: "ready", problem: null, value: { floors: [
        { id: live.selection.floorId, snapshots: [{ id: "saved", createdAt: "2026-08-25T09:00:00Z" }] }] } } } };
    const pixels = async (state) => {
      renderer.setState(state);
      for (let attempt = 0; attempt < 120 && (layers !== "ready" || renderer.diagnostics().sceneRevision === null); attempt += 1) await frame();
      renderer.requestRender();
      await frame();
      const copy = Object.assign(document.createElement("canvas"), { width: canvases[0].width, height: canvases[0].height });
      const context = copy.getContext("2d");
      context.drawImage(canvases[0], 0, 0);
      return [...context.getImageData(0, 0, copy.width, copy.height).data];
    };
    const photo = [await pixels({ ...live, appearance: "photo" }), await pixels({ ...saved, appearance: "photo" })];
    const rooms = [await pixels({ ...live, appearance: "rooms" }), await pixels({ ...saved, appearance: "rooms" })];
    const mode = renderer.diagnostics().mode;
    renderer.dispose();
    // How far the saved photo's colour sits from its grey, as a share of the live photo's, fitted over the
    // opaque pixels. A pixel where points overlap is rounded to 8 bits after each blend, so single pixels
    // stray by a level or two; the fit averages that out.
    let photoPixels = 0, chroma = 0, product = 0, square = 0;
    const greyOf = (pixels, index) => 0.213 * pixels[index] + 0.715 * pixels[index + 1] + 0.072 * pixels[index + 2];
    for (let index = 0; index < photo[0].length; index += 4) {
      if (photo[0][index + 3] !== 255) continue;
      const [liveGrey, savedGrey] = [greyOf(photo[0], index), greyOf(photo[1], index)];
      for (let channel = 0; channel < 3; channel += 1) {
        const away = photo[0][index + channel] - liveGrey;
        chroma = Math.max(chroma, Math.abs(away));
        product += (photo[1][index + channel] - savedGrey) * away;
        square += away * away;
      }
      photoPixels += 1;
    }
    const saturation = product / square;
    let roomPixels = 0, roomDifference = 0;
    for (let index = 0; index < rooms[0].length; index += 1) {
      if (index % 4 === 3 && rooms[0][index] > 0) roomPixels += 1;
      roomDifference = Math.max(roomDifference, Math.abs(rooms[0][index] - rooms[1][index]));
    }
    return { mode, photoPixels, saturation, chroma, roomPixels, roomDifference };
  });
  test.skip(result.mode !== "webgl2", "WebGL2 is unavailable in this browser project");
  expect(result.photoPixels).toBeGreaterThan(1_000);
  expect(result.chroma, "the photo has colour to fade").toBeGreaterThan(10);
  expect(Math.abs(result.saturation - 0.35), `the saved photo has ${result.saturation} of the live one's colour`).toBeLessThan(0.02);
  expect(result.roomPixels).toBeGreaterThan(1_000);
  expect(result.roomDifference, "room colors draw as on the live map").toBe(0);
});
