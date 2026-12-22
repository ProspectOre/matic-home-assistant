import { expect, test } from "@playwright/test";

const galleryTag = "matic-map-studio-gallery-v0-4-0";

async function home(page, scenario = "home-daily-summary") {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/map-studio-v4-stage-frame#steps=${scenario}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  await page.evaluate(() => {
    window.homeActions = [];
    document.addEventListener("matic-workspace-action", (event) => {
      window.homeActions.push(event.detail.id);
    }, { capture: true });
  });
  return page.locator(galleryTag);
}

for (const [scenario, name, action] of [
  ["home-daily-summary", "Clean everything", "clean-everything"],
  ["cleaning", "Stop cleaning", "stop"],
]) {
  test(`${name} takes one tap from Home at 390 px`, async ({ page }) => {
    const panel = await home(page, scenario);
    await panel.getByRole("button", { name, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.homeActions)).toEqual([action]);
  });
}

test("Home shows the last clean's result and one tap opens that clean", async ({ page }) => {
  const panel = await home(page);
  // The robot's own status stays whole after a low-battery stop.
  await expect(panel.locator(".sheet-grip .now-bar")).toHaveText(/Docked\s*92% battery\s*Last clean/);
  const lastClean = panel.getByRole("button", { name: /^Last clean/ });
  await expect(lastClean).toHaveText(/Low battery · 1 of 3 rooms/);
  // The whole status card opens it.
  const bounds = await panel.locator(".sheet-grip .now-bar").boundingBox();
  expect(bounds.width).toBeGreaterThanOrEqual(350);
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  await page.mouse.click(bounds.x + 48, bounds.y + bounds.height / 2);
  await expect.poll(() => panel.evaluate((gallery) => {
    const { workflow, selection } = gallery.getWorkspaceSnapshot();
    return [workflow, selection.runId];
  })).toEqual(["runs", "run-3"]);
});

test("a tap on Kitchen and a tap on Clean start the one-room clean", async ({ page }) => {
  const panel = await home(page);
  const canvas = panel.locator("matic-map-canvas-v4");
  const point = () => canvas.evaluate((element) => {
    const at = element.rendererController?.mapToScreen({ x: 2, y: 2 });
    const box = element.renderRoot.querySelector(".scene-canvas")?.getBoundingClientRect();
    return at && box ? { x: box.left + at.x, y: box.top + at.y } : null;
  });
  await expect.poll(async () => {
    const first = await point();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    const second = await point();
    return first && second && Math.hypot(first.x - second.x, first.y - second.y) < 0.5;
  }).toBe(true);
  const at = await point();
  await page.mouse.click(at.x, at.y);
  const card = panel.locator(".inspect");
  await expect(card.getByRole("heading", { name: "Kitchen" })).toBeVisible();
  await page.evaluate(() => {
    window.cleanedRooms = [];
    document.addEventListener("matic-workspace-intent", (event) => {
      if (event.detail.type === "clean-inspected-room") window.cleanedRooms.push(event.detail.roomId);
    }, { capture: true });
  });
  await card.getByRole("button", { name: "Clean", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.cleanedRooms)).toEqual(["room-a"]);
});

test("the walkthrough opens the same Kitchen card as a map tap", async ({ page }) => {
  const panel = await home(page, "home-room-card");
  const card = panel.locator(".inspect");
  await expect(card.getByRole("heading", { name: "Kitchen" })).toBeVisible();
});

test("Repeat waits for a recent clean selection at 390 px", async ({ page }) => {
  const panel = await home(page, "home-daily-summary");
  await panel.getByRole("button", { name: /^Repeat last clean/ }).click();
  expect(await page.evaluate(() => window.homeActions)).toEqual([]);
  await panel.locator("[data-repeat-option]").first().click();
  await expect.poll(() => page.evaluate(() => window.homeActions)).toEqual(["repeat-clean"]);
});
