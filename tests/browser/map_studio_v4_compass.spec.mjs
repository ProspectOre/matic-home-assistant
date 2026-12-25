// The two buttons under Map options: the compass, which only straightens, and
// 2D/3D, which only changes the view.
import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY = "matic-map-studio-gallery-v0-4-0";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

async function stage(page, steps, viewport) {
  await page.setViewportSize(viewport);
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#steps=${steps}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  const gallery = page.locator(GALLERY);
  const map = gallery.locator("matic-map-canvas-v4").first();
  return {
    gallery,
    map,
    compass: map.getByRole("button", { name: "Straighten map", exact: true }),
    flat: map.getByRole("button", { name: "Switch to 2D", exact: true }),
    solid: map.getByRole("button", { name: "Switch to 3D", exact: true }),
    camera: () => map.evaluate((element) => element.rendererController.camera),
    zoom: () => map.evaluate((element) => {
      const { fitDistance, cameraDistance } = element.rendererDiagnostics();
      return fitDistance / cameraDistance;
    }),
    move: (yaw, pitch, zoom = 1) => map.evaluate((element, [x, y, factor]) => {
      element.rendererController.zoomAt(factor);
      element.rendererController.panBy(20, 10);
      element.rendererController.orbitBy(x, y);
    }, [yaw, pitch, zoom]),
  };
}

const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const needleTurn = (compass) => compass.locator("svg").evaluate((dial) =>
  Number(/rotate\((-?[\d.]+)rad\)/u.exec(dial.getAttribute("style"))[1]));

// The compass reads straight a frame or two before the map lands on exactly 0.
const landed = (camera) => expect.poll(async () => (await camera()).yaw).toBeCloseTo(0, 5);

test("a mouse turns the map, the compass points with it, and one press straightens it in place", async ({ page }) => {
  const { map, compass, flat, camera, zoom } = await stage(page, "ready", DESKTOP);
  await expect(compass).toHaveAttribute("aria-disabled", "true");
  await expect(compass).toHaveAttribute("title", "The map is straight");
  await map.evaluate((element) => element.rendererController.zoomAt(1.6));
  const box = await map.boundingBox();
  await page.mouse.move(box.x + 300, box.y + 400);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + 460, box.y + 450, { steps: 4 });
  await page.mouse.up({ button: "right" });
  const turned = await camera();
  expect(turned.yaw).toBeGreaterThan(0.5);
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  await expect.poll(async () => await needleTurn(compass) - turned.yaw).toBeCloseTo(0, 2);
  const before = await zoom();
  await compass.click();
  await expect(compass).toHaveAttribute("aria-disabled", "true");
  await landed(camera);
  const straight = await camera();
  expect(straight.pitch).toBeCloseTo(1.12, 5);
  expect(straight.orthographic).toBe(false);
  expect([straight.targetX, straight.targetZ]).toEqual([turned.targetX, turned.targetZ]);
  expect(await zoom()).toBeCloseTo(before, 5);
  await expect(flat).toBeVisible();
  await expect(compass).toBeFocused();
});

test("2D/3D keeps the turn, place and zoom, and remembers the 3D tilt", async ({ page }) => {
  const { compass, flat, solid, camera, zoom, move } = await stage(page, "ready", DESKTOP);
  await move(90, 40, 2);
  const three = await camera();
  const closeness = await zoom();
  await flat.click();
  await expect(solid).toBeFocused();
  const top = await camera();
  expect(top.orthographic).toBe(true);
  expect(top.yaw).toBeCloseTo(three.yaw, 4);
  expect(top.targetX).toBeCloseTo(three.targetX, 4);
  expect(top.targetZ).toBeCloseTo(three.targetZ, 4);
  expect(Math.abs(await zoom() - closeness)).toBeLessThan(0.02);
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  await solid.click();
  await expect(flat).toBeVisible();
  const back = await camera();
  expect(back.yaw).toBeCloseTo(three.yaw, 4);
  expect(back.pitch).toBeCloseTo(three.pitch, 4);
  // Straightening in 2D stays in 2D, and 3D opens just as straight.
  await flat.click();
  await compass.click();
  await landed(camera);
  await expect(solid).toBeVisible();
  await solid.click();
  expect((await camera()).yaw).toBeCloseTo(0, 4);
});

test("a tilt alone can be straightened, at once under reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { map, compass, camera } = await stage(page, "ready", DESKTOP);
  await map.locator(".map-root").focus();
  await page.keyboard.press("PageDown");
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  const pitch = await compass.evaluate((button) => {
    button.click();
    return button.getRootNode().host.rendererController.camera.pitch;
  });
  expect(pitch).toBeCloseTo(1.12, 5);
  expect((await camera()).yaw).toBe(0);
});

test("both buttons work while the map is being verified and its camera isn't saved", async ({ page }) => {
  const { map, compass, camera, move, zoom } = await stage(page, "ready", DESKTOP);
  await map.evaluate(async (element) => {
    // What the store does without a verified map: it leaves its state as it was.
    element.addEventListener("matic-workspace-intent", (event) => {
      if (event.detail.type === "set-camera") event.stopImmediatePropagation();
    }, { capture: true });
    element.state = { ...element.state, coherence: "verifying" };
    await element.updateComplete;
  });
  await move(100, 0, 1.6);
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  await expect.poll(async () => await needleTurn(compass) - (await camera()).yaw).toBeCloseTo(0, 2);
  const before = await camera();
  const closeness = await zoom();
  for (const view of ["top", "three"]) {
    const after = await map.evaluate(async (element, next) => {
      element.state = { ...element.state, view: next };
      await element.updateComplete;
      return element.rendererController.camera;
    }, view);
    expect(after.orthographic).toBe(view === "top");
    for (const key of ["yaw", "targetX", "targetZ"]) expect(after[key], `${view} ${key}`).toBeCloseTo(before[key], 4);
    expect(Math.abs(await zoom() - closeness)).toBeLessThan(0.02);
  }
  await compass.click();
  await landed(camera);
  await expect(compass).toHaveAttribute("aria-disabled", "true");
});

test("a gesture during the straightening takes over", async ({ page }) => {
  const { map, compass, camera, move } = await stage(page, "ready", DESKTOP);
  await move(200, 0);
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  await map.evaluate(async (element) => {
    element.shadowRoot.querySelector("[data-compass]").click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    element.rendererController.setCamera({ ...element.rendererController.camera, yaw: 0.9 });
  });
  await page.waitForTimeout(350);
  expect((await camera()).yaw).toBeCloseTo(0.9, 5);
});

test("Map options turns 2D and 3D by press and tilts only 3D", async ({ page }) => {
  const { map, solid, camera } = await stage(page, "ready", DESKTOP);
  const options = map.getByRole("button", { name: "Map options", exact: true });
  await options.click();
  const steps = map.getByRole("group", { name: "Map camera controls", exact: true });
  await expect(steps).toHaveText(/^\s*Turn\s*Tilt\s*$/u);
  await steps.getByRole("button", { name: "Raise viewing angle", exact: true }).click();
  expect((await camera()).pitch).toBeGreaterThan(1.2);
  await map.getByRole("button", { name: "2D photo", exact: true }).click();
  await expect(solid).toBeVisible();
  await options.click();
  await expect(steps).toHaveText(/^\s*Turn\s*$/u);
  const before = await camera();
  await steps.getByRole("button", { name: "Rotate right", exact: true }).click();
  const after = await camera();
  expect(after.yaw).toBeGreaterThan(0.2);
  expect([after.targetX, after.targetZ]).toEqual([before.targetX, before.targetZ]);
  await page.keyboard.press("Escape");
  await map.locator(".map-root").focus();
  await page.keyboard.press("[");
  expect((await camera()).yaw).toBeLessThan(after.yaw);
  // 2D has no tilt, so its keys leave a fitted map fitted.
  const fitted = () => map.evaluate((element) => element.rendererDiagnostics().fitActive);
  await map.evaluate((element) => element.rendererController.fit());
  await page.keyboard.press("PageUp");
  expect(await fitted()).toBe(true);
});

test("drawing shows only a compass, only once a trackpad twist turned the map", async ({ page }) => {
  const { gallery, map, compass, flat, solid, camera } = await stage(page, "draw", DESKTOP);
  const circles = () => gallery.evaluate((element) => element.getWorkspaceSnapshot().draw.circles);
  const drawn = await circles();
  await expect(map.locator(".map-root")).toHaveAttribute("data-workflow", "draw");
  for (const button of [compass, flat, solid]) await expect(button).toHaveCount(0);
  await map.locator(".map-root").evaluate((root) => {
    for (const [type, rotation] of [["gesturestart", 0], ["gesturechange", 35], ["gestureend", 35]]) {
      root.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }),
        { scale: 1, rotation, clientX: 260, clientY: 220 }));
    }
  });
  await expect(compass).toBeVisible();
  await expect(solid).toHaveCount(0);
  await compass.click();
  await expect(compass).toHaveCount(0);
  await landed(camera);
  await expect(map.locator(".map-root")).toBeFocused();
  expect(await circles()).toEqual(drawn);
});

test("both buttons work during Ride along: the map stays straight as the robot turns", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const map = panel.locator("matic-map-canvas-v4");
  const mode = () => panel.evaluate((element) => element.getWorkspaceSnapshot().followMode);
  const camera = () => map.evaluate((element) => element.rendererController.camera);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.exactPose)).toBe(true);
  // A second of the robot's clock for each sample; it turns a little on every one.
  await page.evaluate(() => {
    const fixture = window.__panelFixture;
    const [x, y] = document.querySelector(fixture.panelTag).getWorkspaceSnapshot().resources.pose.value.position;
    let step = 0;
    let heading = 0;
    const observed = Math.floor(Date.now() / 1000) + 5;
    window.__turnRobot = (by = 0.4) => {
      step += 1;
      heading += by;
      fixture.pushPose([x + (step % 2 ? 0.1 : 0.2), y], { observed_at: observed + step, heading });
    };
    window.__turnRobot();
    window.__turnRobot();
  });
  await map.locator("[data-follow-map]").click();
  await expect.poll(mode).toBe("ride");
  const compass = map.getByRole("button", { name: "Straighten map", exact: true });
  await expect(compass).toHaveAttribute("aria-disabled", "false");
  await expect.poll(async () => Math.abs(await needleTurn(compass) - (await camera()).yaw)).toBeLessThan(0.02);
  await compass.click();
  await expect(compass).toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() => window.__turnRobot());
  await page.waitForTimeout(1200);
  expect((await camera()).yaw).toBe(0);
  expect(await mode()).toBe("ride");

  const flat = map.getByRole("button", { name: "Switch to 2D", exact: true });
  const solid = map.getByRole("button", { name: "Switch to 3D", exact: true });
  const turn = () => map.evaluate((element) => element.rendererController.orbitBy(100, 0));
  const show = async (button, next, orthographic) => {
    // A fresh position without a turn: following needs a current one.
    await page.evaluate(() => window.__turnRobot(0));
    await button.click();
    await expect.poll(mode).toBe(next);
    await expect.poll(async () => (await camera()).orthographic).toBe(orthographic);
    await page.waitForTimeout(1200);
    return (await camera()).yaw;
  };
  // Straight in 3D is straight in 2D, and back.
  expect(await show(flat, "follow", true)).toBe(0);
  expect(await show(solid, "ride", false)).toBe(0);
  // A turn made in 2D opens in 3D, and one made in 3D opens in 2D.
  await show(flat, "follow", true);
  await turn();
  expect(await show(solid, "ride", false)).toBeCloseTo(0.6, 2);
  await turn();
  expect(await show(flat, "follow", true)).toBeCloseTo(1.2, 2);
  // Straightened in 2D, it opens straight in 3D and stays so as Matic turns.
  await compass.click();
  expect(await show(solid, "ride", false)).toBe(0);
  await page.evaluate(() => window.__turnRobot());
  await page.waitForTimeout(1200);
  expect((await camera()).yaw).toBe(0);
});

test("on a phone the buttons clear the other controls, and a task's small map keeps only a needed compass", async ({ page }) => {
  for (const [steps, viewport] of [["home-room-card", PHONE], ["cleaning", { width: 320, height: 568 }], ["ready", { width: 844, height: 390 }]]) {
    const { map, compass, flat, move } = await stage(page, steps, viewport);
    await move(60, 0);
    const boxes = [];
    for (const button of [compass, flat]) {
      await expect(button, steps).toBeVisible();
      const box = await button.boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      boxes.push(box);
    }
    for (const selector of [".map-context", "[data-map-menu]", "[data-follow-map]", ".inspect"]) {
      const other = map.locator(selector);
      if (await other.count()) boxes.push(await other.first().boundingBox());
    }
    boxes.forEach((first, index) => boxes.slice(index + 1).forEach((second) =>
      expect(overlaps(first, second), `${steps} ${JSON.stringify([first, second])}`).toBe(false)));
  }
  for (const steps of ["plan-saved-ordered", "history-detail"]) {
    const { map, compass, flat, solid, move } = await stage(page, steps, PHONE);
    await expect(map.locator("[data-map-menu]")).toBeVisible();
    for (const button of [compass, flat, solid]) await expect(button, steps).toHaveCount(0);
    await move(60, 0);
    await expect(compass, steps).toBeVisible();
    const chip = map.locator(".map-rail > .ms-chip");
    if (await chip.count()) expect(overlaps(await chip.boundingBox(), await compass.boundingBox())).toBe(false);
    await compass.click();
    await expect(compass, steps).toHaveCount(0);
  }
});

test("a tap on the buttons straightens and flattens the map, and never picks a room @mobile", async ({ page }) => {
  const { map, compass, flat, solid, camera, move } = await stage(page, "ready", PHONE);
  await move(120, 0);
  await compass.tap();
  await expect(compass).toHaveAttribute("aria-disabled", "true");
  await flat.tap();
  await expect(solid).toBeVisible();
  expect((await camera()).orthographic).toBe(true);
  await expect(map.locator(".inspect")).toHaveCount(0);
});
