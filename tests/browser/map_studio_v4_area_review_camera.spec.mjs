import { expect, test } from "@playwright/test";
import { loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";

const canvasOf = (gallery) => gallery.locator("matic-map-canvas-v4");
const viewport = { width: 1024, height: 768 };
const LARGE = [{ x: 4.5, y: 3.5, radius: 1.5 }];
const SMALL = [{ x: 4.5, y: 3.5, radius: 0.2 }];

const camera = (gallery) => canvasOf(gallery).evaluate((canvas) => {
  const { yaw, pitch, distance, targetX, targetZ, orthographic } = canvas.rendererController.camera;
  return { yaw, pitch, distance, targetX, targetZ, orthographic, fit: canvas.rendererDiagnostics().fitActive };
});
/** The area's box on screen, and the room left around it, in CSS pixels. */
const areaOnScreen = (gallery) => canvasOf(gallery).evaluate((canvas) => {
  const rect = canvas.canvasIdentity().scene.getBoundingClientRect();
  const points = canvas.state.draw.circles.flatMap(({ x, y, radius }) => [[-1, -1], [-1, 1], [1, -1], [1, 1]]
    .map(([dx, dy]) => canvas.rendererController.mapToScreen({ x: x + dx * radius, y: y + dy * radius })));
  const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { size: Math.max(right - left, bottom - top), room: Math.min(left, top, rect.width - right, rect.height - bottom) };
});
const overlayAlpha = (gallery, x, y) => canvasOf(gallery).locator(".overlay-canvas").evaluate((canvas, at) => {
  const ratio = canvas.width / canvas.getBoundingClientRect().width;
  return canvas.getContext("2d").getImageData(Math.round(at.x * ratio), Math.round(at.y * ratio), 1, 1).data[3];
}, { x, y });

/** The household's map in `view`, with an area drawn and ready to name. */
const drawn = async (page, { view, circles, size = viewport }) => {
  const gallery = await loadGallery(page, { scenario: "ready", viewport: size });
  await gallery.evaluate((element, choice) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), view: choice });
  }, view);
  await expect.poll(async () => (await camera(gallery)).orthographic).toBe(view === "top");
  // The panel takes its height a frame after the page loads, and the map fits again.
  let home = null;
  await expect.poll(async () => {
    const was = home;
    home = await camera(gallery);
    return was?.distance === home.distance;
  }, "the household's map has settled").toBe(true);
  await gallery.evaluate((element, areaCircles) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, workflow: "draw", draw: { ...state.draw, circles: areaCircles, dirty: true, strokeCount: 1 } });
  }, circles);
  await expect.poll(async () => (await camera(gallery)).orthographic).toBe(true);
  return { gallery, home };
};
const review = async (page, gallery) => {
  await gallery.locator(".action-bar").getByRole("button", { name: /^(Name and save|Done|Review area)$/ }).click();
  await expect.poll(async () => (await snapshot(page)).workflow).toBe("areaReview");
};

for (const view of ["three", "top"]) {
  test(`an area that shows on the household's ${view === "three" ? "3D" : "2D"} map is reviewed there, undimmed and unmoved`, async ({ page }) => {
    const { gallery, home } = await drawn(page, { view, circles: LARGE });
    await review(page, gallery);
    await expect.poll(() => camera(gallery)).toEqual(home);
    expect((await areaOnScreen(gallery)).size).toBeGreaterThanOrEqual(64);
    expect(await overlayAlpha(gallery, 4, 4), "nothing dims the map").toBe(0);
    // It is the household's own map, so its view can still be changed.
    await expect(canvasOf(gallery).getByRole("button", { name: "Map options", exact: true })).toBeVisible();
  });
}

for (const { view, size, label } of [
  { view: "three", size: viewport, label: "3D landscape" },
  { view: "top", size: viewport, label: "2D landscape" },
  { view: "top", size: { width: 768, height: 1024 }, label: "2D portrait" },
  { view: "three", size: { width: 390, height: 844 }, label: "3D phone" },
]) {
  test(`a small area brings the ${label} map closer without turning it, and leaving gives the view back`, async ({ page }) => {
    const { gallery, home } = await drawn(page, { view, circles: SMALL, size });
    const cameras = (await snapshot(page)).cameras;
    await review(page, gallery);
    await expect.poll(async () => (await camera(gallery)).distance).toBeLessThan(home.distance * 0.8);
    const near = await camera(gallery);
    expect([near.yaw, near.pitch, near.orthographic]).toEqual([home.yaw, home.pitch, home.orthographic]);
    const area = await areaOnScreen(gallery);
    // Room around it shows which part of the home it is in.
    expect(area.room).toBeGreaterThan(area.size);
    expect((await snapshot(page)).cameras, "the closer view is not saved").toEqual(cameras);
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "none" });
    });
    await expect.poll(async () => (await camera(gallery)).fit).toBe(true);
    // On a phone the panel gives its height back a frame later, and the map fits again.
    await expect.poll(async () => Math.abs((await camera(gallery)).distance - home.distance)).toBeLessThan(0.5);
  });
}

test("a map update during a review keeps the closer view on screen and out of the saved one", async ({ page }) => {
  const { gallery, home } = await drawn(page, { view: "three", circles: SMALL });
  await review(page, gallery);
  await expect.poll(async () => (await camera(gallery)).distance).toBeLessThan(home.distance * 0.8);
  const near = await camera(gallery);
  const { revision, zoom } = await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot(), { scene } = state.resources;
    const value = { ...scene.value, revision: scene.value.revision + 1, buffer: scene.value.buffer.slice(0) };
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, scene: { ...scene, value } } });
    return { revision: value.revision, zoom: state.cameras.three?.zoom ?? 1 };
  });
  await expect.poll(() => canvasOf(gallery).evaluate((canvas) => canvas.rendererDiagnostics().sceneRevision)).toBe(revision);
  expect((await camera(gallery)).distance).toBeCloseTo(near.distance, 1);
  expect((await snapshot(page)).cameras.three?.zoom ?? 1).toBeCloseTo(zoom, 2);
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "none" });
  });
  await expect.poll(async () => (await camera(gallery)).distance).toBeCloseTo(home.distance, 0);
});

for (const { view, y } of [{ view: "top", y: 0.8 }, { view: "top", y: 6 }, { view: "three", y: 0.8 }, { view: "three", y: 6 }]) {
  test(`a phone's panel never covers the area it names (${view}, ${y} m)`, async ({ page }) => {
    const { gallery } = await drawn(page, { view, circles: [{ x: 4.5, y, radius: 0.9 }], size: { width: 390, height: 844 } });
    const height = () => canvasOf(gallery).evaluate((canvas) => canvas.canvasIdentity().scene.getBoundingClientRect().height);
    const before = await height();
    await review(page, gallery);
    // The review's panel is taller than drawing's, so the map gets shorter.
    await expect.poll(height).toBeLessThan(before - 50);
    let last = -1;
    await expect.poll(async () => { const was = last; last = await height(); return last === was; }, "the panel has settled").toBe(true);
    await expect.poll(async () => (await areaOnScreen(gallery)).room).toBeGreaterThanOrEqual(0);
  });
}

test("an area outside the zoomed-in map comes into view", async ({ page }) => {
  const { gallery } = await drawn(page, { view: "three", circles: LARGE });
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "none" });
  });
  await canvasOf(gallery).evaluate((canvas) => {
    const at = canvas.rendererController.camera;
    canvas.rendererController.setCamera({ ...at, distance: at.distance / 5, targetX: 6, targetZ: -5 });
  });
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "areaReview" });
  });
  await expect.poll(async () => (await areaOnScreen(gallery)).room).toBeGreaterThan(0);
  // Switching to 2D, zoomed in elsewhere before, brings it into view there too.
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, view: "top",
      cameras: { ...state.cameras, top: { yaw: 0, pitch: Math.PI / 2 - 0.018, zoom: 5, targetX: 6, targetZ: -5 } } });
  });
  await expect.poll(async () => (await camera(gallery)).orthographic).toBe(true);
  await expect.poll(async () => (await areaOnScreen(gallery)).room).toBeGreaterThan(0);
  expect((await snapshot(page)).cameras.top.zoom, "the closer view is not saved").toBe(5);
});
