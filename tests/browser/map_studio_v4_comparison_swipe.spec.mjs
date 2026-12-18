import { expect, test } from "@playwright/test";

// Saved-map comparison on the interface stage: aligned maps share one view
// with a swipe divider; maps that can't be lined up sit side by side.
const FRAME = "/map-studio-v4-stage-frame";

async function openComparison(page, scenario, hash = "") {
  await page.goto("about:blank");
  await page.goto(`${FRAME}#steps=${scenario}${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  const comparison = page.locator("matic-map-comparison-v4");
  await expect(comparison.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  return comparison;
}

const layerB = (comparison) => comparison.locator(".layer-b");
// The comparison's own status line; each map preview has loading statuses of its own.
const comparisonStatus = (comparison) => comparison.locator(".wrap > .status[role=status]");

async function expectBedroomBecameGuestRoom(comparison) {
  const changes = comparison.getByRole("region", { name: "Room changes" });
  await expect(changes.getByRole("heading")).toHaveText("3 rooms changed");
  await expect(changes.locator(".rooms li")).toHaveText([
    /Kitchen\s*Unchanged/u, /Living room\s*Unchanged/u, /Office\s*Size or shape changed/u, /Bedroom\s*Removed/u, /Guest room\s*Added/u,
  ]);
  await expect(comparison.locator(".changes polygon.removed")).toHaveCount(1);
  await expect(comparison.locator(".changes polygon.added")).toHaveCount(1);
  // Read both outlines in the same frame. The earlier Bedroom is wider
  // than the Guest room that replaced it.
  await expect.poll(() => comparison.locator(".changes").evaluate((svg) => {
    const area = (status) => {
      const box = svg.querySelector(`polygon.${status}`)?.getBBox();
      return box ? box.width * box.height : 0;
    };
    return area("removed") > area("added");
  })).toBe(true);
}

test("aligned maps with changed rooms share one view, outline the changes and list them", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  await expect(comparisonStatus(comparison)).toHaveText("The maps line up and show the same parts of the floor.");
  await expect(comparison.locator(".maps.swipe")).toBeVisible();
  const changes = comparison.getByRole("region", { name: "Room changes" });
  // The stage opens the newer map as Map A; changes still read from the earlier map to the later one.
  await expectBedroomBecameGuestRoom(comparison);
  await expect(changes.locator(".legend li")).toHaveText(["Added", "Removed", "Size or shape changed"]);
  await expect(comparison.locator(".changes polygon")).toHaveCount(3);
  await expect(comparison.locator(".changes")).toHaveAttribute("aria-hidden", "true");
  // The view fills the width it is given rather than a third of it.
  const [maps, wrap] = await Promise.all([comparison.locator(".maps").boundingBox(), comparison.locator(".wrap").boundingBox()]);
  expect(maps.width).toBeGreaterThan(wrap.width - 2);
  // Saved maps never show a live robot position.
  const poses = await comparison.locator(".map-preview").evaluateAll((canvases) => canvases.map((canvas) => canvas.state.resources.pose.value));
  expect(poses).toEqual([null, null]);
});

test("Added and Removed read from the earlier map to the later one in either order", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  await expectBedroomBecameGuestRoom(comparison);
  const [mapA, mapB] = await comparison.evaluate((element) => element.recordIds);
  await comparison.evaluate((element, ids) => { element.recordIds = ids; }, [mapB, mapA]);
  await expect(comparison.getByRole("combobox", { name: "Map A" })).toHaveValue(mapB);
  await expect(comparisonStatus(comparison)).toHaveText("The maps line up and show the same parts of the floor.");
  await expectBedroomBecameGuestRoom(comparison);
});

// Where two absolute floor points land on each map, the scale each map is drawn at, and its own fit.
const views = (comparison) => comparison.locator(".map-preview").evaluateAll((canvases) => canvases.map((canvas) => {
  const renderer = canvas.rendererController;
  return {
    fit: renderer.diagnostics().fitDistance, distance: renderer.camera.distance,
    points: [{ x: 1, y: 1 }, { x: 6, y: 6 }].map((point) => renderer.mapToScreen(point)),
  };
}));

async function expectOneScale(comparison) {
  await expect.poll(async () => {
    const [a, b] = await views(comparison);
    return Math.abs(a.distance - b.distance) < 1e-6
      && a.points.every((point, index) => Math.hypot(point.x - b.points[index].x, point.y - b.points[index].y) < 1);
  }).toBe(true);
}

async function expectAddedRoomInFrame(comparison) {
  await expect.poll(() => comparison.locator(".changes polygon.added").evaluate((polygon) => {
    const { x, y, width, height } = polygon.getBBox();
    const viewport = polygon.ownerSVGElement.getBoundingClientRect();
    return width > 0 && height > 0 && x >= 0 && y >= 0
      && x + width <= viewport.width && y + height <= viewport.height;
  })).toBe(true);
}

test("late renderer bounds frame only the current pair", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  await expectOneScale(comparison);
  const [later, earlier] = await comparison.evaluate((element) => {
    const canvas = element.shadowRoot.querySelector(".map-preview");
    const prototype = Object.getPrototypeOf(canvas.rendererController);
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "sceneFitBounds");
    const set = prototype.setComparisonBounds;
    window.__lateFit = { prototype, descriptor, old: canvas.sceneInstalled, oldScene: canvas.state.resources.scene.value, calls: 0 };
    Object.defineProperty(prototype, "sceneFitBounds", { ...descriptor, get: () => null });
    prototype.setComparisonBounds = function (bounds) {
      if (bounds) window.__lateFit.calls += 1;
      return set.call(this, bounds);
    };
    return element.recordIds;
  });
  await comparison.evaluate((element, ids) => { element.recordIds = ids; }, [earlier, later]);
  await expect(comparison.getByRole("combobox", { name: "Map A" })).toHaveValue(earlier);
  await expect(comparison.locator(".changes polygon")).toHaveCount(3);
  expect(await comparison.evaluate(async (element, first) => {
    const late = window.__lateFit;
    Object.defineProperty(late.prototype, "sceneFitBounds", late.descriptor);
    late.old?.(late.oldScene);
    await Promise.resolve();
    const stale = late.calls;
    const canvas = element.shadowRoot.querySelector(".map-preview");
    if (canvas.state.selection.historyId !== first) throw new Error("Wrong pair installed");
    canvas.sceneInstalled?.(canvas.state.resources.scene.value);
    await Promise.resolve();
    return { stale, current: late.calls };
  }, earlier)).toEqual({ stale: 0, current: 2 });
  await expectOneScale(comparison);
});

test("a smaller Map A leaves the added room in frame at one scale, including after refitting and panning", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  await expect(comparison.locator(".changes polygon")).toHaveCount(3);
  const [later, earlier] = await comparison.evaluate((element) => element.recordIds);
  await comparison.evaluate((element, ids) => { element.recordIds = ids; }, [earlier, later]);
  await expect(comparison.getByRole("combobox", { name: "Map A" })).toHaveValue(earlier);
  await expectBedroomBecameGuestRoom(comparison);
  // Map B has mapped more floor; its added outline must not be clipped by
  // Map A's smaller extent. Reveal all of Map B before checking the room.
  const divider = comparison.getByRole("slider", { name: "Swipe between maps" });
  await divider.focus();
  await page.keyboard.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", "0");
  await expectAddedRoomInFrame(comparison);
  await expectOneScale(comparison);

  await page.setViewportSize({ width: 640, height: 780 });
  await expectAddedRoomInFrame(comparison);
  await expectOneScale(comparison);
  await comparison.getByRole("button", { name: "3D", exact: true }).click();
  await expectAddedRoomInFrame(comparison);
  await expectOneScale(comparison);
  await comparison.getByRole("button", { name: "2D", exact: true }).click();
  await expectAddedRoomInFrame(comparison);

  const [before] = await views(comparison);
  const maps = await comparison.locator(".maps").boundingBox();
  const x = maps.x + maps.width * 0.65;
  const y = maps.y + maps.height * 0.65;
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await views(comparison))[0].distance).toBeLessThan(before.distance);
  await expectOneScale(comparison);

  const roomCenter = () => comparison.locator(".map-preview").nth(1).evaluate((canvas) => {
    const renderer = canvas.rendererController;
    const point = renderer.mapToScreen({ x: 6.55, y: 5.05 });
    const bounds = canvas.getBoundingClientRect();
    return { x: bounds.left + point.x, y: bounds.top + point.y };
  });
  const room = await roomCenter();
  const target = { x: maps.x + maps.width / 2, y: maps.y + maps.height / 2 };
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + target.x - room.x, y + target.y - room.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => {
    const point = await roomCenter();
    return Math.hypot(point.x - target.x, point.y - target.y);
  }).toBeLessThan(3);
  await expectOneScale(comparison);
});

test("the divider moves with the keyboard and the pointer, and opacity fades Map B", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  const divider = comparison.getByRole("slider", { name: "Swipe between maps" });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  await expect(divider).toHaveAttribute("aria-valuetext", "Map A 55%");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "45");
  await page.keyboard.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", "100");
  await expect.poll(() => layerB(comparison).evaluate((node) => getComputedStyle(node).clipPath)).toContain("100%");
  await page.keyboard.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("PageUp");
  await expect(divider).toHaveAttribute("aria-valuenow", "25");

  // A key press slides the divider; measure the grip where it comes to rest.
  await divider.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  const maps = await comparison.locator(".maps").boundingBox();
  const grip = await divider.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(maps.x + maps.width * 0.75, grip.y + grip.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(74);
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(76);

  const opacity = comparison.getByRole("slider", { name: "Map B opacity" });
  await opacity.fill("40");
  await expect.poll(() => layerB(comparison).evaluate((node) => getComputedStyle(node).opacity)).toBe("0.4");
});

test("right to left, the arrow keys still follow the screen", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed", "&dir=rtl");
  const divider = comparison.getByRole("slider", { name: "Swipe between maps" });
  await divider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  // Map A shows from the inline start, which is the right in this direction.
  // The divider slides there; measure it where it comes to rest.
  await divider.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  const [maps, handle] = await Promise.all([comparison.locator(".maps").boundingBox(), divider.boundingBox()]);
  expect(handle.x + handle.width / 2).toBeLessThan(maps.x + maps.width / 2);
});

test("the divider settles without motion under reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  const divider = comparison.getByRole("slider", { name: "Swipe between maps" });
  expect(await divider.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0s");
  expect(await layerB(comparison).evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0s");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await divider.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0.12s");
});

test("forced colours draw the room outlines and divider in system colours", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit does not emulate forced colours.");
  await page.emulateMedia({ forcedColors: "active" });
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison-changed");
  await expect(comparison.locator(".changes polygon")).toHaveCount(3);
  const colours = await comparison.locator(".wrap").evaluate((wrap) => {
    const probe = document.createElement("span");
    probe.style.color = "Highlight";
    wrap.append(probe);
    const highlight = getComputedStyle(probe).color;
    probe.style.color = "CanvasText";
    const text = getComputedStyle(probe).color;
    probe.remove();
    const root = wrap.getRootNode();
    return {
      highlight, text,
      outline: getComputedStyle(root.querySelector(".changes polygon")).stroke,
      line: getComputedStyle(root.querySelector(".divider"), "::before").backgroundColor,
    };
  });
  expect(colours.outline).toBe(colours.highlight);
  expect(colours.line).toBe(colours.text);
});

test("aligned maps with no room changes say so and draw no outlines", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const comparison = await openComparison(page, "history-comparison-same");
  await expect(comparison.getByRole("slider", { name: "Swipe between maps" })).toBeVisible();
  await expect(comparison.getByRole("region", { name: "Room changes" }).getByRole("heading")).toHaveText("No room changes");
  await expect(comparison.locator(".legend")).toHaveCount(0);
  await expect(comparison.locator(".changes polygon")).toHaveCount(0);
});

test("maps that can't be lined up say so once and sit side by side", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const comparison = await openComparison(page, "history-comparison");
  await expect(comparison.getByText("Home Assistant can't line up these maps, so they're shown side by side.")).toHaveCount(1);
  await expect(comparison.locator(".maps.pair")).toBeVisible();
  await expect(comparison.getByRole("slider")).toHaveCount(0);
  const [first, second] = await comparison.locator(".layer").evaluateAll((layers) => layers.map((layer) => layer.getBoundingClientRect().toJSON()));
  expect(second.left).toBeGreaterThan(first.right - 1);
  // Side by side, the pair still uses the whole width.
  const wrap = await comparison.locator(".wrap").boundingBox();
  expect(second.right - first.left).toBeGreaterThan(wrap.width - 2);
});

test("on a phone the aligned view fills the width with the divider in reach @mobile", async ({ page }) => {
  const comparison = await openComparison(page, "history-comparison-changed");
  const [maps, wrap, handle] = await Promise.all([
    comparison.locator(".maps").boundingBox(), comparison.locator(".wrap").boundingBox(),
    comparison.getByRole("slider", { name: "Swipe between maps" }).boundingBox(),
  ]);
  expect(maps.width).toBeGreaterThan(wrap.width - 2);
  expect(handle.width).toBeGreaterThanOrEqual(44);
  expect(handle.height).toBeGreaterThanOrEqual(44);
});

test("on a phone the room change count jumps to the change details @mobile", async ({ page }) => {
  const comparison = await openComparison(page, "history-comparison-changed");
  const count = comparison.getByRole("button", { name: "3 rooms changed", exact: true });
  await expect(count).toBeInViewport();
  expect((await count.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(comparison.getByRole("button", { name: "Close comparison" })).toBeInViewport();
  await expect(comparison.getByRole("slider", { name: "Swipe between maps" })).toBeInViewport();
  await count.click();
  const heading = comparison.getByRole("heading", { name: "3 rooms changed" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});
