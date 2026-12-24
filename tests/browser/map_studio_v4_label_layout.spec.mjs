import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { writeFile } from "node:fs/promises";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { paintOverlayOnCanvas } from "./map_studio_v4_overlay_canvas.mjs";

for (const [width, height, count, expected, mobile] of [
  [900, 700, 12, 12, false],
  [800, 216, 20, null, false],
  [390, 126, 12, null, false],
  [180, 44, 12, null, false],
  [390, 126, 12, null, true],
]) {
  test(`room labels stay readable at ${width}x${height}${mobile ? " @mobile" : ""}`, async ({ page }) => {
    // Record label plates and connectors on the overlay canvas.
    await paintOverlayOnCanvas(page);
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true, format: "esm", write: false,
    });
    await page.route("**/label-layout.js", (route) => route.fulfill({
      contentType: "text/javascript", body: bundle.outputFiles[0].text,
    }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async ({ width, height, count }) => {
      const { RendererController, createGalleryState } = await import("/label-layout.js");
      const base = { ...createGalleryState("ready"), optionalUiReady: true };
      // Neighbouring small rooms converge in a fitted, shallow phone map.
      // Start with the important rooms last to exercise placement priority.
      const rooms = Array.from({ length: count }, (_, i) => {
        const x = 40 + (i % 2) * 20 + Math.floor(i / 2) / 2;
        const y = 50 + Math.floor(i / 2) / 2;
        return {
          id: `room-${i}`, roomId: `room-${i}`, name: `Room ${String(i).padStart(2, "0")}`,
          boundary: [[x - 1, y - 1], [x + 1, y - 1], [x + 1, y + 1], [x - 1, y + 1]], center: [x, y],
        };
      });
      const canvases = [document.createElement("canvas"), document.createElement("canvas")];
      for (const canvas of canvases) {
        Object.assign(canvas.style, { position: "absolute", width: `${width}px`, height: `${height}px` });
        document.body.append(canvas);
      }
      const overlay = canvases[1];
      const captures = [];
      let expandedNames = null;
      let plates = [], labels = [], leaders = [], path = [];
      const proto = CanvasRenderingContext2D.prototype;
      const original = Object.fromEntries(["clearRect", "fillRect", "fillText", "beginPath", "moveTo", "lineTo", "stroke"].map((name) => [name, proto[name]]));
      proto.clearRect = function (...args) {
        if (this.canvas === overlay) { plates = []; labels = []; leaders = []; }
        return original.clearRect.apply(this, args);
      };
      proto.beginPath = function (...args) {
        if (this.canvas === overlay) path = [];
        return original.beginPath.apply(this, args);
      };
      for (const method of ["moveTo", "lineTo"]) proto[method] = function (x, y) {
        if (this.canvas === overlay) path.push({ x, y });
        return original[method].call(this, x, y);
      };
      proto.stroke = function (...args) {
        if (this.canvas === overlay && path.length === 2) leaders.push({ from: path[0], to: path[1], platesBefore: plates.length });
        return original.stroke.apply(this, args);
      };
      proto.fillRect = function (x, y, w, h) {
        if (this.canvas === overlay) plates.push({ x, y, width: w, height: h });
        return original.fillRect.call(this, x, y, w, h);
      };
      proto.fillText = function (text, x, y, ...args) {
        if (this.canvas === overlay && text.startsWith("Room")) labels.push({ text, x, y, plate: plates.at(-1) });
        return original.fillText.call(this, text, x, y, ...args);
      };
      const statuses = [];
      const renderer = new RendererController(...canvases, { onModuleStatus: (module, status) => statuses.push(`${module}:${status}`) });
      // The fixture uses an orthographic top view, so the label and its
      // floor position share the same screen coordinates regardless of height.
      const { origin, metersPerCell } = base.resources.scene.value.metadata;
      const anchors = () => rooms.map(({ center: [x, y] }) => renderer.mapToScreen({
        x: (x + origin[0]) * metersPerCell, y: (y + origin[1]) * metersPerCell,
      }));
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      try {
        for (const appearance of ["photo", "rooms"]) {
          renderer.setState({
            ...base, workflow: "plan", view: "top", appearance, labelsVisible: true,
            currentArea: "rOoM 10",
            planDraft: { ...base.planDraft, runBehavior: "ordered", rooms: [{ roomId: "room-11", cleaningMode: "vacuum", coverageSetting: "standard" }] },
            resources: {
              ...base.resources,
              plans: { ...base.resources.plans, value: { ...base.resources.plans.value, rooms: rooms.map(({ roomId, name }) => ({ roomId, name })) } },
              scene: { ...base.resources.scene, value: { ...base.resources.scene.value,
                metadata: { ...base.resources.scene.value.metadata, rooms } } },
            },
          });
          await frame();
          for (let attempt = 0; attempt < 10 && !statuses.includes("renderer-layers:ready") && !statuses.includes("renderer-layers:failed"); attempt += 1) await frame();
          if (statuses.includes("renderer-layers:ready")) await frame();
          captures.push({ appearance, labels: structuredClone(labels), leaders: structuredClone(leaders), anchors: anchors(), png: overlay.toDataURL() });
          // The 24 px candidate rows leave only a 4 px gutter. A one-pixel
          // pan must retain cached label slots instead of swapping near-tied
          // rows; the margin is still enforced for newly placed labels.
          for (let step = 0; step < (width === 900 ? 20 : 60); step += 1) {
            renderer.panBy(0, 1);
            await frame();
            captures.push({ appearance: `${appearance}-pan-${step}`, labels: structuredClone(labels),
              leaders: structuredClone(leaders), anchors: anchors() });
          }
          if (width === 900 && appearance === "photo") {
            // A substantial zoom-out can make cached plates physically
            // overlap; they must repack while staying within the viewport.
            renderer.zoomAt(0.05);
            await frame();
            captures.push({ appearance: "photo-zoom-out", labels: structuredClone(labels),
              leaders: structuredClone(leaders), anchors: anchors() });
          }
        }
        if (width === 390 && height === 126) {
          for (const canvas of canvases) Object.assign(canvas.style, { width: "900px", height: "700px" });
          await frame();
          renderer.fit();
          await frame();
          expandedNames = labels.map((label) => label.text);
        }
      } finally {
        renderer.dispose();
        Object.assign(proto, original);
        canvases.forEach((canvas) => canvas.remove());
      }
      return { captures, expandedNames };
    }, { width, height, count });

    let previous = null;
    if (result.expandedNames) expect(result.expandedNames).toHaveLength(count);
    if (width === 900) {
      const beforeZoom = result.captures.find((capture) => capture.appearance === "photo-pan-19");
      const afterZoom = result.captures.find((capture) => capture.appearance === "photo-zoom-out");
      expect(beforeZoom).toBeTruthy();
      expect(afterZoom).toBeTruthy();
      const repacked = afterZoom.labels.some((label) => {
        const index = Number(label.text.slice(5));
        const previous = beforeZoom.labels.find((item) => item.text === label.text);
        const previousAnchor = beforeZoom.anchors[index];
        const nextAnchor = afterZoom.anchors[index];
        return previous && previousAnchor && nextAnchor
          && Math.hypot(
            (label.x - nextAnchor.x) - (previous.x - previousAnchor.x),
            (label.y - nextAnchor.y) - (previous.y - previousAnchor.y),
          ) > 3;
      });
      expect(repacked, "a zoom-out that crowds cached labels repacks at least one slot").toBe(true);
    }
    for (const capture of result.captures) {
      if (capture.png) {
        const path = test.info().outputPath(`${capture.appearance}-${width}x${height}.png`);
        await writeFile(path, Buffer.from(capture.png.split(",")[1], "base64"));
        await test.info().attach(`${capture.appearance}-${width}x${height}`, { path, contentType: "image/png" });
      }
      if ((width === 900 || width === 390) && capture.appearance.includes("-pan-")) for (const label of capture.labels) {
        if (width === 390 && !["Room 10", "Room 11"].includes(label.text)) continue;
        const last = previous.labels.find((item) => item.text === label.text);
        expect(last).toBeTruthy();
        const movement = Math.hypot(label.x - last.x, label.y - last.y);
        expect(movement, `${label.text} follows a small pan ${capture.appearance}`).toBeLessThan(3);
      }
      previous = capture;
      const names = capture.labels.map((label) => label.text);
      expect(names).toContain("Room 11");
      if (height > 44) expect(names).toContain("Room 10");
      if (expected !== null) expect(names).toHaveLength(expected);
      else expect(names.length).toBeLessThan(count);
      if (expected !== null) expect(capture.leaders.length).toBeGreaterThan(0);
      for (const leader of capture.leaders) {
        expect(leader.platesBefore, "all connectors paint before every text plate").toBe(0);
        expect(capture.anchors.some((anchor) => Math.hypot(leader.from.x - anchor.x, leader.from.y - anchor.y) < .1), "connector starts at a projected room center").toBe(true);
      }
      for (const [i, label] of capture.labels.entries()) {
        const a = label.plate;
        expect(a.x).toBeGreaterThanOrEqual(0);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(a.x + a.width).toBeLessThanOrEqual(width);
        expect(a.y + a.height).toBeLessThanOrEqual(height);
        const anchor = capture.anchors[Number(label.text.slice(5))];
        if (height < 160) {
          const limit = (["Room 10", "Room 11"].includes(label.text) ? 56 : 32) + (capture.appearance.includes("-pan-") ? 24 : 0);
          expect(Math.hypot(a.x + a.width / 2 - anchor.x, a.y + a.height / 2 - anchor.y), `${label.text} stays near its room in a shallow map`).toBeLessThanOrEqual(limit + .1);
        }
        const edge = {
          x: Math.max(a.x, Math.min(a.x + a.width, anchor.x)),
          y: Math.max(a.y, Math.min(a.y + a.height, anchor.y)),
        };
        if (Math.hypot(edge.x - anchor.x, edge.y - anchor.y) > .1) {
          const matching = capture.leaders.filter(({ from, to }) => Math.hypot(from.x - anchor.x, from.y - anchor.y) < .1
            && Math.hypot(to.x - edge.x, to.y - edge.y) < .1);
          expect(matching, `${label.text} connects to its own projected room center`).toHaveLength(1);
        }
        expect(label.x).toBeGreaterThan(a.x);
        expect(label.x).toBeLessThan(a.x + a.width);
        for (const other of capture.labels.slice(i + 1)) {
          const b = other.plate;
          const overlaps = a.x < b.x + b.width && a.x + a.width > b.x
            && a.y < b.y + b.height && a.y + a.height > b.y;
          expect(overlaps, `${label.text} and ${other.text} never overlap`).toBe(false);
        }
      }
    }
  });
}

test("room labels move continuously with small map pans", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/label-pan.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const positions = await page.evaluate(async () => {
    const { RendererController, createGalleryState } = await import("/label-pan.js");
    const base = { ...createGalleryState("ready"), optionalUiReady: true };
    const scene = base.resources.scene.value;
    const room = { id: "pan-room", roomId: "pan-room", name: "Pan room",
      center: [50, 50], boundary: [[40, 40], [60, 40], [60, 60], [40, 60]] };
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => {
      Object.assign(canvas.style, { position: "absolute", width: "700px", height: "500px" });
      document.body.append(canvas);
    });
    let layerStatus = "idle";
    const renderer = new RendererController(...canvases, {
      onModuleStatus: (module, status) => { if (module === "renderer-layers") layerStatus = status; },
    });
    const overlay = canvases[1];
    const original = CanvasRenderingContext2D.prototype.fillText;
    let latest = null;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      if (this.canvas === overlay && text === room.name) latest = { x, y };
      return original.call(this, text, x, y, ...rest);
    };
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    try {
      renderer.setState({ ...base, view: "top", appearance: "photo", labelsVisible: true,
        resources: { ...base.resources, scene: { status: "ready", problem: null,
          value: { ...scene, metadata: { ...scene.metadata, origin: [0, 0], span: [100, 100], rooms: [room] } } } } });
      for (let attempt = 0; attempt < 20 && layerStatus !== "ready" && layerStatus !== "failed"; attempt += 1) await frame();
      if (layerStatus === "ready") await frame();
      const samples = [];
      for (let step = 0; step < 60; step += 1) {
        renderer.panBy(0, 1);
        await frame();
        samples.push(latest && { ...latest });
      }
      return samples;
    } finally {
      CanvasRenderingContext2D.prototype.fillText = original;
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
    }
  });
  expect(positions.every(Boolean)).toBe(true);
  const steps = positions.slice(1).map((position, index) => Math.hypot(
    position.x - positions[index].x, position.y - positions[index].y,
  ));
  expect(Math.abs(positions.at(-1).y - positions[0].y)).toBeGreaterThan(20);
  expect(Math.max(...steps)).toBeLessThan(3);
});

test("room names wait for first-map admission, retain live/history comparison labels, and report failure", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { scheduleAfterMapAdmission } from "./frontend/map-studio-v4/map-admission-gate"; export { OverlayGeometry } from "./frontend/map-studio-v4/overlay-geometry";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/label-admission.js", route => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, WorkspaceStore, scheduleAfterMapAdmission, OverlayGeometry } = await import("/label-admission.js");
    const base = createGalleryState("ready");
    const room = { id: "label-room", roomId: "label-room", name: "Label room",
      center: [50, 50], boundary: [[40, 40], [60, 40], [60, 60], [40, 60]] };
    const stateFor = (patch = {}) => ({ ...base, ...patch,
      resources: { ...base.resources, scene: { ...base.resources.scene, value: {
        ...base.resources.scene.value, metadata: { ...base.resources.scene.value.metadata, rooms: [room] },
      } } },
    });
    const makeCanvases = () => Array.from({ length: 2 }, () => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas.style, { position: "absolute", width: "700px", height: "500px" });
      document.body.append(canvas);
      return canvas;
    });
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvases = makeCanvases(), overlay = canvases[1], statuses = [], names = [];
    let loads = 0, resolveLoad;
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas === overlay && text === room.name) names.push(text);
      return original.call(this, text, ...args);
    };
    const renderer = new RendererController(...canvases, {
      loadRendererLayers: () => { loads += 1; return new Promise(resolve => { resolveLoad = resolve; }); },
      onModuleStatus: (module, status) => { if (module === "renderer-layers") statuses.push(status); },
    });
    try {
      renderer.setState(stateFor({ optionalUiReady: false, labelsVisible: true, view: "top" }));
      await frame();
      const beforeAdmission = { loads, names: names.length, statuses: [...statuses] };
      renderer.setState(stateFor({ optionalUiReady: true, labelsVisible: true, view: "top" }));
      await frame();
      const whileLoading = { loads, names: names.length, statuses: [...statuses], mode: renderer.diagnostics().mode };
      resolveLoad({
        OverlayGeometry,
        drawMapMarkers() {},
        drawRoomNames(context, rooms, _palette, _bounds, _area, _selected, _positions, _previous) {
          for (const label of rooms) context.fillText(label.name, 80, 80);
          return { offsets: new Map(), retryWithoutHistory: false, unplaced: new Set() };
        },
      });
      await frame();
      const liveLabels = names.length;
      renderer.setState(stateFor({ optionalUiReady: true, labelsVisible: true, view: "top",
        dataMode: "history", comparisonActive: true }));
      await frame();
      const comparisonLabels = names.length;
      renderer.dispose();

      const failedCanvases = makeCanvases(), failedStatuses = [];
      const failed = new RendererController(...failedCanvases, {
        loadRendererLayers: async () => { throw new Error("injected-layer-load-failure"); },
        onModuleStatus: (module, status) => { if (module === "renderer-layers") failedStatuses.push(status); },
      });
      failed.setState(stateFor({ optionalUiReady: true, labelsVisible: true, view: "top" }));
      for (let attempt = 0; attempt < 20 && !failedStatuses.includes("failed"); attempt += 1) await frame();
      const failure = { statuses: failedStatuses, mode: failed.diagnostics().mode,
        mapPoints: failed.diagnostics().renderedPoints };
      failed.dispose();
      failedCanvases.forEach(canvas => canvas.remove());

      const lateCanvases = makeCanvases();
      let lateLoads = 0, lateFirstFrame = false, importAfterFirstFrame = false;
      const late = new RendererController(...lateCanvases, {
        loadRendererLayers: async () => {
          lateLoads += 1;
          importAfterFirstFrame = lateFirstFrame;
          return { OverlayGeometry, drawMapMarkers() {}, drawRoomNames: () => ({ offsets: new Map(), retryWithoutHistory: false, unplaced: new Set() }) };
        },
      });
      const noMap = stateFor({ optionalUiReady: true, labelsVisible: true, view: "top",
        map: { ...base.map, available: false } });
      noMap.resources.scene = { status: "idle", value: null, problem: null };
      late.setState(noMap);
      const store = new WorkspaceStore({ ...noMap, optionalUiReady: false });
      const unsubscribe = store.subscribe((state) => late.setState(state));
      const cancelAdmission = scheduleAfterMapAdmission(store, (state) => state.pageActive,
        () => store.replace({ ...store.value, optionalUiReady: true }), 2_000);
      await new Promise(resolve => window.setTimeout(resolve, 2_100));
      await frame();
      const noMapLoads = lateLoads;
      const fallbackReady = store.value.optionalUiReady;
      const lateState = stateFor({ optionalUiReady: true, labelsVisible: true, view: "top",
        map: { ...base.map, available: true } });
      store.replace({ ...store.value, map: lateState.map, resources: lateState.resources });
      requestAnimationFrame(() => { lateFirstFrame = true; });
      for (let attempt = 0; attempt < 20 && !lateLoads; attempt += 1) await frame();
      const lateAdmission = { fallbackReady, noMapLoads, lateLoads, importAfterFirstFrame };
      cancelAdmission();
      unsubscribe();
      late.dispose();
      lateCanvases.forEach(canvas => canvas.remove());
      return { beforeAdmission, whileLoading, statuses, liveLabels, comparisonLabels, failure, lateAdmission };
    } finally {
      renderer.dispose();
      canvases.forEach(canvas => canvas.remove());
      CanvasRenderingContext2D.prototype.fillText = original;
    }
  });
  expect(outcome.beforeAdmission).toEqual({ loads: 0, names: 0, statuses: [] });
  expect(outcome.whileLoading).toMatchObject({ loads: 1, names: 0, statuses: ["loading"], mode: expect.not.stringMatching(/^unavailable$/) });
  expect(outcome.liveLabels).toBeGreaterThan(0);
  expect(outcome.comparisonLabels).toBeGreaterThan(outcome.liveLabels);
  expect(outcome.statuses).toEqual(["loading", "ready"]);
  expect(outcome.failure.statuses).toEqual(["loading", "failed"]);
  expect(outcome.failure.mode).not.toBe("unavailable");
  expect(outcome.lateAdmission).toEqual({ fallbackReady: true, noMapLoads: 0, lateLoads: 1, importAfterFirstFrame: true });
});

const ROOM = { id: "room-den", name: "Den", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] };

test("room names go back to their rooms when Map options closes", async ({ page }) => {
  await paintOverlayOnCanvas(page);
  await page.addInitScript(() => {
    const { fillText, clearRect } = CanvasRenderingContext2D.prototype;
    const names = window.__names = {};
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      for (const name of Object.keys(names)) delete names[name];
      return clearRect.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      names[text] = [Math.round(x), Math.round(y)];
      return fillText.call(this, text, x, y, ...rest);
    };
  });
  await page.setViewportSize({ width: 880, height: 700 });
  await page.goto("/");
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged",
    scenePoint: { x: 50, y: 40, color: [185, 219, 224] }, sceneRooms: [ROOM] });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const at = () => page.evaluate(() => window.__names.Den?.join());
  await expect.poll(at).toBeTruthy();
  await page.waitForTimeout(500);
  const before = await at();
  const options = panel.getByRole("button", { name: "Map options", exact: true });
  await options.click();
  await expect.poll(at).not.toBe(before);
  await options.click();
  await expect.poll(at).toBe(before);
});
