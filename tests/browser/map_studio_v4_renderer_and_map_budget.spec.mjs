import { selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { loadGallery } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("projects the meter-space robot pose near the geometry-centered scene", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    // This test covers meter-to-scene projection. Keep the camera top-down so
    // the marker's rendered 3 m height in the 3D overview does not move its
    // screen centroid away from the map center.
    await selectMapView(gallery, "2D photo");
    const overlay = gallery.locator("matic-map-canvas-v4 .overlay-canvas");

    // Report the measured centroid instead of a bare boolean. "The marker was
    // never painted" and "the marker landed off centre" are different faults
    // that a true/false poll renders identically, which makes a failure here
    // impossible to diagnose from CI logs alone.
    let measured;
    await expect.poll(async () => {
      measured = await overlay.evaluate((canvas) => {
        const context = canvas.getContext("2d");
        if (!context) return { painted: false, reason: "no 2d context" };
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const points = [];
        for (let y = 0; y < canvas.height; y += 1) {
          for (let x = 0; x < canvas.width; x += 1) {
            const offset = (y * canvas.width + x) * 4;
            if (pixels.data[offset] === 6
              && pixels.data[offset + 1] === 120
              && pixels.data[offset + 2] === 206
              && pixels.data[offset + 3] > 0) points.push([x, y]);
          }
        }
        const measured = {
          painted: points.length > 0,
          samples: points.length,
          canvas: `${canvas.width}x${canvas.height}`,
          dpr: window.devicePixelRatio,
        };
        if (!points.length) return { ...measured, reason: "no marker pixels" };
        const x = points.reduce((sum, point) => sum + point[0], 0) / points.length;
        const y = points.reduce((sum, point) => sum + point[1], 0) / points.length;
        // The fitted camera is centered on occupied floor geometry, whose
        // centroid is half a cell away from the metadata-center robot pose.
        // The 3 m marker height also projects a small offset in top view. Keep
        // this tight in CSS pixels; a meter-versus-cell conversion error would
        // move the marker hundreds of pixels.
        const tolerance = 4;
        const scale = window.devicePixelRatio || 1;
        const offsetX = (x - canvas.width / 2) / scale;
        const offsetY = (y - canvas.height / 2) / scale;
        return {
          ...measured,
          tolerance,
          offsetX: Math.round(offsetX * 100) / 100,
          offsetY: Math.round(offsetY * 100) / 100,
          centered: Math.abs(offsetX) <= tolerance && Math.abs(offsetY) <= tolerance,
        };
      });
      return measured.painted;
    }).toBe(true);
    expect(measured, `pose projection ${JSON.stringify(measured)}`)
      .toMatchObject({ centered: true });
  });

  test("fits the complete 3D scene inside the perspective viewport", async ({ page }) => {
    const bundle = await build({ stdin: { contents: 'export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state"; export { sceneGeometryBounds, perspectiveBoundsFitDistance } from "./frontend/map-studio-v4/renderer-math";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
    await page.route("**/geometry-fit-contract.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/");
    const gallery = await loadGallery(page, { scenario: "ready" });
    await selectMapView(gallery, "3D");
    const map = gallery.locator("matic-map-canvas-v4");
    const window = gallery.locator("matic-map-canvas-v4 .scene-window");

    const bounds = await window.boundingBox();
    expect(bounds).not.toBeNull();
    const aspect = bounds.width / bounds.height;
    const expectedFit = await page.evaluate(async aspectRatio => {
      const { createGalleryState, sceneGeometryBounds, perspectiveBoundsFitDistance } = await import("/geometry-fit-contract.js");
      const scene = createGalleryState("ready").resources.scene.value;
      const geometry = sceneGeometryBounds(scene.buffer, scene.pointOffset, scene.floorCount, scene.total, scene.metadata.span);
      const floor = geometry.floor;
      const all = geometry.all;
      const meters = scene.metadata.metersPerCell;
      const centerX = (floor.minX + floor.maxX) / 2;
      const centerZ = (floor.minY + floor.maxY) / 2;
      return perspectiveBoundsFitDistance({
        minX: -(all.maxX - centerX) * meters,
        maxX: -(all.minX - centerX) * meters,
        minZ: (all.minY - centerZ) * meters,
        maxZ: (all.maxY - centerZ) * meters,
        minHeight: all.minHeight * meters,
        maxHeight: all.maxHeight * meters,
      }, aspectRatio, 1.12, -Math.PI / 4, 0.05);
    }, aspect);

    await expect.poll(async () => map.evaluate((element) => element.rendererDiagnostics()))
      .toMatchObject({ fitActive: true });
    const diagnostics = await map.evaluate((element) => element.rendererDiagnostics());
    expect(diagnostics.fitDistance).toBeCloseTo(expectedFit, 4);
    expect(diagnostics.cameraDistance).toBeCloseTo(diagnostics.fitDistance, 6);
  });

  test("WebGL point sprites retain an opaque core and feathered alpha edge", async ({ page }) => {
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    await page.route("**/point-edge-contract.js", route => route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/point-edge-contract.js");
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 3 });
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "256px", height: "256px" });
        document.body.append(canvas);
      }
      const metadata = new TextEncoder().encode(JSON.stringify({
        meters_per_cell: 0.05,
        origin_cells: [0, 0],
        span_cells: [200, 200],
        sample_step: 1,
        rooms: [],
      }));
      const pointOffset = 24 + metadata.byteLength;
      const buffer = new ArrayBuffer(pointOffset + 8);
      const header = new DataView(buffer);
      new Uint8Array(buffer, 0, 8).set(new TextEncoder().encode("MATIC3D\u0000"));
      header.setUint16(8, 1, true);
      header.setUint16(10, 8, true);
      header.setUint32(12, metadata.byteLength, true);
      header.setUint32(16, 1, true);
      header.setUint32(20, 0, true);
      new Uint8Array(buffer, 24, metadata.byteLength).set(metadata);
      const point = new DataView(buffer, pointOffset);
      point.setUint16(0, 100, true);
      point.setUint16(2, 100, true);
      point.setUint8(4, 0);
      point.setUint8(5, 200);
      point.setUint8(6, 120);
      point.setUint8(7, 60);
      const scene = {
        buffer,
        pointOffset,
        floorCount: 1,
        surfaceCount: 0,
        total: 1,
        revision: 1,
        etag: '"edge-fixture"',
        source: "live",
        metadata: {
          metersPerCell: 0.05,
          origin: [0, 0],
          span: [200, 200],
          sampleStep: 1,
          rooms: [],
        },
      };
      const renderer = new RendererController(sceneCanvas, overlayCanvas);
      const initial = createGalleryState("ready");
      renderer.setState({
        ...initial,
        view: "three",
        appearance: "photo",
        labelsVisible: false,
        quality: "maximum",
        resources: {
          ...initial.resources,
          scene: { status: "ready", value: scene, problem: null },
        },
      });
      const deadline = performance.now() + 5_000;
      while ((renderer.diagnostics().sceneRevision !== scene.revision
        || renderer.diagnostics().renderedPoints !== 1) && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const diagnostics = renderer.diagnostics();
      const gl = sceneCanvas.getContext("webgl2");
      let pixels = new Uint8Array();
      if (gl) {
        gl.finish();
        pixels = new Uint8Array(32 * 32 * 4);
        gl.readPixels(sceneCanvas.width / 2 - 16, sceneCanvas.height / 2 - 16, 32, 32,
          gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      }
      const alpha = Array.from({ length: pixels.length / 4 }, (_, index) => pixels[index * 4 + 3] ?? 0);
      const partialPixelIndexes = alpha.flatMap((value, index) => value > 0 && value < 255 ? [index] : []);
      const maxPremultiplicationExcess = partialPixelIndexes.reduce((maximum, pixelIndex) => {
        const offset = pixelIndex * 4;
        const pixelAlpha = pixels[offset + 3] ?? 0;
        return Math.max(
          maximum,
          (pixels[offset] ?? 0) - pixelAlpha,
          (pixels[offset + 1] ?? 0) - pixelAlpha,
          (pixels[offset + 2] ?? 0) - pixelAlpha,
        );
      }, 0);
      const result = {
        mode: diagnostics.mode,
        revision: diagnostics.sceneRevision,
        renderedPoints: diagnostics.renderedPoints,
        maxAlpha: Math.max(0, ...alpha),
        partialAlpha: alpha.filter(value => value > 0 && value < 255).length,
        maxPremultiplicationExcess,
      };
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return result;
    });
    test.skip(result.mode !== "webgl2", "WebGL2 is unavailable in this browser project");
    expect(result).toMatchObject({ mode: "webgl2", revision: 1, renderedPoints: 1 });
    expect(result.maxAlpha).toBe(255);
    expect(result.partialAlpha).toBeGreaterThan(0);
    expect(result.maxPremultiplicationExcess).toBeLessThanOrEqual(1);
  });

  test("WebGL point footprint follows the projected world sample spacing", async ({ page }) => {
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    await page.route("**/point-footprint-contract.js", route => route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/point-footprint-contract.js");
      const measurePoint = async (metersPerCell) => {
        const sceneCanvas = document.createElement("canvas");
        const overlayCanvas = document.createElement("canvas");
        for (const canvas of [sceneCanvas, overlayCanvas]) {
          Object.assign(canvas.style, { position: "absolute", width: "256px", height: "256px" });
          document.body.append(canvas);
        }
        const metadata = new TextEncoder().encode(JSON.stringify({
          meters_per_cell: metersPerCell,
          origin_cells: [0, 0],
          span_cells: [200, 200],
          sample_step: 1,
          rooms: [],
        }));
        const pointOffset = 24 + metadata.byteLength;
        const buffer = new ArrayBuffer(pointOffset + 8);
        const header = new DataView(buffer);
        new Uint8Array(buffer, 0, 8).set(new TextEncoder().encode("MATIC3D\u0000"));
        header.setUint16(8, 1, true);
        header.setUint16(10, 8, true);
        header.setUint32(12, metadata.byteLength, true);
        header.setUint32(16, 1, true);
        new Uint8Array(buffer, 24, metadata.byteLength).set(metadata);
        const point = new DataView(buffer, pointOffset);
        point.setUint16(0, 100, true);
        point.setUint16(2, 100, true);
        point.setUint8(4, 0);
        point.setUint8(5, 160);
        point.setUint8(6, 120);
        point.setUint8(7, 80);
        const scene = {
          buffer,
          pointOffset,
          floorCount: 1,
          surfaceCount: 0,
          total: 1,
          revision: 1,
          etag: `"cell-${metersPerCell}"`,
          source: "live",
          metadata: {
            metersPerCell,
            origin: [0, 0],
            span: [200, 200],
            sampleStep: 1,
            rooms: [],
          },
        };
        const initial = createGalleryState("ready");
        const renderer = new RendererController(sceneCanvas, overlayCanvas);
        renderer.setState({
          ...initial,
          view: "three",
          appearance: "photo",
          labelsVisible: false,
          quality: "maximum",
          resources: {
            ...initial.resources,
            scene: { status: "ready", value: scene, problem: null },
          },
        });
        const deadline = performance.now() + 5_000;
        while ((renderer.diagnostics().sceneRevision !== scene.revision
          || renderer.diagnostics().renderedPoints !== 1) && performance.now() < deadline) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        renderer.setCamera({ ...renderer.camera, distance: 1.5 }, false);
        await new Promise(resolve => requestAnimationFrame(resolve));
        const gl = sceneCanvas.getContext("webgl2");
        if (!gl) return { mode: "unavailable", occupiedPixels: 0 };
        gl.finish();
        const pixels = new Uint8Array(sceneCanvas.width * sceneCanvas.height * 4);
        gl.readPixels(0, 0, sceneCanvas.width, sceneCanvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const occupiedPixels = Array.from({ length: pixels.length / 4 }, (_, index) => pixels[index * 4 + 3] ?? 0)
          .filter(alpha => alpha > 0).length;
        const mode = renderer.diagnostics().mode;
        renderer.dispose();
        sceneCanvas.remove();
        overlayCanvas.remove();
        return { mode, occupiedPixels };
      };
      return {
        fine: await measurePoint(0.015),
        coarse: await measurePoint(0.03),
      };
    });
    test.skip(result.fine.mode !== "webgl2" || result.coarse.mode !== "webgl2", "WebGL2 is unavailable in this browser project");
    expect(result.coarse.occupiedPixels).toBeGreaterThan(result.fine.occupiedPixels);
  });

  test("WebGL splats remain visible when a sample neighbor crosses the camera near plane", async ({ page }) => {
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    await page.route("**/point-near-plane-contract.js", route => route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/point-near-plane-contract.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        Object.assign(canvas.style, { position: "absolute", width: "256px", height: "256px" });
        document.body.append(canvas);
      }
      const metersPerCell = 0.015;
      const sampleStep = 7;
      const metadata = new TextEncoder().encode(JSON.stringify({
        meters_per_cell: metersPerCell,
        origin_cells: [0, 0],
        span_cells: [200, 200],
        sample_step: sampleStep,
        rooms: [],
      }));
      const pointOffset = 24 + metadata.byteLength;
      const buffer = new ArrayBuffer(pointOffset + 8);
      const header = new DataView(buffer);
      new Uint8Array(buffer, 0, 8).set(new TextEncoder().encode("MATIC3D\u0000"));
      header.setUint16(8, 1, true);
      header.setUint16(10, 8, true);
      header.setUint32(12, metadata.byteLength, true);
      header.setUint32(16, 1, true);
      new Uint8Array(buffer, 24, metadata.byteLength).set(metadata);
      const point = new DataView(buffer, pointOffset);
      point.setUint16(0, 100, true);
      point.setUint16(2, 100, true);
      point.setUint8(4, 88);
      point.setUint8(5, 180);
      point.setUint8(6, 120);
      point.setUint8(7, 80);
      const scene = {
        buffer,
        pointOffset,
        floorCount: 1,
        surfaceCount: 0,
        total: 1,
        revision: 1,
        etag: '"near-plane-fixture"',
        source: "live",
        metadata: {
          metersPerCell,
          origin: [0, 0],
          span: [200, 200],
          sampleStep,
          rooms: [],
        },
      };
      const initial = createGalleryState("ready");
      const renderer = new RendererController(sceneCanvas, overlayCanvas);
      renderer.setState({
        ...initial,
        view: "three",
        appearance: "photo",
        labelsVisible: false,
        quality: "maximum",
        resources: {
          ...initial.resources,
          scene: { status: "ready", value: scene, problem: null },
        },
      });
      const deadline = performance.now() + 5_000;
      while (renderer.diagnostics().sceneRevision !== scene.revision
        && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const yaw = -Math.PI / 4;
      const pitch = 1.12;
      const pointHeight = 88 * metersPerCell;
      const cameraDirectionY = Math.sin(pitch);
      const forwardDistance = pointHeight / cameraDirectionY;
      const pointX = -(100 - 99.5) * metersPerCell;
      const pointZ = (100 - 99.5) * metersPerCell;
      const cameraDirectionX = Math.sin(yaw) * Math.cos(pitch);
      const cameraDirectionZ = Math.cos(yaw) * Math.cos(pitch);
      // Put the +Z sample neighbor at the camera plane while the source point
      // itself remains just beyond the perspective near clip distance.
      const distance = forwardDistance + cameraDirectionZ * metersPerCell * sampleStep;
      renderer.setCamera({
        yaw,
        pitch,
        distance,
        targetX: pointX - cameraDirectionX * forwardDistance,
        targetZ: pointZ - cameraDirectionZ * forwardDistance,
        orthographic: false,
      }, false);
      await new Promise(resolve => requestAnimationFrame(resolve));
      const gl = sceneCanvas.getContext("webgl2");
      if (!gl) return { mode: "unavailable", error: -1, visiblePixels: 0 };
      gl.finish();
      const pixels = new Uint8Array(sceneCanvas.width * sceneCanvas.height * 4);
      gl.readPixels(0, 0, sceneCanvas.width, sceneCanvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let minX = sceneCanvas.width;
      let maxX = -1;
      let minY = sceneCanvas.height;
      let maxY = -1;
      let visiblePixels = 0;
      for (let index = 0; index < pixels.length / 4; index += 1) {
        if ((pixels[index * 4 + 3] ?? 0) === 0) continue;
        const x = index % sceneCanvas.width;
        const y = Math.floor(index / sceneCanvas.width);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        visiblePixels += 1;
      }
      const result = {
        mode: renderer.diagnostics().mode,
        error: gl.getError(),
        visiblePixels,
        visibleWidth: maxX - minX + 1,
        visibleHeight: maxY - minY + 1,
      };
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return result;
    });
    test.skip(result.mode !== "webgl2", "WebGL2 is unavailable in this browser project");
    expect(result.error).toBe(0);
    expect(result.visiblePixels).toBeGreaterThan(0);
    expect(result.visibleWidth).toBeLessThanOrEqual(2);
    expect(result.visibleHeight).toBeLessThanOrEqual(2);
  });

  test("Auto map detail recovers after sustained fast frames and Maximum ignores slow frames", async ({ page }) => {
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    await page.route("**/auto-quality-contract.js", route => route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }));
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const { RendererController, createGalleryState } = await import("/auto-quality-contract.js");
      // Auto times the renderer's animation frames; this clock sets how far apart they arrive.
      let frameDurationMs = 16;
      let frameClockMs = 0;
      const nativeFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => nativeFrame(() => callback(frameClockMs += frameDurationMs));
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      for (const canvas of [sceneCanvas, overlayCanvas]) {
        // Small, so software GL draws the scene's points in a few milliseconds.
        Object.assign(canvas.style, { position: "absolute", width: "32px", height: "32px" });
        document.body.append(canvas);
      }
      // Auto leaves a scene under 50,000 points whole, so this one can be halved.
      const count = 120_000;
      const metadata = new TextEncoder().encode(JSON.stringify({
        meters_per_cell: 0.05,
        origin_cells: [0, 0],
        span_cells: [200, 200],
        sample_step: 1,
        rooms: [],
      }));
      const pointOffset = 24 + metadata.byteLength;
      const buffer = new ArrayBuffer(pointOffset + count * 8);
      const header = new DataView(buffer);
      new Uint8Array(buffer, 0, 8).set(new TextEncoder().encode("MATIC3D\u0000"));
      header.setUint16(8, 1, true);
      header.setUint16(10, 8, true);
      header.setUint32(12, metadata.byteLength, true);
      header.setUint32(16, count, true);
      header.setUint32(20, 0, true);
      new Uint8Array(buffer, 24, metadata.byteLength).set(metadata);
      const points = new DataView(buffer, pointOffset);
      for (let index = 0; index < count; index += 1) {
        const offset = index * 8;
        points.setUint16(offset, 40 + (index % 12) * 10, true);
        points.setUint16(offset + 2, 40 + Math.floor(index / 12) % 12 * 10, true);
        points.setUint8(offset + 4, 0);
        points.setUint8(offset + 5, 180);
        points.setUint8(offset + 6, 140);
        points.setUint8(offset + 7, 100);
      }
      const scene = {
        buffer,
        pointOffset,
        floorCount: count,
        surfaceCount: 0,
        total: count,
        revision: 1,
        etag: '"auto-quality-fixture"',
        source: "live",
        metadata: {
          metersPerCell: 0.05,
          origin: [0, 0],
          span: [200, 200],
          sampleStep: 1,
          rooms: [],
        },
      };
      const initial = {
        ...createGalleryState("ready"),
        view: "three",
        appearance: "photo",
        labelsVisible: false,
        quality: "auto",
        resources: {
          ...createGalleryState("ready").resources,
          scene: { status: "ready", value: scene, problem: null },
        },
      };
      const renderer = new RendererController(sceneCanvas, overlayCanvas);
      renderer.setState(initial);
      let frames = 0;
      // Only frames that move the camera are timed.
      const frame = async () => {
        renderer.panBy((frames += 1) % 2 ? 1 : -1, 0);
        await new Promise(resolve => nativeFrame(resolve));
        return renderer.diagnostics();
      };
      let diagnostics = renderer.diagnostics();
      for (let attempts = 0; attempts < 100
        && (diagnostics.sceneRevision !== scene.revision || diagnostics.renderedPoints !== count); attempts += 1) {
        diagnostics = await frame();
      }
      const mode = renderer.diagnostics().mode;
      const initialPoints = renderer.diagnostics().renderedPoints;
      frameDurationMs = 34;
      for (let index = 0; index < 2; index += 1) diagnostics = await frame();
      const afterShortSlowRun = diagnostics.renderedPoints;
      // Two slow samples of four frames reduce detail; the first sample may hold earlier frames.
      for (let index = 0; index < 16 && diagnostics.renderedPoints === initialPoints; index += 1) {
        diagnostics = await frame();
      }
      const afterSlow = diagnostics.renderedPoints;

      frameDurationMs = 16;
      for (let index = 0; index < 119; index += 1) diagnostics = await frame();
      const beforeRecoveryThreshold = diagnostics.renderedPoints;
      for (let index = 0; index < 3; index += 1) diagnostics = await frame();
      const afterRecovery = diagnostics.renderedPoints;

      frameDurationMs = 34;
      for (let index = 0; index < 2; index += 1) diagnostics = await frame();
      const afterSecondShortSlowRun = diagnostics.renderedPoints;
      renderer.setState({ ...initial, quality: "maximum" });
      for (let index = 0; index < 24; index += 1) diagnostics = await frame();
      const maximumDuringSlowFrames = diagnostics.renderedPoints;
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      window.requestAnimationFrame = nativeFrame;
      return {
        mode,
        initialPoints,
        afterShortSlowRun,
        afterSlow,
        beforeRecoveryThreshold,
        afterRecovery,
        afterSecondShortSlowRun,
        maximumDuringSlowFrames,
      };
    });
    test.skip(result.mode !== "webgl2", "WebGL2 is unavailable in this browser project");
    expect(result.initialPoints).toBe(120_000);
    expect(result.afterShortSlowRun).toBe(result.initialPoints);
    expect(result.afterSlow).toBeLessThan(result.initialPoints);
    expect(result.beforeRecoveryThreshold).toBe(result.afterSlow);
    expect(result.afterRecovery).toBe(result.initialPoints);
    expect(result.afterSecondShortSlowRun).toBe(result.initialPoints);
    expect(result.maximumDuringSlowFrames).toBe(result.initialPoints);
  });

  test("reports only renderer mode transitions, including context loss and restoration", async ({ page }) => {
    const bundle = await build({
      stdin: {
        contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    await page.route("**/renderer-mode-contract.js", route => route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }));
    await page.goto("/");
    const modes = await page.evaluate(async () => {
      const { RendererController } = await import("/renderer-mode-contract.js");
      const sceneCanvas = document.createElement("canvas");
      const overlayCanvas = document.createElement("canvas");
      document.body.append(sceneCanvas, overlayCanvas);
      const reported = [];
      const renderer = new RendererController(sceneCanvas, overlayCanvas, {
        onMode: mode => reported.push(mode),
      });
      const initialMode = renderer.diagnostics().mode;
      sceneCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      const lostMode = renderer.diagnostics().mode;
      sceneCanvas.dispatchEvent(new Event("webglcontextrestored"));
      const restoredMode = renderer.diagnostics().mode;
      renderer.dispose();
      sceneCanvas.remove();
      overlayCanvas.remove();
      return { reported, initialMode, lostMode, restoredMode };
    });
    test.skip(modes.initialMode !== "webgl2", "WebGL2 is unavailable in this browser project");
    expect(modes).toEqual({
      reported: ["webgl2", "canvas2d", "webgl2"],
      initialMode: "webgl2",
      lostMode: "canvas2d",
      restoredMode: "webgl2",
    });
  });
});
