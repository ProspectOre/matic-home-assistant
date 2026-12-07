import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";

const CANVAS_TAG = "matic-map-canvas-v4";

const tabletCases = [
  {
    viewport: { width: 1024, height: 768 }, label: "small landscape",
    circles: [{ x: 4.5, y: 3.5, radius: 0.2 }], width: 0.4, depth: 0.4,
  },
  {
    viewport: { width: 768, height: 1024 }, label: "small portrait",
    circles: [{ x: 4.5, y: 3.5, radius: 0.2 }], width: 0.4, depth: 0.4,
  },
  {
    viewport: { width: 1024, height: 768 }, label: "wide landscape",
    circles: [{ x: -5.5, y: 3.5, radius: 0.2 }, { x: 14.5, y: 3.5, radius: 0.2 }], width: 20, depth: 0.4,
  },
  {
    viewport: { width: 768, height: 1024 }, label: "wide portrait",
    circles: [{ x: -5.5, y: 3.5, radius: 0.2 }, { x: 14.5, y: 3.5, radius: 0.2 }], width: 20, depth: 0.4,
  },
];

for (const { viewport, label, circles, width, depth } of tabletCases) {
  test(`area review keeps context around ${label} tablet framing`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw", viewport });
    await gallery.evaluate((element, areaCircles) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({
        ...state,
        draw: {
          ...state.draw,
          circles: areaCircles,
          dirty: true,
          strokeCount: 3,
        },
      });
    }, circles);

    await gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true }).click();
    await expect.poll(async () => gallery.evaluate(
      (element) => element.getWorkspaceSnapshot().workflow,
    )).toBe("areaReview");

    const margins = await gallery.evaluate((element, canvasTag) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const canvas = shell.shadowRoot.querySelector(canvasTag);
      const sceneCanvas = canvas.canvasIdentity().scene;
      const rect = sceneCanvas.getBoundingClientRect();
      const diagnostics = canvas.rendererDiagnostics();
      const points = element.getWorkspaceSnapshot().draw.circles.flatMap((circle) => [
        { x: circle.x - circle.radius, y: circle.y - circle.radius },
        { x: circle.x + circle.radius, y: circle.y + circle.radius },
      ]).map((point) => canvas.rendererController.mapToScreen(point));
      const scale = rect.height / (2 * diagnostics.cameraDistance);
      return {
        left: Math.min(...points.map(({ x }) => x)) / scale,
        right: (rect.width - Math.max(...points.map(({ x }) => x))) / scale,
        top: Math.min(...points.map(({ y }) => y)) / scale,
        bottom: (rect.height - Math.max(...points.map(({ y }) => y))) / scale,
        pixelsPerMeter: diagnostics.topPixelsPerMeter,
        orthographic: canvas.rendererController.camera.orthographic,
      };
    }, CANVAS_TAG);

    expect(margins.orthographic).toBe(true);
    expect(margins.pixelsPerMeter).toBeGreaterThan(0);
    const horizontalContext = Math.max(1, width * 0.06) - 0.01;
    const verticalContext = Math.max(1, depth * 0.06) - 0.01;
    expect(margins.left, "left context").toBeGreaterThanOrEqual(horizontalContext);
    expect(margins.right, "right context").toBeGreaterThanOrEqual(horizontalContext);
    expect(margins.top, "top context").toBeGreaterThanOrEqual(verticalContext);
    expect(margins.bottom, "bottom context").toBeGreaterThanOrEqual(verticalContext);
  });
}
