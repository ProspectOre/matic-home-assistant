import { expect, test } from "@playwright/test";
import { loadRenderer } from "./map_studio_v4_renderer_fixture.mjs";

test("@safety WebGL uploads use bounded aligned chunks and compatible scenes publish atomically", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (total, revision, previous = null, dirtyBlocks = []) => {
      const pointOffset = 64;
      const buffer = new ArrayBuffer(pointOffset + total * 8);
      const points = new Uint8Array(buffer, pointOffset);
      if (previous) points.set(new Uint8Array(previous.buffer, previous.pointOffset, total * 8));
      else points.fill(revision);
      for (const block of dirtyBlocks) {
        const start = block * 65_536;
        points.fill(revision, start, Math.min(points.length, start + 65_536));
      }
      return {
        ...base.resources.scene.value,
        buffer,
        pointOffset,
        floorCount: Math.floor(total * 0.8),
        surfaceCount: total - Math.floor(total * 0.8),
        total,
        revision,
        metadata: {
          ...base.resources.scene.value.metadata,
          metersPerCell: 0.05,
          origin: [0, 0],
          span: [180, 140],
          rooms: base.resources.scene.value.metadata.rooms,
        },
        source: "live",
        ...(previous ? { deltaHint: { baseRevision: previous.revision, blockBytes: 65_536, dirtyBlocks } } : {}),
      };
    };
    const setScene = (state, scene, generation = state.generation) => ({
      ...state,
      generation,
      resources: { ...state.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const sceneCanvas = document.createElement("canvas");
    const overlayCanvas = document.createElement("canvas");
    for (const canvas of [sceneCanvas, overlayCanvas]) {
      Object.assign(canvas.style, { width: "700px", height: "500px" });
      document.body.append(canvas);
    }
    const renderer = new RendererController(sceneCanvas, overlayCanvas);
    const large = makeScene(1_000_000, 8);
    renderer.setState(setScene(base, large));
    const firstContext = contexts.at(-1);
    const waitFor = async (predicate, attempts = 240) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return predicate();
    };
    const initialComplete = await waitFor(() => {
      const state = renderer.diagnostics();
      return state.sceneRevision === 8 && state.renderedPoints === large.total;
    });
    const firstBuffer = firstContext.calls.find((call) => call.type === "chunk")?.buffer;
    const scene9 = makeScene(1_000_000, 9, large, [0, 8, 20]);
    const scene10 = makeScene(1_000_000, 10, scene9, [0, 50]);
    const scene11 = makeScene(1_000_000, 11, scene10, [8, 100]);
    renderer.setState(setScene(base, scene9));
    const firstPatchSubmitted = await waitFor(() => firstContext.calls.some((call) =>
      call.type === "chunk" && call.offset === 0 && call.buffer !== firstBuffer));
    const oldSceneBeforePublish = renderer.diagnostics().sceneRevision;
    renderer.setState(setScene(base, scene10));
    renderer.setState(setScene(base, scene11));
    const finalComplete = await waitFor(() => {
      const state = renderer.diagnostics();
      return state.sceneRevision === 11 && state.renderedPoints === scene11.total;
    });
    const targetBuffer = [...firstContext.vertexArrayBuffers.values()][0];
    const actual = firstContext.buffers.get(targetBuffer?.id);
    const expected = new Uint8Array(scene11.buffer, scene11.pointOffset, scene11.total * 8);
    const exactLatestBytes = Boolean(actual && actual.length === expected.length
      && actual.every((value, index) => value === expected[index]));
    const uploadCalls = firstContext.calls.filter((call) => call.type === "chunk" || call.type === "copy");
    const bytesByFrame = new Map();
    for (const call of uploadCalls) bytesByFrame.set(call.frame, (bytesByFrame.get(call.frame) ?? 0) + call.bytes);
    const allocations = firstContext.calls.filter((call) => call.type === "allocate");
    const invalidDraws = firstContext.calls.filter((call) => call.type === "draw" && !call.valid).length;
    const liveBuffers = firstContext.liveBufferCount;
    const completedScene = renderer.diagnostics().sceneRevision;
    renderer.dispose();
    sceneCanvas.remove();
    overlayCanvas.remove();
    return {
      initialComplete,
      firstPatchSubmitted,
      oldSceneBeforePublish,
      finalComplete,
      completedScene,
      exactLatestBytes,
      allocations,
      uploadCalls,
      bytesByFrame: [...bytesByFrame.values()],
      invalidDraws,
      liveBuffers,
      firstBuffer,
    };
  });

  expect(outcome.initialComplete).toBe(true);
  expect(outcome.firstPatchSubmitted).toBe(true);
  expect(outcome.oldSceneBeforePublish).toBe(8);
  expect(outcome.finalComplete).toBe(true);
  expect(outcome.completedScene).toBe(11);
  expect(outcome.exactLatestBytes).toBe(true);
  expect(outcome.allocations.filter((allocation) => allocation.bytes > 512 * 1024)).toHaveLength(2);
  expect(outcome.uploadCalls.every((call) => call.bytes <= 512 * 1024 && call.bytes % 8 === 0)).toBe(true);
  expect(outcome.bytesByFrame.every((bytes) => bytes <= 512 * 1024)).toBe(true);
  expect(outcome.invalidDraws).toBe(0);
  expect(outcome.liveBuffers).toBeLessThanOrEqual(2);
});

test("@safety dirty GPU blocks upload in deterministic ascending order", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (revision, previous = null, dirtyBlocks = []) => {
      const pointOffset = 64;
      const total = 100_000;
      const buffer = new ArrayBuffer(pointOffset + total * 8);
      const points = new Uint8Array(buffer, pointOffset);
      if (previous) points.set(new Uint8Array(previous.buffer, previous.pointOffset, total * 8));
      else points.fill(revision);
      for (const block of dirtyBlocks) {
        const start = block * 65_536;
        points.fill(revision, start, Math.min(points.length, start + 65_536));
      }
      return {
        ...base.resources.scene.value,
        buffer,
        pointOffset,
        total,
        floorCount: 80_000,
        surfaceCount: 20_000,
        revision,
        source: "live",
        ...(previous ? { deltaHint: {
          baseRevision: previous.revision,
          blockBytes: 65_536,
          dirtyBlocks,
        } } : {}),
      };
    };
    const setScene = (scene) => ({
      ...base,
      resources: {
        ...base.resources,
        scene: { status: "ready", value: scene, problem: null },
      },
    });
    const canvases = [document.createElement("canvas"), document.createElement("canvas")];
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const initial = makeScene(1);
    renderer.setState(setScene(initial));
    const context = contexts.at(-1);
    const waitFor = async (predicate, attempts = 120) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return predicate();
    };
    try {
      const initialComplete = await waitFor(() => {
        const state = renderer.diagnostics();
        return state.sceneRevision === 1 && state.renderedPoints === initial.total;
      });
      const callStart = context.calls.length;
      const updated = makeScene(2, initial, [1, 3, 5, 9]);
      renderer.setState(setScene(updated));
      const updateComplete = await waitFor(() => {
        const state = renderer.diagnostics();
        return state.sceneRevision === 2 && state.renderedPoints === updated.total;
      });
      const dirtyOffsets = context.calls.slice(callStart)
        .filter((call) => call.type === "chunk" && call.bytes === 65_536)
        .map((call) => call.offset);
      return { initialComplete, updateComplete, dirtyOffsets };
    } finally {
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
    }
  });

  expect(outcome.initialComplete).toBe(true);
  expect(outcome.updateComplete).toBe(true);
  expect(outcome.dirtyOffsets).toEqual([65_536, 196_608, 327_680, 589_824]);
});

test("@safety a successor to an incomplete initial upload starts a full back buffer", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (revision, previous = null) => {
      const source = base.resources.scene.value;
      const buffer = new ArrayBuffer(source.pointOffset + 1_000_000 * 8);
      const points = new Uint8Array(buffer, source.pointOffset);
      if (previous) {
        points.set(new Uint8Array(previous.buffer, previous.pointOffset, points.length));
        points.fill(revision, 0, 65_536);
      } else {
        points.fill(revision);
      }
      return {
        ...source,
        buffer,
        total: 1_000_000,
        floorCount: 800_000,
        surfaceCount: 200_000,
        revision,
        ...(previous ? { deltaHint: { baseRevision: previous.revision, blockBytes: 65_536, dirtyBlocks: [0] } } : {}),
      };
    };
    const stateFor = (scene) => ({
      ...base,
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const initial = makeScene(50);
    renderer.setState(stateFor(initial));
    const context = contexts.at(-1);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 240) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const firstChunk = await waitFor(() => context.calls.some((call) => call.type === "chunk"));
    const initialBuffer = context.calls.find((call) => call.type === "chunk")?.buffer;
    const successor = makeScene(51, initial);
    renderer.setState(stateFor(successor));
    const backBufferStarted = await waitFor(() => context.calls.some((call) =>
      call.type === "chunk" && call.buffer !== initialBuffer));
    const oldRevisionWhileBackUploads = renderer.diagnostics().sceneRevision;
    const complete = await waitFor(() => {
      const state = renderer.diagnostics();
      return state.sceneRevision === successor.revision && state.renderedPoints === successor.total;
    });
    const front = [...context.vertexArrayBuffers.values()][0];
    const actual = context.buffers.get(front?.id);
    const expected = new Uint8Array(successor.buffer, successor.pointOffset, successor.total * 8);
    const exact = Boolean(actual && actual.length === expected.length
      && actual.every((value, index) => value === expected[index]));
    const allocations = context.calls.filter((call) => call.type === "allocate");
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return { firstChunk, backBufferStarted, oldRevisionWhileBackUploads, complete, exact, allocations };
  });

  expect(outcome.firstChunk).toBe(true);
  expect(outcome.backBufferStarted).toBe(true);
  expect(outcome.oldRevisionWhileBackUploads).toBe(50);
  expect(outcome.complete).toBe(true);
  expect(outcome.exact).toBe(true);
  expect(outcome.allocations.filter((allocation) => allocation.bytes > 512 * 1024)).toHaveLength(2);
});

for (const interaction of ["existing camera", "pan during upload", "Fit during upload"]) {
  test(`@safety a changed-layout live scene keeps the complete published map until replacement upload finishes (${interaction})`, async ({ page }) => {
    await loadRenderer(page);
    const outcome = await page.evaluate(async (interaction) => {
      const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
      const base = createGalleryState("ready");
      const source = base.resources.scene.value;
      const makeScene = (revision, total, span) => {
        const buffer = new ArrayBuffer(source.pointOffset + total * 8);
        const points = new DataView(buffer, source.pointOffset);
        for (let index = 0; index < total; index += 1) {
          const offset = index * 8;
          points.setUint16(offset, index % span[0], true);
          points.setUint16(offset + 2, Math.floor(index / span[0]) % span[1], true);
          points.setUint8(offset + 4, revision);
          points.setUint8(offset + 5, revision);
          points.setUint8(offset + 6, revision);
          points.setUint8(offset + 7, revision);
        }
        return { ...source, buffer, total, floorCount: total - 200_000,
          surfaceCount: 200_000, revision, metadata: { ...source.metadata, span } };
      };
      const stateFor = (scene) => ({ ...base,
        resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } } });
      const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
      canvases.forEach((canvas) => {
        Object.assign(canvas.style, { width: "700px", height: "500px" });
        document.body.append(canvas);
      });
      const renderer = new RendererController(...canvases);
      const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const initial = makeScene(80, 1_000_000, [90, 80]);
      const successor = makeScene(81, 1_100_000, [100, 90]);
      const waitFor = async (predicate) => {
        for (let attempt = 0; attempt < 240; attempt += 1) {
          if (predicate()) return true;
          await nextFrame();
        }
        return predicate();
      };
      try {
        renderer.setState(stateFor(initial));
        const initialComplete = await waitFor(() => renderer.diagnostics().renderedPoints === initial.total);
        await nextFrame();
        await nextFrame();
        if (interaction !== "pan during upload") {
          renderer.zoomAt(2);
          renderer.panBy(24, -16);
        }
        renderer.setState(stateFor(successor));
        if (interaction === "pan during upload") {
          renderer.zoomAt(2);
          renderer.panBy(24, -16);
        } else if (interaction === "Fit during upload") renderer.fit();
        const before = renderer.camera;
        const immediate = renderer.diagnostics();
        const intermediate = [];
        const context = contexts.at(-1);
        for (let attempt = 0; attempt < 240; attempt += 1) {
          const diagnostics = renderer.diagnostics();
          if (diagnostics.sceneRevision === successor.revision && diagnostics.renderedPoints === successor.total) break;
          intermediate.push({ revision: diagnostics.sceneRevision,
            rendered: diagnostics.renderedPoints,
            camera: renderer.camera });
          await nextFrame();
        }
        const final = renderer.diagnostics();
        const front = [...context.vertexArrayBuffers.values()][0];
        const actual = context.buffers.get(front?.id);
        const expected = new Uint8Array(successor.buffer, successor.pointOffset, successor.total * 8);
        return { initialComplete, immediate, before, intermediate, final, finalCamera: renderer.camera,
          centerShift: 5 * source.metadata.metersPerCell,
          exact: Boolean(actual && actual.length === expected.length && actual.every((value, index) => value === expected[index])),
          validDraws: context.calls.filter((call) => call.type === "draw").every((call) => call.valid),
          copies: context.calls.filter((call) => call.type === "copy").length,
          buffers: context.liveBufferCount };
      } finally {
        renderer.dispose();
        canvases.forEach((canvas) => canvas.remove());
      }
    }, interaction);
    expect(outcome.initialComplete).toBe(true);
    expect(outcome.immediate.sceneRevision).toBe(80);
    expect(outcome.immediate.renderedPoints).toBe(1_000_000);
    expect(outcome.intermediate.length).toBeGreaterThan(1);
    for (const frame of outcome.intermediate) {
      expect(frame.revision).toBe(80);
      expect(frame.rendered).toBe(1_000_000);
      expect(frame.camera).toEqual(outcome.before);
    }
    expect(outcome.final.sceneRevision).toBe(81);
    expect(outcome.final.renderedPoints).toBe(1_100_000);
    if (interaction === "Fit during upload") {
      expect(outcome.final.fitActive).toBe(true);
      expect(outcome.finalCamera.distance).toBeCloseTo(outcome.final.fitDistance, 5);
      expect(outcome.finalCamera.targetX).toBeCloseTo(0, 5);
      expect(outcome.finalCamera.targetZ).toBeCloseTo(0, 5);
    } else {
      expect(outcome.finalCamera.distance).toBeCloseTo(outcome.before.distance, 5);
      expect(outcome.finalCamera.targetX).toBeCloseTo(outcome.before.targetX + outcome.centerShift, 5);
      expect(outcome.finalCamera.targetZ).toBeCloseTo(outcome.before.targetZ - outcome.centerShift, 5);
    }
    expect(outcome.exact).toBe(true);
    expect(outcome.validDraws).toBe(true);
    expect(outcome.copies).toBe(0);
    expect(outcome.buffers).toBe(2);
  });
}

for (const cadence of [1, 8]) test(`@safety changed-layout updates every ${cadence} frames make publication progress and settle latest`, async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async (cadence) => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const source = base.resources.scene.value;
    const makeScene = (revision) => {
      const total = 1_000_000 + (revision - 90) * 1000;
      const buffer = new ArrayBuffer(source.pointOffset + total * 8);
      new Uint8Array(buffer, source.pointOffset).fill(revision);
      return { ...source, buffer, revision, total, floorCount: total - 200_000,
        surfaceCount: 200_000 };
    };
    const stateFor = (scene) => ({ ...base, quality: "maximum",
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } } });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate) => {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    try {
      const initial = makeScene(90);
      renderer.setState(stateFor(initial));
      const initialComplete = await waitFor(() => renderer.diagnostics().renderedPoints === initial.total);
      const frames = [];
      let latest = initial;
      for (let revision = 91; revision <= 100; revision += 1) {
        latest = makeScene(revision);
        renderer.setState(stateFor(latest));
        for (let tick = 0; tick < cadence; tick += 1) await nextFrame();
        frames.push(renderer.diagnostics());
      }
      const latestComplete = await waitFor(() => renderer.diagnostics().sceneRevision === latest.revision
        && renderer.diagnostics().renderedPoints === latest.total);
      const context = contexts.at(-1);
      const front = [...context.vertexArrayBuffers.values()][0];
      const actual = context.buffers.get(front?.id);
      const expected = new Uint8Array(latest.buffer, latest.pointOffset, latest.total * 8);
      return { initialComplete, latestComplete, settled: renderer.diagnostics(), frames, buffers: context.liveBufferCount,
        exact: Boolean(actual && actual.length === expected.length && actual.every((value, index) => value === expected[index])),
        validDraws: context.calls.filter((call) => call.type === "draw").every((call) => call.valid) };
    } finally {
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
    }
  }, cadence);
  expect(outcome.initialComplete).toBe(true);
  for (const frame of outcome.frames) {
    expect(frame.sceneRevision).toBeGreaterThanOrEqual(90);
    expect(frame.renderedPoints).toBe(1_000_000 + (frame.sceneRevision - 90) * 1000);
  }
  if (cadence === 1) expect(outcome.frames.every((frame) => frame.sceneRevision === 90)).toBe(true);
  else expect(new Set(outcome.frames.map((frame) => frame.sceneRevision)).size).toBeGreaterThan(2);
  expect(outcome.latestComplete, JSON.stringify(outcome.settled)).toBe(true);
  expect(outcome.exact).toBe(true);
  expect(outcome.validDraws).toBe(true);
  expect(outcome.buffers).toBe(2);
});

test("@safety point-layout changes retain the old front while a bounded full upload stages", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const makeScene = (revision, total) => {
      const source = base.resources.scene.value;
      const buffer = new ArrayBuffer(source.pointOffset + total * 8);
      new Uint8Array(buffer, source.pointOffset).fill(revision);
      return { ...source, buffer, total, floorCount: total, surfaceCount: 0, revision };
    };
    const stateFor = (scene) => ({
      ...base,
      resources: { ...base.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    const renderer = new RendererController(...canvases);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 120) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const initial = makeScene(60, 100_000);
    renderer.setState(stateFor(initial));
    const context = contexts.at(-1);
    const initialComplete = await waitFor(() => renderer.diagnostics().sceneRevision === 60
      && renderer.diagnostics().renderedPoints === initial.total);
    const replacement = makeScene(61, 120_000);
    const beforeWrites = context.calls.filter((call) => call.type === "chunk").length;
    renderer.setState(stateFor(replacement));
    const firstReplacementWrite = await waitFor(() =>
      context.calls.filter((call) => call.type === "chunk").length > beforeWrites);
    const replacementPartial = renderer.diagnostics();
    const complete = await waitFor(() => renderer.diagnostics().sceneRevision === 61
      && renderer.diagnostics().renderedPoints === replacement.total);
    const copies = context.calls.filter((call) => call.type === "copy").length;
    const liveBuffers = context.liveBufferCount;
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return {
      initialComplete,
      firstReplacementWrite,
      replacementRevision: replacementPartial.sceneRevision,
      replacementPoints: replacementPartial.renderedPoints,
      complete,
      copies,
      liveBuffers,
    };
  });

  expect(outcome.initialComplete).toBe(true);
  expect(outcome.firstReplacementWrite).toBe(true);
  expect(outcome.replacementRevision).toBe(60);
  expect(outcome.replacementPoints).toBe(100_000);
  expect(outcome.complete).toBe(true);
  expect(outcome.copies).toBe(0);
  expect(outcome.liveBuffers).toBeLessThanOrEqual(2);
});

for (const [quality, step, coarse] of [["maximum", 1, false], ["balanced", 2, false], ["efficient", 3, false], ["auto", 4, false], ["auto", 3, true]]) {
  test(`@safety ${quality}${coarse ? " on touch" : ""} samples both point ranges across distant tiles without reading uninitialized bytes`, async ({ page }) => {
    if (coarse) await page.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        const media = original(query);
        if (query === "(any-pointer: coarse)") Object.defineProperty(media, "matches", { value: true });
        return media;
      };
    });
    await loadRenderer(page);
    const result = await page.evaluate(async ({ quality, step, coarse }) => {
      const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
      const base = createGalleryState("ready");
      // Four successive tile regions in each range; a prefix budget loses
      // later floor regions and all surfaces when floors dominate the scene.
      const floorCount = coarse ? 720_001 : 240_001;
      const surfaceCount = coarse ? 207_074 : 12_001;
      const total = floorCount + surfaceCount;
      const pointOffset = 64;
      const buffer = new ArrayBuffer(pointOffset + total * 8);
      const data = new DataView(buffer);
      for (let i = 0; i < total; i += 1) {
        const start = i < floorCount ? 0 : floorCount;
        const length = i < floorCount ? floorCount : surfaceCount;
        data.setUint16(pointOffset + i * 8, Math.min(3, Math.floor((i - start) * 4 / length)) * 100, true);
      }
      const scene = { ...base.resources.scene.value, buffer, pointOffset, floorCount, surfaceCount, total, revision: 91, source: "live" };
      const canvas = document.createElement("canvas");
      const overlay = document.createElement("canvas");
      for (const element of [canvas, overlay]) {
        Object.assign(element.style, { width: "700px", height: "500px" });
        document.body.append(element);
      }
      const renderer = new RendererController(canvas, overlay);
      const frames = window.requestAnimationFrame;
      const governed = quality === "auto" && !coarse;
      if (governed) {
        // Auto quality times the animation frames that move the camera; every one of these is late.
        let clock = 0;
        window.requestAnimationFrame = (callback) => frames(() => callback(clock += 34));
      }
      try {
        renderer.setState({ ...base, quality, resources: { ...base.resources,
          scene: { status: "ready", value: scene, problem: null } } });
        const gl = contexts.at(-1);
        const expected = Math.ceil(floorCount / step) + Math.ceil(surfaceCount / step);
        for (let i = 0; i < 120 && renderer.diagnostics().renderedPoints !== expected; i += 1) {
          if (governed) renderer.panBy(i % 2 ? -1 : 1, 0); else renderer.requestRender();
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const draws = gl.calls.filter(call => call.type === "draw");
        const ranges = draws.slice(-2).map(call => {
          const regions = new Set();
          for (let i = 0; i < call.count; i += 1) {
            regions.add(data.getUint16(pointOffset + call.offset + (call.first + i) * call.stride, true));
          }
          return { regions: [...regions].sort((a, b) => a - b), count: call.count,
            aligned: call.attributes[0].stride === step * 8
              && call.attributes[1].stride === step * 8
              && call.attributes[2].stride === step * 8
              && call.attributes[1].offset === call.attributes[0].offset + 4
              && call.attributes[2].offset === call.attributes[0].offset + 5
              && call.attributes[0].integer && call.attributes[1].integer
              && !call.attributes[2].integer && call.attributes[2].normalized };
        });
        return { rendered: renderer.diagnostics().renderedPoints, expected, ranges,
          invalid: draws.filter(call => !call.valid).length,
          allocations: gl.calls.filter(call => call.type === "allocate").length };
      } finally {
        window.requestAnimationFrame = frames;
        renderer.dispose(); canvas.remove(); overlay.remove();
      }
    }, { quality, step, coarse });
    expect(result.rendered).toBe(result.expected);
    expect(result.ranges).toHaveLength(2);
    for (const range of result.ranges) {
      expect(range.regions).toEqual([0, 100, 200, 300]);
      expect(range.aligned).toBe(true);
    }
    expect(result.invalid).toBe(0);
    expect(result.allocations).toBe(1);
  });
}
