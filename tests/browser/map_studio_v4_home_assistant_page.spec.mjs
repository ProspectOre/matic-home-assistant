// Matic Map as Home Assistant's page shows it: a 14px root font, Home
// Assistant's own colours, and lazy chunks that arrive after the first paint.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { loadGallery, settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const ENTRY = new URL("../../custom_components/matic_robot/map_studio_v4/index.js", import.meta.url);

test("the column beside the map has its spacing before any lazy chunk arrives", async ({ page }) => {
  const startup = (await readFile(ENTRY, "utf8")).match(/chunk-\w+\.js/gu);
  expect(startup).not.toBeNull();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/map_studio_v4/chunks/*.js", async (route) => {
    if (!startup.some((name) => route.request().url().endsWith(name))) await held;
    await route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const column = panel.locator(".workflow");
  await expect(column).toBeVisible();
  const spacing = () => column.evaluate((element) => {
    const body = getComputedStyle(element.querySelector(".workflow-body"));
    return { padding: getComputedStyle(element).padding, scroll: body.overflowY };
  });
  expect(await spacing()).toEqual({ padding: "14px", scroll: "auto" });
  release();
  // This home has no named rooms, so Home keeps only Clean an area.
  await expect(panel.getByRole("button", { name: "Clean an area", exact: true })).toBeVisible();
  expect(await spacing()).toEqual({ padding: "14px", scroll: "auto" });
});

test("text has its designed size on Home Assistant's 14px root and grows with a larger one", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gallery = await loadGallery(page, { scenario: "plans" });
  await settleWorkspace(gallery);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("14px");
  const sizes = () => gallery.locator(".now-bar").evaluate((element) => {
    const probe = element.ownerDocument.createElement("span");
    element.append(probe);
    const read = ["title", "head", "body", "meta"].map((name) => {
      probe.style.font = `var(--ms-t-${name})`;
      const { fontSize, lineHeight } = getComputedStyle(probe);
      return [Math.round(parseFloat(fontSize) * 100) / 100, Math.round(parseFloat(lineHeight) * 100) / 100];
    });
    probe.remove();
    return read;
  });
  expect(await sizes()).toEqual([[22, 28], [17, 22], [15, 20], [13, 18]]);
  await page.evaluate(() => { document.documentElement.style.fontSize = "28px"; });
  expect(await sizes()).toEqual([[44, 56], [34, 44], [30, 40], [26, 36]]);
});

test("the household view's main button keeps 4.5:1 on Home Assistant's colours", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  const theme = (vars) => page.evaluate((values) => {
    for (const [name, value] of Object.entries(values)) document.documentElement.style.setProperty(name, value);
  }, vars);
  const button = gallery.getByRole("button", { name: "Clean everything", exact: true });
  const colours = () => button.evaluate((element) => {
    const { color, backgroundColor } = getComputedStyle(element);
    return { label: color, fill: backgroundColor };
  });
  // White on #009ac7 is 3.26:1; the resolved fill is 4.85:1, as in the administrator view.
  await theme({ "--primary-color": "#009ac7", "--text-primary-color": "#ffffff" });
  await expect.poll(colours).toEqual({ label: "rgb(255, 255, 255)", fill: "rgb(0, 123, 159)" });
  await theme({ "--primary-color": "#0b5394" });
  await expect.poll(colours, "a passing pair is kept").toEqual({ label: "rgb(255, 255, 255)", fill: "rgb(11, 83, 148)" });
});
