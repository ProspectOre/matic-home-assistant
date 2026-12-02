import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { GALLERY_TAG, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("the first desktop drag navigates while optional annotations are still loading", async ({ page }) => {
    let requested;
    const chunkRequested = new Promise((resolve) => { requested = resolve; });
    let release;
    const stalled = new Promise((resolve) => { release = resolve; });
    let loaded;
    const chunkLoaded = new Promise((resolve) => { loaded = resolve; });
    await page.route("**/renderer-overlay-view-*.js", async (route) => {
      requested();
      await stalled;
      const response = await route.fetch();
      await route.fulfill({ response });
      loaded();
    });
    const gallery = await loadGallery(page, { scenario: "ready" });
    await chunkRequested;
    const canvas = gallery.locator(".scene-window");
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    const cameraFitActive = () => gallery.locator("matic-map-canvas-v4")
      .evaluate((element) => element.rendererDiagnostics()?.fitActive);
    const before = await cameraFitActive();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 60, bounds.y + bounds.height / 2 + 36, { steps: 3 });
    await page.mouse.up();
    await expect.poll(cameraFitActive).not.toBe(before);
    release();
    await chunkLoaded;
    await page.unroute("**/renderer-overlay-view-*.js");
  });

  test("preserves navigation when a live scene revision arrives", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/scene-camera-preservation.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/scene-camera-preservation.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
        document.body.append(canvas);
      }
      const renderer = new RendererController(sceneCanvas, overlayCanvas);
      const state = {
        ...createGalleryState("ready"),
        cameras: {
          three: {
            yaw: -0.7,
            pitch: 0.82,
            zoom: 0.8,
            targetX: 0.1,
            targetZ: -0.2,
          },
        },
      };
      renderer.setState(state);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      renderer.setCamera({
        ...renderer.camera,
        yaw: 0.35,
        pitch: 1.04,
        distance: renderer.camera.distance * 0.62,
        targetX: 0.2,
        targetZ: -0.3,
      });
      const before = renderer.camera;
      const scene = state.resources.scene.value;
      renderer.setState({
        ...state,
        resources: {
          ...state.resources,
          scene: { ...state.resources.scene, value: { ...scene, revision: scene.revision + 1 } },
        },
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const after = renderer.camera;
      const diagnostics = renderer.diagnostics();
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return { before, after, fitActive: diagnostics.fitActive };
    });
    expect(result.after).toEqual(result.before);
    expect(result.fitActive).toBe(false);
  });

  test("rebases the navigation target when live scene bounds move", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/scene-camera-rebase.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/scene-camera-rebase.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
        document.body.append(canvas);
      }
      let notified = null;
      let preferences = null;
      const renderer = new RendererController(sceneCanvas, overlayCanvas, {
        onCamera: camera => { notified = camera; },
        onCameraPreferences: cameras => { preferences = cameras; },
      });
      const state = createGalleryState("ready");
      state.cameras = {
        ...state.cameras,
        three: {
          ...state.cameras.three,
          zoom: 0.8,
          targetX: 0.1,
          targetZ: -0.2,
        },
      };
      const previousThreeZoom = state.cameras.three.zoom;
      renderer.setState(state);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      renderer.setCamera({
        ...renderer.camera,
        yaw: 0.35,
        pitch: 1.04,
        distance: renderer.camera.distance * 0.62,
        targetX: 0.2,
        targetZ: -0.3,
      });
      const before = renderer.camera;
      const scene = state.resources.scene.value;
      renderer.setState({
        ...state,
        resources: {
          ...state.resources,
          scene: {
            ...state.resources.scene,
            value: {
              ...scene,
              revision: scene.revision + 1,
              metadata: {
                ...scene.metadata,
                origin: [4, -2],
                span: [200, 160],
              },
            },
          },
        },
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const after = renderer.camera;
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return { before, after, notified, preferences, previousThreeZoom };
    });
    expect(result.after.targetX).toBeCloseTo(result.before.targetX + 0.7, 6);
    expect(result.after.targetZ).toBeCloseTo(result.before.targetZ - 0.4, 6);
    expect(result.after.yaw).toBe(result.before.yaw);
    expect(result.after.distance).toBe(result.before.distance);
    expect(result.notified).toMatchObject({ targetX: result.after.targetX, targetZ: result.after.targetZ });
    expect(result.preferences.three.targetX).toBeCloseTo(0.9, 12);
    expect(result.preferences.three.targetZ).toBeCloseTo(-0.7, 12);
    expect(result.preferences.three.zoom).not.toBe(result.previousThreeZoom);
  });

  test("rebases inactive preferences when the active view is still fitted", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/scene-camera-fit-rebase.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/scene-camera-fit-rebase.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
        document.body.append(canvas);
      }
      let preferences = null;
      const renderer = new RendererController(sceneCanvas, overlayCanvas, {
        onCameraPreferences: cameras => { preferences = cameras; },
      });
      const state = createGalleryState("ready");
      state.cameras = {
        ...state.cameras,
        top: { ...state.cameras.top, zoom: 0.8, targetX: 0.1, targetZ: -0.2 },
      };
      const previousTopZoom = state.cameras.top.zoom;
      renderer.setState(state);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scene = state.resources.scene.value;
      renderer.setState({
        ...state,
        resources: {
          ...state.resources,
          scene: {
            ...state.resources.scene,
            value: {
              ...scene,
              revision: scene.revision + 1,
              metadata: { ...scene.metadata, origin: [4, -2], span: [200, 160] },
            },
          },
        },
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return { preferences, previousTopZoom };
    });
    expect(result.preferences.top.targetX).toBeCloseTo(0.8, 12);
    expect(result.preferences.top.targetZ).toBeCloseTo(-0.6, 12);
    expect(result.preferences.top.zoom).not.toBe(result.previousTopZoom);
  });

  for (const [transition, destinationFit] of ["three-top", "top-three", "enter-draw", "leave-draw"]
    .flatMap(transition => [false, true].map(fit => [transition, fit]))) {
    test(`preserves rebased camera ownership during ${transition} fit=${destinationFit}`, async ({ page }) => {
      const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state"; export { sceneGeometryBounds } from "./frontend/map-studio-v4/renderer-math";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
      await page.route("**/camera-transition.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
      await page.goto("/");
      const result = await page.evaluate(async ({ transition, destinationFit }) => {
        const { RendererController, createGalleryState, sceneGeometryBounds } = await import("/camera-transition.js");
        const canvases = [document.createElement("canvas"), document.createElement("canvas")];
        for (const canvas of canvases) {
          Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
          document.body.append(canvas);
        }
        let notifications = 0;
        let preferences = null;
        const renderer = new RendererController(...canvases, {
          onCamera: () => { notifications++; },
          onCameraPreferences: cameras => { preferences = cameras; },
        });
        const state = createGalleryState("ready");
        state.view = transition === "top-three" ? "top" : "three";
        state.workflow = transition === "leave-draw" ? "draw" : "none";
        state.cameras = {
          three: { yaw: -Math.PI / 4, pitch: 1.12, zoom: 1, targetX: 0, targetZ: 0 },
          top: { yaw: 0, pitch: Math.PI / 2 - 0.018, zoom: 1, targetX: 0, targetZ: 0 },
        };
        const destinationView = transition === "three-top" || transition === "enter-draw" ? "top" : "three";
        if (!destinationFit) state.cameras[destinationView] = {
          ...state.cameras[destinationView], zoom: 0.8, targetX: 0.1, targetZ: -0.2,
        };
        if (transition === "enter-draw") {
          // Draw owns a separate top-view camera. Seed that owner before the
          // workflow transition so this case exercises its rebase, too.
          state.taskCameraKey = state.cameraKey;
          state.taskCameras = { ...state.taskCameras, top: state.cameras.top };
        }
        renderer.setState(state);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        notifications = 0;
        const originalScene = state.resources.scene.value;
        const nextMetadata = { ...originalScene.metadata, origin: [4, -2], span: [200, 160] };
        const geometry = sceneGeometryBounds(originalScene.buffer, originalScene.pointOffset,
          originalScene.floorCount, originalScene.total, nextMetadata.span).floor;
        const expectedHomeTarget = {
          x: -((geometry.minX + geometry.maxX) / 2 - (nextMetadata.span[0] - 1) / 2) * nextMetadata.metersPerCell,
          z: ((geometry.minY + geometry.maxY) / 2 - (nextMetadata.span[1] - 1) / 2) * nextMetadata.metersPerCell,
        };
        const next = {
          ...state,
          view: transition === "three-top" ? "top" : "three",
          workflow: transition === "enter-draw" ? "draw" : "none",
          resources: {
            ...state.resources,
            scene: { ...state.resources.scene, value: {
              ...state.resources.scene.value,
              revision: state.resources.scene.value.revision + 1,
              metadata: nextMetadata,
            } },
          },
        };
        renderer.setState(next);
        // Geometry replacements publish atomically after the upload. Read the
        // rebased destination only once that scene becomes the visible front.
        const transitionDeadline = performance.now() + 5000;
        while (renderer.diagnostics().sceneRevision !== next.resources.scene.value.revision
          && performance.now() < transitionDeadline) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const afterTransition = renderer.camera;
        const fitAfterTransition = renderer.diagnostics().fitActive;
        const outgoing = transition === "enter-draw" ? null
          : preferences[transition === "top-three" || transition === "leave-draw" ? "top" : "three"];
        if (transition === "enter-draw") next.taskCameras = preferences;
        else next.cameras = preferences;
        renderer.setState({ ...next, resources: { ...next.resources,
          scene: { ...next.resources.scene, value: { ...next.resources.scene.value, revision: next.resources.scene.value.revision + 1 } },
        } });
        const expectedRevision = next.resources.scene.value.revision + 1;
        const expectedPoints = next.resources.scene.value.total;
        const beforePublication = {
          notifications, camera: renderer.camera, revision: renderer.diagnostics().sceneRevision,
        };
        const publishDeadline = performance.now() + 5000;
        let publication = renderer.diagnostics();
        while ((publication.sceneRevision !== expectedRevision
          || publication.renderedPoints !== expectedPoints)
          && performance.now() < publishDeadline) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          publication = renderer.diagnostics();
        }
        const afterRevision = renderer.camera;
        renderer.dispose();
        canvases.forEach(canvas => canvas.remove());
        return {
          notifications, outgoing, afterTransition, afterRevision, fitAfterTransition,
          beforePublication, publication, expectedRevision, expectedPoints, expectedHomeTarget,
        };
      }, { transition, destinationFit });
      expect(result.publication.sceneRevision).toBe(result.expectedRevision);
      expect(result.publication.renderedPoints).toBe(result.expectedPoints);
      expect(result.beforePublication.notifications).toBe(transition === "enter-draw" ? 2 : 1);
      expect(result.beforePublication.revision).toBe(result.expectedRevision - 1);
      expect(result.beforePublication.camera).toEqual(result.afterTransition);
      // Entering Draw first publishes its top camera on the old front; geometry
      // publication then rebases it, followed by the same-view revision.
      expect(result.notifications).toBe(transition === "enter-draw" ? 3 : 2);
      if (result.outgoing) {
        expect(result.outgoing.zoom).toBeCloseTo(1, 6);
        expect(result.outgoing.targetX).toBeCloseTo(result.expectedHomeTarget.x, 6);
        expect(result.outgoing.targetZ).toBeCloseTo(result.expectedHomeTarget.z, 6);
        expect(result.outgoing.yaw).toBeCloseTo(transition === "top-three" || transition === "leave-draw" ? 0 : -Math.PI / 4, 6);
      }
      expect(result.fitAfterTransition).toBe(destinationFit);
      expect(result.afterTransition.targetX).toBeCloseTo(destinationFit ? result.expectedHomeTarget.x : 0.8, 6);
      expect(result.afterTransition.targetZ).toBeCloseTo(destinationFit ? result.expectedHomeTarget.z : -0.6, 6);
      expect(result.afterRevision).toEqual(result.afterTransition);
    });
  }

  test("draw zoom control follows the rebased destination without feedback jumps", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state"; export { WorkspaceStore } from "./frontend/map-studio-v4/state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/draw-camera-authority.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState, WorkspaceStore } = await import("/draw-camera-authority.js");
      const canvases = [document.createElement("canvas"), document.createElement("canvas")];
      for (const canvas of canvases) {
        Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
        document.body.append(canvas);
      }
      const state = createGalleryState("ready");
      state.cameras = { top: { yaw: 0, pitch: 1.55, zoom: 2, targetX: 0.1, targetZ: -0.2 } };
      state.taskCameraKey = state.cameraKey;
      state.taskCameras = { top: state.cameras.top };
      state.draw = { ...state.draw, zoomPercent: 200 };
      const store = new WorkspaceStore(state);
      const notices = [];
      const renderer = new RendererController(...canvases, {
        onCameraPreferences: cameras => {
          for (const [view, camera] of Object.entries(cameras)) store.dispatch({ type: "set-camera", view, camera });
        },
        onCamera: (camera, zoomPercent) => {
          notices.push({ camera, zoomPercent });
          store.dispatch({ type: "set-camera", view: store.value.workflow === "draw" ? "top" : store.value.view,
            camera: { ...camera, zoom: zoomPercent / 100 } });
          if (store.value.workflow === "draw") store.dispatch({ type: "set-zoom", value: zoomPercent });
        },
      });
      renderer.setState(store.value);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Initial ready-camera publication is separate from the measured rebase.
      notices.length = 0;
      const scene = state.resources.scene.value;
      // Publish the workflow entry and its restored 200% top camera separately
      // from the later geometry rebase, whose fit-relative zoom may differ.
      store.replace({ ...store.value, workflow: "draw" });
      renderer.setState(store.value);
      const rebasedBuffer = scene.buffer.slice(0);
      const rebasedPoints = new DataView(rebasedBuffer, scene.pointOffset);
      rebasedPoints.setUint16(0, 199, true);
      rebasedPoints.setUint16(2, 159, true);
      store.replace({ ...store.value, resources: { ...store.value.resources,
        scene: { ...store.value.resources.scene, value: { ...scene, buffer: rebasedBuffer, revision: scene.revision + 1,
          metadata: { ...scene.metadata, origin: [4, -2], span: [200, 160] } } },
      } });
      renderer.setState(store.value);
      const publicationDeadline = performance.now() + 5000;
      while (renderer.diagnostics().sceneRevision !== scene.revision + 1
        && performance.now() < publicationDeadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const rebased = renderer.camera;
      const zoom = store.value.draw.zoomPercent;
      const fit = renderer.diagnostics().fitDistance;
      renderer.setState(store.value);
      const echoed = renderer.camera;
      store.dispatch({ type: "step-zoom", factor: 1.25 });
      renderer.setState(store.value);
      const stepped = renderer.camera;
      renderer.dispose();
      canvases.forEach(canvas => canvas.remove());
      return { rebased, echoed, stepped, zoom, fit, notices };
    });
    expect(result.notices).toHaveLength(2);
    expect(result.notices[0].camera.orthographic).toBe(true);
    expect(result.notices[0].zoomPercent).toBe(200);
    expect(result.notices[0].camera.targetX).toBeCloseTo(0.1, 8);
    expect(result.notices[0].camera.targetZ).toBeCloseTo(-0.2, 8);
    expect(result.notices[1].camera).toEqual(result.rebased);
    expect(result.notices[1].zoomPercent).toBe(result.zoom);
    expect(result.zoom).toBe(Math.round(result.fit / result.rebased.distance * 100));
    expect(result.zoom).not.toBe(200);
    expect(result.echoed).toEqual(result.rebased);
    expect(result.stepped.distance).toBeCloseTo(result.fit * 100 / Math.round(result.zoom * 1.25), 8);
    expect(result.stepped.targetX).toBe(result.rebased.targetX);
    expect(result.stepped.targetZ).toBe(result.rebased.targetZ);
  });

  test("fits after a generation changes before its replacement scene arrives", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/scene-camera-generation.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/scene-camera-generation.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
        document.body.append(canvas);
      }
      const renderer = new RendererController(sceneCanvas, overlayCanvas);
      const state = {
        ...createGalleryState("ready"),
        generation: 1,
        selection: { ...createGalleryState("ready").selection, floorId: "floor-1" },
      };
      renderer.setState(state);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      renderer.setCamera({
        ...renderer.camera,
        yaw: 0.35,
        pitch: 1.04,
        distance: renderer.camera.distance * 0.62,
        targetX: 0.2,
        targetZ: -0.3,
      });
      const scene = state.resources.scene.value;
      const nextSelection = { ...state.selection, floorId: "floor-2" };
      renderer.setState({ ...state, generation: 2, selection: nextSelection });
      renderer.setState({
        ...state,
        generation: 2,
        selection: nextSelection,
        resources: {
          ...state.resources,
          scene: { ...state.resources.scene, value: { ...scene, revision: scene.revision + 1 } },
        },
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const diagnostics = renderer.diagnostics();
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return diagnostics;
    });
    expect(result.fitActive).toBe(true);
  });

  test("keeps an off-screen room polygon intact while zooming", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      const state = element.getWorkspaceSnapshot();
      const scene = state.resources.scene.value;
      element.replaceWorkspaceState({
        ...state,
        resources: {
          ...state.resources,
          scene: {
            ...state.resources.scene,
            value: {
              ...scene,
              metadata: {
                ...scene.metadata,
                rooms: [{
                  id: "whole-floor",
                  name: "Whole floor",
                  boundary: [[0, 0], [180, 0], [180, 140], [0, 140]],
                  center: [90, 70],
                }],
              },
            },
          },
        },
      });
    }, GALLERY_TAG);

    await selectMapView(gallery, "2D photo");
    await selectMapView(gallery, "2D rooms");
    const layers = gallery.getByRole("button", { name: "Layers", exact: true });
    await layers.click();
    await gallery.getByRole("group", { name: "Layers", exact: true }).getByRole("button", { name: /Room names/ }).click();
    await layers.click();
    // Double-click the scene itself: the map root now also hosts the control
    // rail and dock, so its centre is not guaranteed to be bare map.
    const scene = gallery.locator("matic-map-canvas-v4 .scene-window");
    const box = await scene.boundingBox();
    expect(box).not.toBeNull();
    for (let index = 0; index < 4; index += 1) {
      await scene.dblclick({ position: { x: box.width / 2, y: box.height / 2 } });
    }

    // Room colors are drawn in WebGL, whose canvas holds a frame only until it is shown.
    // They replace the photo's points, so nothing else covers these pixels.
    const sceneCanvas = gallery.locator("matic-map-canvas-v4 .scene-canvas");
    await expect.poll(async () => sceneCanvas.evaluate((canvas) => new Promise((resolve) => {
      const map = canvas.getRootNode().host;
      map.rendererController.requestRender();
      requestAnimationFrame(() => {
        if (map.rendererDiagnostics().renderedPoints !== 0) return resolve(false);
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context = copy.getContext("2d");
        context.drawImage(canvas, 0, 0);
        const samples = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
        resolve(samples.every(([x, y]) => context.getImageData(
          Math.floor(canvas.width * x),
          Math.floor(canvas.height * y),
          1,
          1,
        ).data[3] > 0));
      });
    }))).toBe(true);
  });

  test("upgrades a pre-existing shell without a blank first render", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/");
    await page.evaluate(() => {
      document.body.innerHTML = "<matic-map-shell-v4></matic-map-shell-v4>";
    });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });

    await expect(page.locator("matic-map-shell-v4")).toContainText("Matic Map");
    expect(errors).toEqual([]);
  });

  test("rejects stale coherence generations and fails closed @safety", async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const module = await import("/map_studio_v4-review/review.js");
      const machine = new module.CoherenceMachine();
      const first = machine.begin("entry", "floor-a", "mission-a", 1);
      const second = machine.begin("entry", "floor-b", "mission-b", 2);
      const advanced = machine.advance(second, 3);
      const ready = module.createGalleryState("ready");
      const degraded = { ...ready, coherence: "degraded" };
      const transition = module.createGalleryState("transition");
      return {
        firstRejected: !machine.accepts(first),
        secondSuperseded: !machine.accepts(second),
        advancedAccepted: advanced ? machine.accepts(advanced) : false,
        ready: {
          show: module.canShowLiveMap(ready),
          pose: module.canShowExactPose(ready),
          edit: module.canEditCoordinates(ready),
          motion: module.canStartMotion(ready),
        },
        degraded: {
          show: module.canShowLiveMap(degraded),
          pose: module.canShowExactPose(degraded),
          edit: module.canEditCoordinates(degraded),
          motion: module.canStartMotion(degraded),
        },
        transition: {
          show: module.canShowLiveMap(transition),
          pose: module.canShowExactPose(transition),
          edit: module.canEditCoordinates(transition),
          motion: module.canStartMotion(transition),
        },
      };
    });

    expect(result).toEqual({
      firstRejected: true,
      secondSuperseded: true,
      advancedAccepted: true,
      ready: { show: true, pose: true, edit: true, motion: true },
      degraded: { show: true, pose: true, edit: false, motion: false },
      transition: { show: false, pose: false, edit: false, motion: false },
    });
  });
});
