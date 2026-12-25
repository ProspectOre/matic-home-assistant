import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// Activity's clean rows end with the robot's small map of that clean.

const robotId = (index) => `robot-${String(index).padStart(20, "0")}`;

/** Robot cleans, newest first; `missing` ones have no picture on the robot. */
async function openActivity(page, { missing = [], busy = false, count = 40 } = {}) {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(async ({ gone, busy, count }) => {
    window.robotBusy = busy;
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 400 });
    const draw = canvas.getContext("2d");
    for (const [color, ...box] of [["#dde1e4", 20, 20, 280, 360], ["#409f9f", 32, 36, 128, 150],
      ["#a04789", 172, 36, 116, 150], ["#283875", 32, 200, 150, 168]]) {
      draw.fillStyle = color;
      draw.fillRect(...box);
    }
    const picture = await new Promise((resolve) => { canvas.toBlob(resolve, "image/webp"); });
    window.__runHistory = {
      entry_id: "synthetic-entry", robot_history: true,
      runs: Array.from({ length: count }, (_, index) => {
        const id = `robot-${String(index).padStart(20, "0")}`;
        const day = new Date(Date.UTC(2026, 9, 29) - index * 86_400_000).toISOString().slice(0, 10);
        return { id, source: "robot", started_at: `${day}T16:00:00Z`, ended_at: `${day}T16:30:00Z`, plan_name: null,
          outcome: "finished", ending: "finished", rooms: [{ name: "Office", result: "completed" }],
          areas: [], trail: null, thumbnail: id };
      }),
    };
    window.pictureReads = [];
    const panel = window.__panelFixture.createPanel();
    const fetchWithAuth = panel.hass.fetchWithAuth;
    panel.hass = { ...panel.hass, fetchWithAuth: async (path, options) => {
      if (!path.includes("/run_thumbnail/")) return fetchWithAuth(path, options);
      const id = path.split("/").at(-1);
      window.pictureReads.push(id);
      if (window.robotBusy) return new Response("", { status: 503 });
      return gone.includes(id) ? new Response("", { status: 404 })
        : new Response(picture, { headers: { "Content-Type": "image/webp" } });
    } };
    document.body.append(panel);
  }, { gone: missing, busy, count });
  const panel = page.locator(panelTag);
  await spaceTab(panel, "Activity").click();
  await panel.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  return panel;
}

const pictureOf = (panel, index) => panel.locator(`[data-run="${robotId(index)}"] matic-run-picture-v4 img`);

test("each clean's row shows its map, read only once the row is on screen @mobile", async ({ page }) => {
  const panel = await openActivity(page);
  await expect(pictureOf(panel, 0)).toBeVisible();
  // The 320 by 400 picture turns to face the way the map does.
  await expect.poll(() => pictureOf(panel, 0).evaluate((image) => image.naturalWidth)).toBe(400);
  const reads = () => page.evaluate(() => window.pictureReads);
  expect(await reads()).not.toContain(robotId(39));
  await expect(pictureOf(panel, 39)).toHaveCount(0);

  await panel.locator(`[data-run="${robotId(39)}"]`).scrollIntoViewIfNeeded();
  await expect(pictureOf(panel, 39)).toBeVisible();
  // Every picture is read once, however often its row comes back.
  await panel.locator(`[data-run="${robotId(0)}"]`).scrollIntoViewIfNeeded();
  await expect(pictureOf(panel, 0)).toBeVisible();
  const all = await reads();
  expect(new Set(all).size).toBe(all.length);
});

test("a row seen again keeps its picture while later cleans load theirs", async ({ page }) => {
  // The timeline shows fifty rows, and sixty pictures are kept.
  const panel = await openActivity(page, { count: 110 });
  const reads = (index) => page.evaluate((id) => window.pictureReads.filter((read) => read === id).length, robotId(index));
  const see = async (index) => {
    await panel.locator(`[data-run="${robotId(index)}"]`).scrollIntoViewIfNeeded();
    await expect(pictureOf(panel, index)).toBeVisible();
  };
  for (let index = 0; index < 50; index += 1) await see(index);
  await see(0);
  await panel.getByRole("button", { name: "Show more" }).click();
  for (let index = 50; index < 75; index += 1) await see(index);
  await see(0);
  await see(10);
  expect(await reads(0)).toBe(1);
  expect(await reads(10)).toBe(2);
});

test("an open clean shows its large map instead, and the row still has a plain name", async ({ page }) => {
  const panel = await openActivity(page);
  const row = panel.locator(`[data-run="${robotId(1)}"]`);
  await expect(pictureOf(panel, 1)).toBeVisible();
  await expect(row).toHaveAccessibleName(/Office/);
  await expect(row.getByRole("img")).toHaveCount(0);
  await row.click();
  await expect(row.locator("matic-run-picture-v4")).toHaveCount(0);
  await expect(panel.getByRole("img", { name: "The robot's map of this clean" })).toBeVisible();
  await row.click();
  await expect(pictureOf(panel, 1)).toBeVisible();
  expect((await page.evaluate(() => window.pictureReads)).filter((id) => id === robotId(1))).toHaveLength(1);
});

test("a clean without a picture keeps its text in line and is not asked for again", async ({ page }) => {
  const panel = await openActivity(page, { missing: [robotId(1)] });
  await expect(pictureOf(panel, 0)).toBeVisible();
  await expect(pictureOf(panel, 2)).toBeVisible();
  await expect(pictureOf(panel, 1)).toHaveCount(0);
  const width = (index) => panel.locator(`[data-run="${robotId(index)}"] .ms-row__body`).evaluate((body) => body.offsetWidth);
  expect(await width(1)).toBe(await width(2));
  await panel.locator(`[data-run="${robotId(39)}"]`).scrollIntoViewIfNeeded();
  await panel.locator(`[data-run="${robotId(1)}"]`).scrollIntoViewIfNeeded();
  await expect(pictureOf(panel, 0)).toBeVisible();
  expect((await page.evaluate(() => window.pictureReads)).filter((id) => id === robotId(1))).toHaveLength(1);
});

test("rows in view ask again a minute after the robot was busy, but not for a picture it doesn't have", async ({ page }) => {
  await page.clock.install();
  const panel = await openActivity(page, { missing: [robotId(1)], busy: true });
  const reads = (index) => page.evaluate((id) => window.pictureReads.filter((read) => read === id).length, robotId(index));
  await expect.poll(() => reads(2)).toBe(1);
  await page.clock.runFor(60_500);
  await expect.poll(() => reads(2)).toBe(2);
  await expect(pictureOf(panel, 2)).toHaveCount(0);
  await page.evaluate(() => { window.robotBusy = false; });
  await page.clock.runFor(60_500);
  await expect(pictureOf(panel, 2)).toBeVisible();
  await expect(pictureOf(panel, 3)).toBeVisible();
  const asked = await reads(1);
  await page.clock.runFor(130_000);
  expect(await reads(1)).toBe(asked);
  await expect(pictureOf(panel, 1)).toHaveCount(0);
});

test("a clean's picture survives large text on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const panel = await openActivity(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "28px"; });
  const row = panel.locator(`[data-run="${robotId(0)}"]`);
  await expect(pictureOf(panel, 0)).toBeVisible();
  expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
