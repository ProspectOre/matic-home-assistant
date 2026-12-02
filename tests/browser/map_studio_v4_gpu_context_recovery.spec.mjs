import { expect, test } from "@playwright/test";
import { loadRenderer } from "./map_studio_v4_renderer_fixture.mjs";

test("@safety held saved maps finish front uploads across status updates and GPU restoration", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const source = base.resources.scene.value;
    const saved = { ...source, source: "history", revision: 140,
      buffer: new ArrayBuffer(source.pointOffset + 1_000_000 * 8),
      total: 1_000_000, floorCount: 800_000, surfaceCount: 200_000 };
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => {
      Object.assign(canvas.style, { width: "700px", height: "500px" });
      document.body.append(canvas);
    });
    const renderer = new RendererController(...canvases);
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const history = { ...base, dataMode: "history", floor: { ...base.floor, readOnly: true },
      selection: { ...base.selection, floorId: "saved", historyId: "saved-one" },
      resources: { ...base.resources, scene: { status: "ready", value: saved, problem: null } } };
    const held = { ...history, dataMode: "live", coherence: "verifying", generation: history.generation + 1,
      selection: { ...history.selection, floorId: "current", historyId: null },
      resources: { ...history.resources, scene: { status: "loading", value: saved, problem: null } } };
    const materialize = async () => {
      for (let i = 0; i < 80; i += 1) {
        // Real status and catalog updates continue while the live read waits.
        renderer.setState({ ...held });
        await frame();
        if (renderer.diagnostics().renderedPoints === saved.total) return true;
      }
      return false;
    };
    try {
      renderer.setState(history);
      await frame();
      const earlyPoints = renderer.diagnostics().renderedPoints;
      const camera = renderer.camera;
      const initialComplete = await materialize();
      const afterInitial = renderer.camera;
      canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvases[0].dispatchEvent(new Event("webglcontextrestored"));
      await frame();
      const restoredEarlyPoints = renderer.diagnostics().renderedPoints;
      const restoredComplete = await materialize();
      const context = contexts.at(-1);
      return { earlyPoints, restoredEarlyPoints, initialComplete, restoredComplete,
        camera, afterInitial, afterRestore: renderer.camera, revision: renderer.diagnostics().sceneRevision,
        validDraws: context.calls.filter((call) => call.type === "draw").every((call) => call.valid) };
    } finally {
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
    }
  });
  expect(outcome.earlyPoints).toBeGreaterThan(0);
  expect(outcome.earlyPoints).toBeLessThan(1_000_000);
  expect(outcome.initialComplete).toBe(true);
  expect(outcome.restoredEarlyPoints).toBeGreaterThan(0);
  expect(outcome.restoredEarlyPoints).toBeLessThan(1_000_000);
  expect(outcome.restoredComplete).toBe(true);
  expect(outcome.afterInitial).toEqual(outcome.camera);
  expect(outcome.afterRestore).toEqual(outcome.camera);
  expect(outcome.revision).toBe(140);
  expect(outcome.validDraws).toBe(true);
});

test("@safety upload owner cancels on floor replacement and suspension, then restoration uploads only the latest frame", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (revision, fill) => {
      const source = base.resources.scene.value;
      const buffer = new ArrayBuffer(source.pointOffset + 1_000_000 * 8);
      new Uint8Array(buffer, source.pointOffset).fill(fill);
      return { ...source, buffer, total: 1_000_000, floorCount: 900_000, surfaceCount: 100_000, revision };
    };
    const sceneState = (scene, changes = {}) => ({
      ...base,
      ...changes,
      resources: { ...base.resources, ...changes.resources,
        scene: { status: "ready", value: scene, problem: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 240) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const writeCount = (context) => context.calls.filter((call) => call.type === "chunk" || call.type === "copy").length;
    renderer.setState(sceneState(makeScene(20, 20)));
    const context = contexts.at(-1);
    await waitFor(() => writeCount(context) > 0);
    const beforeFloorWrites = writeCount(context);
    const nextEntry = {
      ...base.resources.entry,
      selectedFloorOrdinal: 2,
      mapFloorOrdinal: 2,
      mapSessionKey: "b".repeat(64),
    };
    const nextScene = {
      ...makeScene(21, 21),
      metadata: { ...base.resources.scene.value.metadata, origin: [2, 1], span: [200, 150] },
    };
    renderer.setState(sceneState(nextScene, {
      generation: base.generation + 1,
      selection: { ...base.selection, floorId: "floor-2" },
      resources: { ...base.resources, entry: nextEntry },
    }));
    await waitFor(() => writeCount(context) > beforeFloorWrites);
    const floorChanged = renderer.diagnostics();
    const firstTargetWrites = writeCount(context);

    const suspendedState = sceneState(nextScene, {
      generation: base.generation + 2,
      pageActive: false,
      selection: { ...base.selection, floorId: "floor-2" },
      resources: { ...base.resources, entry: nextEntry },
    });
    renderer.setState(suspendedState);
    const writesAtSuspend = writeCount(context);
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const writesWhileSuspended = writeCount(context);
    renderer.setState({ ...suspendedState, pageActive: true });
    const resumeComplete = await waitFor(() => {
      const state = renderer.diagnostics();
      return state.sceneRevision === 21 && state.renderedPoints === 1_000_000;
    });
    const resumed = renderer.diagnostics();

    const currentContext = contexts.at(-1);
    const writesBeforeRevision22 = writeCount(currentContext);
    const beforeLossScene = makeScene(22, 22);
    renderer.setState(sceneState(beforeLossScene, {
      generation: base.generation + 3,
      selection: { ...base.selection, floorId: "floor-2" },
      resources: { ...base.resources, entry: nextEntry },
    }));
    await waitFor(() => writeCount(currentContext) > writesBeforeRevision22);
    const writesBeforeLoss = writeCount(currentContext);
    canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    const lostContext = contexts.at(-1);
    const latestScene = makeScene(23, 23);
    renderer.setState(sceneState(latestScene, {
      generation: base.generation + 4,
      selection: { ...base.selection, floorId: "floor-2" },
      resources: { ...base.resources, entry: nextEntry },
    }));
    const fallbackModeAfterLoss = renderer.diagnostics().mode;
    canvases[0].dispatchEvent(new Event("webglcontextrestored"));
    const restoredComplete = await waitFor(() => {
      const state = renderer.diagnostics();
      return state.sceneRevision === 23 && state.renderedPoints === 1_000_000;
    });
    const restored = renderer.diagnostics();
    const restoredContext = contexts.at(-1);
    const restoredContexts = contexts.length;
    const staleAfterLoss = writeCount(currentContext) - writesBeforeLoss;

    const disposableCanvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    disposableCanvases.forEach((canvas) => document.body.append(canvas));
    const disposable = new RendererController(...disposableCanvases);
    disposable.setState(sceneState(makeScene(24, 24), {
      generation: base.generation + 5,
      selection: { ...base.selection, floorId: "floor-2" },
      resources: { ...base.resources, entry: nextEntry },
    }));
    const disposalContext = contexts.at(-1);
    await waitFor(() => writeCount(disposalContext) > 0);
    const writesAtDispose = writeCount(disposalContext);
    disposable.dispose();
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const writesAfterDispose = writeCount(disposalContext);
    disposableCanvases.forEach((canvas) => canvas.remove());
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return {
      beforeFloorWrites,
      firstTargetWrites,
      floorChangedRevision: floorChanged.sceneRevision,
      floorChangedRendered: floorChanged.renderedPoints,
      writesAtSuspend,
      writesWhileSuspended,
      resumedRevision: resumed.sceneRevision,
      resumedPoints: resumed.renderedPoints,
      resumeComplete,
      staleAfterLoss,
      fallbackModeAfterLoss,
      restoredRevision: restored.sceneRevision,
      restoredPoints: restored.renderedPoints,
      restoredComplete,
      expectedPoints: latestScene.total,
      restoredContexts,
      restoredContextChunkBuffers: restoredContext.calls
        .filter((call) => call.type === "chunk" || call.type === "copy").map((call) => call.buffer),
      writesBeforeLoss,
      lostContextWrites: writeCount(lostContext),
      writesAtDispose,
      writesAfterDispose,
    };
  });

  expect(outcome.firstTargetWrites).toBeGreaterThan(outcome.beforeFloorWrites);
  expect(outcome.floorChangedRevision).toBe(21);
  expect(outcome.floorChangedRendered).toBeGreaterThan(0);
  expect(outcome.floorChangedRendered).toBeLessThan(outcome.expectedPoints);
  expect(outcome.writesWhileSuspended).toBe(outcome.writesAtSuspend);
  expect(outcome.resumedRevision).toBe(21);
  expect(outcome.resumeComplete).toBe(true);
  expect(outcome.resumedPoints).toBe(outcome.expectedPoints);
  expect(outcome.staleAfterLoss).toBe(0);
  expect(outcome.lostContextWrites).toBe(outcome.writesBeforeLoss);
  expect(outcome.fallbackModeAfterLoss).toBe("canvas2d");
  expect(outcome.restoredRevision).toBe(23);
  expect(outcome.restoredComplete).toBe(true);
  expect(outcome.restoredPoints).toBe(outcome.expectedPoints);
  expect(outcome.restoredContexts).toBe(2);
  expect(outcome.restoredContextChunkBuffers.length).toBeGreaterThan(0);
  expect(outcome.writesAfterDispose).toBe(outcome.writesAtDispose);
});

test("@safety context loss during compatible staging falls back to the latest admitted scene", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const total = 100_000;
    const pointOffset = 64;
    const makeScene = (revision, previous = null) => {
      const buffer = previous ? previous.buffer.slice(0) : new ArrayBuffer(pointOffset + total * 8);
      const points = new DataView(buffer, pointOffset);
      if (!previous) {
        for (let index = 0; index < total; index += 1) {
          const offset = index * 8;
          points.setUint16(offset, 65_000, true);
          points.setUint16(offset + 2, 65_000, true);
          points.setUint8(offset + 5, 255);
        }
        points.setUint16(0, 100, true);
        points.setUint16(2, 100, true);
      } else {
        points.setUint16(0, 500, true);
        points.setUint16(2, 500, true);
        points.setUint8(5, 0);
        points.setUint8(6, 255);
      }
      return {
        ...base.resources.scene.value,
        buffer,
        pointOffset,
        floorCount: 90_000,
        surfaceCount: 10_000,
        total,
        revision,
        metadata: {
          ...base.resources.scene.value.metadata,
          metersPerCell: 0.05,
          origin: [0, 0],
          span: [1_000, 1_000],
          sampleStep: previous ? 3 : 1,
          rooms: previous ? [{
            id: "new-room", name: "Current scene room",
            boundary: [[10, 10], [20, 10], [20, 20], [10, 20]], center: [15, 15],
          }] : [{
            id: "old-room", name: "Prior scene room",
            boundary: [[30, 30], [40, 30], [40, 40], [30, 40]], center: [35, 35],
          }],
        },
        source: "live",
        ...(previous ? { deltaHint: { baseRevision: previous.revision, blockBytes: 65_536, dirtyBlocks: [0] } } : {}),
      };
    };
    const stateFor = (scene) => ({
      ...base,
      view: "top",
      appearance: "photo",
      labelsVisible: false,
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null },
        pose: { ...base.resources.pose, value: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => {
      Object.assign(canvas.style, { width: "300px", height: "150px" });
      document.body.append(canvas);
    });
    const renderer = new RendererController(...canvases);
    const context = contexts.at(-1);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 120) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const previous = makeScene(40);
    renderer.setState(stateFor(previous));
    const previousComplete = await waitFor(() => renderer.diagnostics().sceneRevision === 40
      && renderer.diagnostics().renderedPoints === total);
    const successor = makeScene(41, previous);
    renderer.setState(stateFor(successor));
    const stagingStarted = await waitFor(() => context.calls.some((call) => call.type === "copy"));
    const publishedBeforeLoss = renderer.diagnostics().sceneRevision;
    canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    const fallbackComplete = await waitFor(() => renderer.diagnostics().mode === "canvas2d"
      && renderer.diagnostics().renderedPoints === 50_000);
    await nextFrame();
    const context2d = canvases[1].getContext("2d");
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const pixelsAt = point => {
      const screen = renderer.mapToScreen(point);
      return context2d.getImageData(Math.floor(screen.x * ratio) - 1,
        Math.floor(screen.y * ratio) - 1, 3, 3).data;
    };
    const pixel = pixelsAt({ x: 25, y: 25 });
    const obsoletePixel = pixelsAt({ x: 5, y: 5 });
    const diagnostics = renderer.diagnostics();
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return {
      previousComplete,
      stagingStarted,
      publishedBeforeLoss,
      fallbackComplete,
      mode: diagnostics.mode,
      sceneRevision: diagnostics.sceneRevision,
      sourcePoints: diagnostics.sourcePoints,
      renderedPoints: diagnostics.renderedPoints,
      currentGreen: pixel.some((value, index) => index % 4 === 1 && value > 240),
      currentRed: pixel.some((value, index) => index % 4 === 0 && value > 10),
      obsoleteRed: Array.from({ length: obsoletePixel.length / 4 }, (_, index) => index * 4)
        .some((offset) => obsoletePixel[offset] > 100 && obsoletePixel[offset + 1] < 50
          && obsoletePixel[offset + 2] < 50 && obsoletePixel[offset + 3] > 0),
    };
  });

  expect(outcome.previousComplete).toBe(true);
  expect(outcome.stagingStarted).toBe(true);
  expect(outcome.publishedBeforeLoss).toBe(40);
  expect(outcome.fallbackComplete).toBe(true);
  expect(outcome.mode).toBe("canvas2d");
  expect(outcome.sceneRevision).toBe(41);
  expect(outcome.sourcePoints).toBe(100_000);
  expect(outcome.renderedPoints).toBe(50_000);
  expect(outcome.currentGreen).toBe(true);
  expect(outcome.currentRed).toBe(false);
  expect(outcome.obsoleteRed).toBe(false);
});

test("@safety hidden context restoration stays idle then uploads the same admitted scene on resume", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const source = base.resources.scene.value;
    const total = 4_096;
    const buffer = new ArrayBuffer(source.pointOffset + total * 8);
    const pointBytes = new Uint8Array(buffer, source.pointOffset);
    pointBytes.fill(0x3d);
    const scene = {
      ...source,
      buffer,
      floorCount: total,
      surfaceCount: 0,
      total,
      revision: 52,
      source: "live",
    };
    const stateFor = (pageActive) => ({
      ...base,
      pageActive,
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const waitFor = async (predicate, attempts = 120) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return predicate();
    };
    renderer.setState(stateFor(true));
    const initialContext = contexts.at(-1);
    const initialComplete = await waitFor(() => renderer.diagnostics().sceneRevision === scene.revision
      && renderer.diagnostics().renderedPoints === total);

    renderer.setState(stateFor(false));
    canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvases[0].dispatchEvent(new Event("webglcontextrestored"));
    const restoredContext = contexts.at(-1);
    const hiddenFrame = renderer.diagnostics();
    const hiddenUploadCalls = restoredContext.calls.filter((call) => call.type === "chunk" || call.type === "copy").length;

    renderer.setState(stateFor(true));
    const resumeComplete = await waitFor(() => renderer.diagnostics().sceneRevision === scene.revision
      && renderer.diagnostics().renderedPoints === total);
    const front = [...restoredContext.vertexArrayBuffers.values()][0];
    const actual = restoredContext.buffers.get(front?.id);
    const expected = new Uint8Array(scene.buffer, scene.pointOffset, scene.total * 8);
    const exactRestoredBytes = Boolean(actual && actual.length === expected.length
      && actual.every((value, index) => value === expected[index]));
    const restoredUploadCalls = restoredContext.calls.filter((call) => call.type === "chunk" || call.type === "copy").length;
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return {
      initialComplete,
      initialContextCount: initialContext.calls.filter((call) => call.type === "chunk").length,
      restoredContextCount: contexts.length,
      hiddenRevision: hiddenFrame.sceneRevision,
      hiddenRenderedPoints: hiddenFrame.renderedPoints,
      hiddenUploadCalls,
      resumeComplete,
      restoredUploadCalls,
      exactRestoredBytes,
    };
  });

  expect(outcome.initialComplete).toBe(true);
  expect(outcome.initialContextCount).toBeGreaterThan(0);
  expect(outcome.restoredContextCount).toBe(2);
  expect(outcome.hiddenRevision).toBe(52);
  expect(outcome.hiddenRenderedPoints).toBe(0);
  expect(outcome.hiddenUploadCalls).toBe(0);
  expect(outcome.resumeComplete).toBe(true);
  expect(outcome.restoredUploadCalls).toBeGreaterThan(0);
  expect(outcome.exactRestoredBytes).toBe(true);
});

test("@safety WebGL allocation and subdata errors fall back to the latest admitted scene", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (revision, total = 4096, previous = null, dirtyBlocks = []) => {
      const source = base.resources.scene.value;
      const buffer = new ArrayBuffer(source.pointOffset + total * 8);
      const points = new Uint8Array(buffer, source.pointOffset);
      if (previous) points.set(new Uint8Array(previous.buffer, previous.pointOffset, total * 8));
      else points.fill(revision);
      for (const block of dirtyBlocks) {
        const start = block * 65_536;
        points.fill(revision, start, Math.min(points.length, start + 65_536));
      }
      return {
        ...source,
        buffer,
        total,
        floorCount: total,
        surfaceCount: 0,
        revision,
        ...(previous ? { deltaHint: {
          baseRevision: previous.revision,
          blockBytes: 65_536,
          dirtyBlocks,
        } } : {}),
      };
    };
    const stateFor = (scene) => ({
      ...base,
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 120) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };

    const nullCanvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    nullCanvases.forEach((canvas) => document.body.append(canvas));
    const nullRenderer = new RendererController(...nullCanvases);
    nullRenderer.setState(stateFor(makeScene(29)));
    const nullContext = contexts.at(-1);
    await waitFor(() => nullRenderer.diagnostics().sceneRevision === 29
      && nullRenderer.diagnostics().renderedPoints === 4096);
    nullContext.failNextCreateBuffer = true;
    nullRenderer.setState(stateFor(makeScene(30)));
    const nullFallback = await waitFor(() => nullRenderer.diagnostics().mode === "canvas2d");
    const nullResult = nullRenderer.diagnostics();
    nullRenderer.dispose();
    nullCanvases.forEach((canvas) => canvas.remove());

    const allocationCanvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    allocationCanvases.forEach((canvas) => document.body.append(canvas));
    const allocationRenderer = new RendererController(...allocationCanvases);
    allocationRenderer.setState(stateFor(makeScene(30)));
    const allocationContext = contexts.at(-1);
    await waitFor(() => allocationRenderer.diagnostics().sceneRevision === 30
      && allocationRenderer.diagnostics().renderedPoints === 4096);
    allocationContext.failNextAllocation = true;
    allocationRenderer.setState(stateFor(makeScene(31)));
    const allocationFallback = await waitFor(() => allocationRenderer.diagnostics().mode === "canvas2d");
    const allocationResult = allocationRenderer.diagnostics();
    const allocationCalls = allocationContext.calls.length;
    allocationRenderer.dispose();
    allocationCanvases.forEach((canvas) => canvas.remove());

    const subdataCanvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    subdataCanvases.forEach((canvas) => document.body.append(canvas));
    const subdataRenderer = new RendererController(...subdataCanvases);
    const subdataScene = makeScene(40, 100_000);
    subdataRenderer.setState(stateFor(subdataScene));
    const subdataContext = contexts.at(-1);
    await waitFor(() => subdataRenderer.diagnostics().sceneRevision === 40
      && subdataRenderer.diagnostics().renderedPoints === subdataScene.total);
    subdataContext.failNextSubData = true;
    const dirtyScene = makeScene(41, subdataScene.total, subdataScene, [0]);
    subdataRenderer.setState(stateFor(dirtyScene));
    const subdataFallback = await waitFor(() => subdataRenderer.diagnostics().mode === "canvas2d"
      && subdataRenderer.diagnostics().sceneRevision === dirtyScene.revision);
    const subdataResult = subdataRenderer.diagnostics();
    const dirtyBlockErrors = subdataContext.calls.filter((call) => call.type === "chunk-error");
    const callsAtFallback = subdataContext.calls.length;
    await nextFrame();
    await nextFrame();
    const callsAfterFallback = subdataContext.calls.length;
    subdataRenderer.dispose();
    subdataCanvases.forEach((canvas) => canvas.remove());
    return {
      nullFallback,
      nullMode: nullResult.mode,
      nullRevision: nullResult.sceneRevision,
      allocationFallback,
      allocationMode: allocationResult.mode,
      allocationRevision: allocationResult.sceneRevision,
      allocationCalls,
      subdataFallback,
      subdataMode: subdataResult.mode,
      subdataRevision: subdataResult.sceneRevision,
      dirtyBlockErrors,
      subdataCallsAtFallback: callsAtFallback,
      subdataCallsAfterFallback: callsAfterFallback,
    };
  });

  expect(outcome.nullFallback).toBe(true);
  expect(outcome.nullMode).toBe("canvas2d");
  expect(outcome.nullRevision).toBe(30);
  expect(outcome.allocationFallback).toBe(true);
  expect(outcome.allocationMode).toBe("canvas2d");
  expect(outcome.allocationRevision).toBe(31);
  expect(outcome.subdataFallback).toBe(true);
  expect(outcome.subdataMode).toBe("canvas2d");
  expect(outcome.subdataRevision).toBe(41);
  expect(outcome.dirtyBlockErrors).toHaveLength(1);
  expect(outcome.dirtyBlockErrors[0]).toMatchObject({ offset: 0, bytes: 65_536 });
  expect(outcome.subdataCallsAfterFallback).toBe(outcome.subdataCallsAtFallback);
});
