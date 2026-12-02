import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test("renderer hides a new pose until the read-only scene is replaced", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/pose-readonly.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const { RendererController, createGalleryState } = await import("/pose-readonly.js");
    const scene = document.createElement("canvas"), overlay = document.createElement("canvas");
    for (const canvas of [scene, overlay]) {
      Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
      document.body.append(canvas);
    }
    let markers = 0;
    const context = overlay.getContext("2d"), originalArc = context.arc;
    context.arc = function(x, y, radius, ...rest) {
      if (radius === 7) markers++;
      return originalArc.call(this, x, y, radius, ...rest);
    };
    const renderer = new RendererController(scene, overlay);
    const initial = createGalleryState("ready");
    const state = { ...initial, map: { ...initial.map, exactPose: true },
      resources: { ...initial.resources, pose: { status: "ready", problem: null,
        value: { ...initial.resources.pose.value, position: [1.3, 1.6] } } } };
    const results = [];
    for (const readOnly of [true, false, true]) {
      markers = 0;
      renderer.setState({ ...state, floor: { ...state.floor, readOnly } });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      results.push(markers > 0);
    }
    renderer.dispose();
    return results;
  });
  expect(results).toEqual([false, true, false]);
});

test("rotated zone coordinates match rendered coverage and preserve zoom anchors", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/zone-projection.js", route => route.fulfill({contentType:"text/javascript",body:bundle.outputFiles[0].text}));
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const {RendererController,createGalleryState} = await import("/zone-projection.js");
    const scene = document.createElement("canvas"), overlay = document.createElement("canvas");
    for (const canvas of [scene,overlay]) {
      Object.assign(canvas.style,{position:"absolute",left:"31px",top:"47px",width:"720px",height:"540px"});
      document.body.append(canvas);
    }
    const arcs = [], context = overlay.getContext("2d"), originalArc = context.arc;
    context.arc = function(x,y,...rest) { arcs.push({x,y}); return originalArc.call(this,x,y,...rest); };
    const renderer = new RendererController(scene,overlay);
    const state = createGalleryState("draw"), point = {x:1.3,y:1.6};
    renderer.setState({...state, draw:{...state.draw,circles:[{...point,radius:.2}],outline:null},
      resources:{...state.resources,pose:{status:"empty",value:null,problem:null}}, selection:{...state.selection,roomIds:[]}});
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await frame();
    const bounds = scene.getBoundingClientRect(), results = [];
    for (const yaw of [0,Math.PI/2,-Math.PI/3,Math.PI]) {
      renderer.setCamera({...renderer.camera,yaw,targetX:.15,targetZ:-.1,distance:4});
      arcs.length=0; await frame();
      const rendered=arcs[0], projected=renderer.mapToScreen(point);
      const inverse=renderer.screenToMap(bounds.left+rendered.x,bounds.top+rendered.y);
      const moved=renderer.offsetMapPoint(point,.1,0), movedPixel=renderer.mapToScreen(moved);
      renderer.zoomAt(1.2,bounds.left+projected.x,bounds.top+projected.y);
      const anchored=renderer.mapToScreen(point);
      results.push({yaw,rendered,projected,inverse,movedPixel,anchored});
    }
    renderer.dispose(); return results;
  });
  for (const result of results) {
    expect(result.projected.x).toBeCloseTo(result.rendered.x,4);
    expect(result.projected.y).toBeCloseTo(result.rendered.y,4);
    expect(result.inverse.x).toBeCloseTo(1.3,5);
    expect(result.inverse.y).toBeCloseTo(1.6,5);
    expect(result.movedPixel.x).toBeGreaterThan(result.projected.x);
    expect(result.movedPixel.y).toBeCloseTo(result.projected.y,4);
    expect(result.anchored.x).toBeCloseTo(result.projected.x,3);
    expect(result.anchored.y).toBeCloseTo(result.projected.y,3);
  }
  expect(Math.hypot(results[1].projected.x-results[0].projected.x,results[1].projected.y-results[0].projected.y)).toBeGreaterThan(10);
});

test("zone keyboard creation and point editing stay local and undoable", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "draw" });
  await gallery.getByRole("button", { name: "Points", exact: true }).click();
  const map = gallery.locator(".map-root");
  await map.focus();
  await map.press("ArrowDown"); await map.press("Enter");
  await expect(gallery.locator(".zone-point:not(.zone-midpoint)")).toHaveCount(1);
  await expect(gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true })).toBeDisabled();
  await map.press("ArrowLeft"); await map.press("Enter");
  await map.press("ArrowDown"); await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.outline.closed).toBe(true);
  const before = (await snapshot(page)).draw.outline;
  await gallery.getByRole("button", { name: "Point 1", exact: true }).press("ArrowRight");
  await expect.poll(async () => (await snapshot(page)).draw.outline.points[0].x).toBeCloseTo(before.points[0].x - .02);
  await gallery.getByRole("button", { name: "Delete point 1", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).draw.outline.closed).toBe(false);
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).draw.outline.closed).toBe(true);
});
