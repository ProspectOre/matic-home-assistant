import { expect, test } from "@playwright/test";
import { loadRenderer } from "./map_studio_v4_renderer_fixture.mjs";

test("@safety a staged scene persists camera preferences for the active view at publication", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const topPreference = { yaw: 0.15, pitch: 1.553, zoom: 1, targetX: 0.2, targetZ: -0.1 };
    const threePreference = { yaw: -0.8, pitch: 0.9, zoom: 1.4, targetX: 0.3, targetZ: 0.4 };
    const baseWithCameras = { ...base, cameras: { top: topPreference, three: threePreference } };
    const makeScene = (revision, previous = null) => {
      const source = base.resources.scene.value;
      const buffer = new ArrayBuffer(source.pointOffset + 1_000_000 * 8);
      const points = new Uint8Array(buffer, source.pointOffset);
      if (previous) points.set(new Uint8Array(previous.buffer, previous.pointOffset, points.length));
      else points.fill(revision);
      if (previous) points.fill(revision, 0, 65_536);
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
    const stateFor = (scene, state = baseWithCameras) => ({
      ...state,
      resources: { ...state.resources, scene: { status: "ready", value: scene, problem: null } },
    });
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => document.body.append(canvas));
    let savedPreferences = null;
    const renderer = new RendererController(...canvases, {
      onCameraPreferences: (cameras) => { savedPreferences = cameras; },
    });
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate, attempts = 240) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const initial = makeScene(70);
    renderer.setState(stateFor(initial));
    const context = contexts.at(-1);
    const initialComplete = await waitFor(() => {
      const diagnostics = renderer.diagnostics();
      return diagnostics.sceneRevision === initial.revision
        && diagnostics.renderedPoints === initial.total;
    });
    const successor = makeScene(71, initial);
    renderer.setState(stateFor(successor));
    const stagingStarted = await waitFor(() => context.calls.some((call) => call.type === "copy"));
    const threeViewState = { ...baseWithCameras, view: "three" };
    renderer.setState(stateFor(successor, threeViewState));
    const cameraBeforePublish = renderer.camera;
    const complete = await waitFor(() => renderer.diagnostics().sceneRevision === successor.revision);
    renderer.dispose();
    canvases.forEach((canvas) => canvas.remove());
    return {
      stagingStarted,
      initialComplete,
      complete,
      cameraBeforePublish,
      savedTopYaw: savedPreferences?.top?.yaw,
      savedThreeYaw: savedPreferences?.three?.yaw,
      expectedTopYaw: topPreference.yaw,
    };
  });

  expect(outcome.initialComplete).toBe(true);
  expect(outcome.stagingStarted).toBe(true);
  expect(outcome.complete).toBe(true);
  expect(outcome.savedTopYaw).toBeCloseTo(outcome.expectedTopYaw, 5);
  expect(outcome.savedThreeYaw).toBeCloseTo(outcome.cameraBeforePublish.yaw, 5);
});

test("@safety live camera survives history and rejects a replaced session during staged publication", async ({ page }) => {
  await loadRenderer(page);
  const outcome = await page.evaluate(async () => {
    const { RendererController, createGalleryState, WorkspaceStore, topView, contexts } = window.__gpuUploadHarness;
    const base = createGalleryState("ready");
    const store = new WorkspaceStore(base);
    const makeScene = (revision, source = base.resources.scene.value) => {
      const total = 1_000_000;
      const buffer = new ArrayBuffer(source.pointOffset + total * 8);
      const points = new DataView(buffer, source.pointOffset);
      const [width, height] = source.metadata.span;
      for (let index = 0; index < total; index += 1) {
        const offset = index * 8;
        points.setUint16(offset, index % width, true);
        points.setUint16(offset + 2, Math.floor(index / width) % height, true);
        points.setUint8(offset + 4, revision);
        points.setUint8(offset + 5, revision);
        points.setUint8(offset + 6, revision);
        points.setUint8(offset + 7, revision);
      }
      return { ...source, buffer, total, floorCount: 800_000, surfaceCount: 200_000, revision };
    };
    const canvases = Array.from({ length: 2 }, () => document.createElement("canvas"));
    canvases.forEach((canvas) => {
      Object.assign(canvas.style, { width: "700px", height: "500px" });
      document.body.append(canvas);
    });
    const renderer = new RendererController(...canvases, {
      onCamera: (camera, zoomPercent) => store.dispatch({ type: "set-camera", view: topView(store.value),
        camera: { ...camera, zoom: zoomPercent / 100 } }),
      onCameraPreferences: (cameras) => {
        for (const [view, camera] of Object.entries(cameras)) store.dispatch({ type: "set-camera", view, camera });
      },
    });
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const waitFor = async (predicate) => {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        if (predicate()) return true;
        await nextFrame();
      }
      return predicate();
    };
    const sync = (patch) => { store.replace({ ...store.value, ...patch }); renderer.setState(store.value); };
    const scenePatch = (scene) => ({ resources: { ...store.value.resources,
      scene: { status: "ready", value: scene, problem: null } } });
    const complete = (scene) => waitFor(() => renderer.diagnostics().sceneRevision === scene.revision
      && renderer.diagnostics().renderedPoints === scene.total);
    const camera = () => ({ ...renderer.camera,
      zoom: renderer.diagnostics().fitDistance / renderer.diagnostics().cameraDistance });
    try {
      const initial = makeScene(130);
      sync(scenePatch(initial));
      const initialComplete = await complete(initial);
      renderer.zoomAt(2);
      renderer.panBy(35, -24);
      sync({});
      const liveCamera = camera();
      const livePreferences = structuredClone(store.value.cameras);
      const saved = makeScene(131, { ...initial, source: "history", metadata: { ...initial.metadata, span: [100, 90] } });
      sync({ ...scenePatch(saved), dataMode: "history", floor: { ...store.value.floor, readOnly: true },
        selection: { ...store.value.selection, floorId: "saved", historyId: "saved-one" } });
      const savedComplete = await complete(saved);
      renderer.zoomAt(1.4);
      renderer.panBy(-50, 12);
      sync({});
      const savedCamera = camera();
      const afterHistory = structuredClone(store.value.cameras);
      sync({ dataMode: "live", coherence: "verifying",
        selection: { ...store.value.selection, floorId: "current", historyId: null },
        resources: { ...store.value.resources, scene: { status: "loading", value: saved, problem: null } } });
      await nextFrame();
      const loadingCamera = camera();
      canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      const lostCamera = camera();
      canvases[0].dispatchEvent(new Event("webglcontextrestored"));
      const heldRestoreComplete = await complete(saved);
      const heldRestoredCamera = camera();
      const returned = makeScene(132, initial);
      sync({ ...scenePatch(returned), coherence: "current", floor: { ...store.value.floor, readOnly: false } });
      const returnComplete = await complete(returned);
      const restoredCamera = camera();
      // A same-session successor stages behind the published front. Replace
      // its owner mid-upload; its late camera publication must be discarded.
      const successor = { ...makeScene(133, returned),
        deltaHint: { baseRevision: returned.revision, blockBytes: 65_536, dirtyBlocks: [0] } };
      sync(scenePatch(successor));
      const context = contexts.at(-1);
      const stagingStarted = await waitFor(() => context.calls.some((call) => call.type === "copy"));
      const revisionDuringStaging = renderer.diagnostics().sceneRevision;
      const replacement = makeScene(134, returned);
      sync({ ...scenePatch(replacement), generation: store.value.generation + 1,
        resources: { ...scenePatch(replacement).resources,
          entry: { ...store.value.resources.entry, mapSessionKey: "b".repeat(64) } } });
      const replacementComplete = await complete(replacement);
      await nextFrame();
      return { initialComplete, savedComplete, returnComplete, replacementComplete,
        liveCamera, livePreferences, afterHistory, savedCamera, loadingCamera, lostCamera, heldRestoredCamera,
        heldRestoreComplete, restoredCamera,
        stagingStarted, revisionDuringStaging, finalRevision: renderer.diagnostics().sceneRevision,
        replacementCamera: camera(), validDraws: context.calls.filter((call) => call.type === "draw").every((call) => call.valid) };
    } finally {
      renderer.dispose();
      canvases.forEach((canvas) => canvas.remove());
    }
  });
  for (const key of ["initialComplete", "savedComplete", "returnComplete", "replacementComplete", "stagingStarted", "validDraws", "heldRestoreComplete"]) {
    expect(outcome[key], key).toBe(true);
  }
  expect(outcome.afterHistory).toEqual(outcome.livePreferences);
  expect(outcome.loadingCamera).toEqual(outcome.savedCamera);
  expect(outcome.lostCamera).toEqual(outcome.savedCamera);
  expect(outcome.heldRestoredCamera).toEqual(outcome.savedCamera);
  expect(outcome.restoredCamera.orthographic).toBe(outcome.liveCamera.orthographic);
  for (const field of ["yaw", "pitch", "targetX", "targetZ", "zoom"]) {
    expect(outcome.restoredCamera[field], field).toBeCloseTo(outcome.liveCamera[field], 5);
  }
  expect(outcome.revisionDuringStaging).toBe(132);
  expect(outcome.finalRevision).toBe(134);
  expect(outcome.replacementCamera.zoom).toBeCloseTo(1, 5);
  expect(outcome.replacementCamera.targetX).toBeCloseTo(0, 5);
  expect(outcome.replacementCamera.targetZ).toBeCloseTo(0, 5);
});
