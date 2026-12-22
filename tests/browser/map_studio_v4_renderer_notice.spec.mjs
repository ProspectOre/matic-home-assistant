import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const ROOM_CATALOG = {
  rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [6, 0], [6, 5], [0, 5]] }],
  plans: [],
  selected_plan: null,
};

test("source renderer explains simplified photographic fallback wherever the photo shows and hides it in 2D rooms @safety", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  const fixture = await installPanelFixture(page, {
    moduleSource: "typescript",
    initialPlanCatalog: ROOM_CATALOG,
  });
  await page.evaluate((panelTag) => {
    document.body.style.margin = "0";
    const panel = window.__panelFixture.createPanel();
    panel.style.width = "100vw";
    panel.style.height = "100vh";
    window.__rendererNoticePanel = panel;
    document.body.append(panel);
  }, fixture.panelTag);

  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => page.evaluate(() =>
    window.__rendererNoticePanel.getWorkspaceSnapshot().resources.scene.status,
  )).toBe("ready");
  const map = panel.locator("matic-map-shell-v4").locator("matic-map-canvas-v4");
  const notice = map.locator(".detail-notice");
  const sceneCanvas = map.locator("canvas.scene-canvas");
  const capability = await sceneCanvas.evaluate((canvas) => {
    const context = canvas.getContext("webgl2");
    return { webgl2: context !== null, loseContext: Boolean(context?.getExtension("WEBGL_lose_context")) };
  });
  if (browserName === "chromium") {
    expect(capability, "Chromium must exercise actual WebGL loss and restoration").toEqual({ webgl2: true, loseContext: true });
  } else {
    test.skip(!capability.webgl2 || !capability.loseContext, `${browserName} does not expose WEBGL_lose_context`);
  }
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics()?.mode)).toBe("webgl2");
  await expect(notice).toHaveCount(0);

  await page.evaluate(() => {
    const context = window.__rendererNoticePanel.shadowRoot
      .querySelector("matic-map-shell-v4").shadowRoot.querySelector("matic-map-canvas-v4")
      .shadowRoot.querySelector("canvas.scene-canvas").getContext("webgl2");
    window.__rendererNoticeExtension = context.getExtension("WEBGL_lose_context");
    window.__rendererNoticeExtension.loseContext();
  });
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics()?.mode)).toBe("canvas2d");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("simplified map");

  // Choosing rooms keeps the same photo, so the notice stays with it. Room
  // colors draw no photo, so there it has nothing to explain.
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await expect.poll(() => page.evaluate(() =>
    window.__rendererNoticePanel.getWorkspaceSnapshot().resources.plans.status,
  )).toBe("ready");
  await panel.getByRole("checkbox", { name: "Kitchen", exact: true }).check();
  const choose = async (name) => {
    await map.getByRole("button", { name: "Map options", exact: true }).click();
    await map.getByRole("button", { name, exact: true }).click();
  };
  await expect(notice).toBeVisible();
  await choose("2D rooms");
  await expect(notice).toHaveCount(0);
  await choose("3D");
  await expect(notice).toBeVisible();

  await page.evaluate(() => window.__rendererNoticeExtension.restoreContext());
  await expect.poll(() => map.evaluate((element) => element.rendererDiagnostics()?.mode)).toBe("webgl2");
  await expect(notice).toHaveCount(0);
});
