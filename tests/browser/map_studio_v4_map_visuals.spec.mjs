// The map's contextual camera controls, the room card's place and actions,
// and the last map behind Locating and Map unavailable.
import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY = "matic-map-studio-gallery-v0-4-0";
const PHONE = { width: 390, height: 844 };

async function stage(page, steps, viewport) {
  await page.setViewportSize(viewport);
  // A hash-only change is not a navigation, so leave first: each call mounts afresh.
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#steps=${steps}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  return page.locator(GALLERY);
}

const snapshot = (gallery) => gallery.evaluate((element) => element.getWorkspaceSnapshot());
const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

test("the room card sits clear of the camera steps and offers Clean and Go to room as buttons", async ({ page }) => {
  const gallery = await stage(page, "home-room-card", PHONE);
  const card = gallery.locator(".inspect");
  await expect(card).toBeVisible();
  const camera = gallery.getByRole("toolbar", { name: "Map camera controls", exact: true });
  await expect(camera).toBeVisible();
  expect(overlaps(await card.boundingBox(), await camera.boundingBox())).toBe(false);
  for (const [name, kind] of [["Clean", "ms-btn--primary"], ["Go to room", "ms-btn--secondary"]]) {
    const action = card.getByRole("button", { name, exact: true });
    await expect(action).toHaveClass(new RegExp(kind, "u"));
    expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
});

test("Reset view appears once the map is turned, turns with it and puts the view back", async ({ page }) => {
  const gallery = await stage(page, "ready", { width: 1440, height: 900 });
  const reset = gallery.getByRole("button", { name: "Reset view", exact: true });
  await expect(gallery.getByRole("button", { name: "Rotate left", exact: true })).toBeVisible();
  await expect(reset).toHaveCount(0);
  await gallery.locator(".map-root").focus();
  await page.keyboard.press("]");
  await expect(reset).toBeVisible();
  await expect.poll(() => gallery.locator(".map-root").evaluate((root) => root.style.getPropertyValue("--map-turn")))
    .not.toBe("0rad");
  await reset.click();
  await expect(reset).toHaveCount(0);
  // The button leaves with the turn, so focus goes to the map.
  await expect(gallery.locator(".map-root")).toBeFocused();
  await expect.poll(async () => Math.abs((await snapshot(gallery)).cameras.three.yaw + Math.PI / 4)).toBeLessThan(0.001);
});

test("Reset view follows a view switch, which sets the camera without a camera report", async ({ page }) => {
  const gallery = await stage(page, "ready", { width: 1440, height: 900 });
  const reset = gallery.getByRole("button", { name: "Reset view", exact: true });
  await gallery.locator(".map-root").focus();
  await page.keyboard.press("]");
  await expect(reset).toBeVisible();
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  await gallery.getByRole("button", { name: "2D rooms", exact: true }).click();
  await expect(reset).toHaveCount(0);
  await expect.poll(() => gallery.locator(".map-root").evaluate((root) => root.style.getPropertyValue("--map-turn")))
    .toMatch(/^-?0rad$/u);
  const options = gallery.getByRole("button", { name: "Map options", exact: true });
  if (await options.getAttribute("aria-expanded") !== "true") await options.click();
  await gallery.getByRole("button", { name: "3D", exact: true }).click();
  await expect(reset).toBeVisible();
});

test("on a phone the camera steps float on Home and leave Plans to the View menu", async ({ page }) => {
  let gallery = await stage(page, "ready", PHONE);
  await expect(gallery.getByRole("toolbar", { name: "Map camera controls", exact: true })).toBeVisible();
  gallery = await stage(page, "plan-saved-ordered", PHONE);
  await expect(gallery.locator(".map-root")).toHaveAttribute("data-workflow", "plan");
  await expect(gallery.getByRole("toolbar", { name: "Map camera controls", exact: true })).toHaveCount(0);
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  const steps = gallery.getByRole("group", { name: "Map camera controls", exact: true });
  const before = (await snapshot(gallery)).cameras.three?.yaw ?? null;
  await steps.getByRole("button", { name: "Rotate right", exact: true }).click();
  await expect.poll(async () => (await snapshot(gallery)).cameras.three?.yaw ?? null).not.toBe(before);
});

test("touch keeps only Reset view on the map and the steps in the View menu @mobile", async ({ page }) => {
  const gallery = await stage(page, "ready", PHONE);
  await expect(gallery.getByRole("button", { name: "Rotate left", exact: true })).toBeHidden();
  await gallery.locator(".map-root").focus();
  await page.keyboard.press("PageDown");
  await expect(gallery.getByRole("button", { name: "Reset view", exact: true })).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Lower viewing angle", exact: true })).toBeHidden();
  // The hidden steps hold no tab stop, so Reset view stays reachable.
  await expect(gallery.getByRole("button", { name: "Reset view", exact: true })).toHaveAttribute("tabindex", "0");
  await gallery.getByRole("button", { name: "Map options", exact: true }).click();
  await expect(gallery.getByRole("group", { name: "Map camera controls", exact: true })
    .getByRole("button", { name: "Lower viewing angle", exact: true })).toBeVisible();
});

test("Locating and Map unavailable keep the last map behind the message, dimmed and inert", async ({ page }) => {
  for (const steps of ["full-map-locating", "map-unavailable-retained"]) {
    const gallery = await stage(page, steps, PHONE);
    const scene = gallery.locator(".scene-window");
    await expect(scene).toBeVisible();
    await expect(scene).toHaveAttribute("data-retained", "true");
    await expect(scene).toHaveAttribute("inert", "");
    expect(Number(await scene.evaluate((element) => getComputedStyle(element).opacity))).toBeLessThan(0.5);
    await expect(gallery.locator(".map-message")).toBeVisible();
    const map = gallery.locator(".map-root");
    await expect(map).toHaveAttribute("tabindex", "-1");
    await expect(map).not.toHaveAttribute("aria-keyshortcuts", "Enter");
    // A hidden canvas still has a renderer. The root remains focusable but
    // must not ask that renderer to inspect the stale map.
    await map.evaluate((root) => {
      const renderer = root.getRootNode().host.rendererController;
      renderer.screenToMap = () => {
        root.dataset.staleInspect = "true";
        return null;
      };
    });
    await map.focus();
    await expect(map).toBeFocused();
    await map.press("Enter");
    await expect(map).not.toHaveAttribute("data-stale-inspect", "true");
  }
  const gallery = await stage(page, "map-unavailable", PHONE);
  await expect(gallery.locator(".scene-window")).toBeHidden();
  await expect(gallery.locator(".map-root")).toHaveAttribute("tabindex", "-1");
  await expect(gallery.locator(".map-message")).toBeVisible();
});

test("the cached scene disappears when the last robot is removed", async ({ page }) => {
  const gallery = await stage(page, "map-unavailable-retained", PHONE);
  const scene = gallery.locator(".scene-window");
  await expect(scene).toBeVisible();
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, robotCount: 0, robotConnected: false } });
  });
  await expect(scene).toBeHidden();
  await expect(scene).not.toHaveAttribute("data-retained", "true");
  await expect(gallery.locator(".map-message")).toHaveText("Your map will appear here");

  const map = gallery.locator(".map-root");
  const received = await map.evaluate((root) => {
    const renderer = root.getRootNode().host.rendererController;
    const hits = [];
    renderer.screenToMap = () => { hits.push("point"); return null; };
    renderer.zoomAt = () => { hits.push("zoom"); };
    // Send input to the visible empty map surface, not the hidden scene.
    root.setPointerCapture = () => {};
    root.releasePointerCapture = () => {};
    const pointer = { bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse",
      pointerId: 1, clientX: 10, clientY: 10 };
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      root.dispatchEvent(new PointerEvent(type, pointer));
    }
    root.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 }));
    return hits;
  });
  expect(received).toEqual([]);
  await expect(gallery.locator(".inspect")).toHaveCount(0);
});

test("a camera tools chunk that fails to load says so and offers Try again", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/map_studio_v4/chunks/camera-tools-*.js", (route) => route.abort());
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  const problem = panel.getByRole("alert").filter({ hasText: "Turn and Reset view didn’t load" });
  await expect(problem).toBeVisible();
  await expect(problem.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
});
