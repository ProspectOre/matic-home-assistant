import { expect, test } from "@playwright/test";

const stage = async (page, step, width, height, font) => {
  await page.setViewportSize({ width, height });
  if (font) await page.addInitScript((size) => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = size; }), font);
  await page.goto(`/map-studio-v4-stage-frame#steps=${step}`);
  await page.waitForFunction(() => document.documentElement.dataset.stageReady === "true");
};
const box = async (locator) => {
  await expect(locator).toBeVisible();
  return locator.boundingBox();
};
const insideWidth = async (locator, width) => {
  const { x, width: own } = await box(locator);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + own).toBeLessThanOrEqual(width);
};

test("the floor menu shows a short floor name whole on a phone, beside Ride along", async ({ page }) => {
  await stage(page, "cleaning", 320, 844);
  const floor = page.getByLabel("Choose floor", { exact: true });
  const fits = await floor.evaluate((select) => {
    const style = getComputedStyle(select);
    const text = document.createElement("canvas").getContext("2d");
    text.font = style.font;
    const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { name: select.selectedOptions[0].textContent.trim(), room, needs: text.measureText(select.selectedOptions[0].textContent.trim()).width };
  });
  expect(fits.name).toBe("House");
  expect(fits.needs).toBeLessThanOrEqual(fits.room);
  const menu = await box(floor);
  const ride = await box(page.getByRole("button", { name: "Ride along", exact: true }));
  expect(menu.x + menu.width).toBeLessThanOrEqual(ride.x);
});

test("Choose a spot and Take photo now stay side by side in a sideways phone's narrow panel", async ({ page }) => {
  await stage(page, "photos", 844, 390);
  const take = await box(page.getByRole("button", { name: "Take photo now" }));
  const choose = await box(page.getByRole("button", { name: "Choose a spot", exact: true }));
  expect(Math.abs(take.y + take.height / 2 - (choose.y + choose.height / 2))).toBeLessThanOrEqual(1);
  expect(take.x).toBeGreaterThan(choose.x + choose.width);
});

test("an area's own name fits beside Back on a sideways phone", async ({ page }) => {
  await stage(page, "area-review-saved", 844, 390);
  const name = page.locator(".panel-heading h2 bdi");
  await expect(name).toHaveText("Entryway");
  expect(await name.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await expect(page.getByRole("button", { name: "Back to Custom areas", exact: true })).toBeVisible();
});

test("a paused plan's Turn on button stays in reach at 400% zoom", async ({ page }) => {
  await stage(page, "plan-run-paused", 320, 256);
  const on = page.locator(".action-reason").getByRole("button", { name: "Turn on", exact: true });
  await insideWidth(on, 320);
  // Playwright refuses a click on a control that is clipped or covered.
  await on.click({ trial: true });
  const plans = await box(page.locator(".ms-tabbar").getByRole("button", { name: "Plans", exact: true }));
  expect(plans.y + plans.height).toBeLessThanOrEqual(257);
});

test("the saved-map comparison keeps Close on screen at very large text", async ({ page }) => {
  await stage(page, "history-comparison-changed", 390, 844, "24px");
  await insideWidth(page.getByRole("button", { name: "Close comparison", exact: true }), 390);
  await insideWidth(page.getByLabel("Map B", { exact: true }), 390);
});
