import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../frontend/map-studio-v4/archive-panel.ts", import.meta.url))],
  bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
});
const source = outputFiles[0].text;
const id = (n) => n.toString(16).padStart(32, "0");
const record = (n, retention) => ({ id: id(n), contentId: "a".repeat(64), createdAt: "2026-10-31T10:00:00Z",
  name: `Map ${n}`, retention, revision: 1, pointCount: 3, sceneUrl: retention === "trash" ? null : `/api/map/${id(n)}`,
  deletedUntil: retention === "trash" ? "2026-11-01T10:00:00Z" : null,
  imported: false, comparisonGroup: null, frame: null, compressedBytes: 50 });
const catalog = { generation: 7, capturePaused: false, capacityBlocked: false,
  records: [record(1, "automatic"), record(2, "kept"), record(3, "trash")],
  usage: { recordCount: 3, automaticCount: 1, keptCount: 1, trashCount: 1, compressedBytes: 150,
    activeCompressedBytes: 100, trashCompressedBytes: 50, reservedCount: 0, reservedBytes: 0 } };

const expectColorContrast = async (page) => {
  const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
  expect(violations.flatMap(({ id, nodes }) => nodes.map(({ target, html, failureSummary }) =>
    `${id}: ${target.flat().join(" >> ")} ${html} ${failureSummary}`))).toEqual([]);
};

test.beforeEach(async ({ page }) => {
  await page.route("**/archive-component-test", (route) => route.fulfill({
    contentType: "text/html", body: "<!doctype html><html><head><meta name='viewport' content='width=device-width, initial-scale=1'></head><body></body></html>",
  }));
  await page.route("**/archive-component-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: source }));
  await page.goto("/archive-component-test");
  await page.evaluate(() => import("/archive-component-test.js"));
  await page.evaluate(async (catalog) => {
    window.actions = []; window.views = []; window.comparisons = [];
    const element = document.createElement("matic-archive-panel-v4");
    element.entryId = "entry"; element.authorized = true; element.catalog = catalog;
    element.onAction = (action) => window.actions.push(action);
    element.onView = (id) => window.views.push(id);
    element.onCompare = (ids) => window.comparisons.push(ids);
    document.body.append(element); window.archive = element; await element.updateComplete;
  }, catalog);
});

test("@safety automatic history never offers retention or trash actions", async ({ page }) => {
  await expect(page.locator("article.record")).toHaveCount(2);
  for (const summary of await page.locator("article.record summary").all()) await summary.click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /keep|delete|replacement|trash/i })).toHaveCount(0);
  await expect(page.getByText("Map 3")).toHaveCount(0);
  expect(await page.evaluate(() => window.actions)).toEqual([]);
});

test("@mobile settings show only the confirmed history policy", async ({ page }) => {
  await page.evaluate(() => { window.archive.showView = false; });
  await expect(page.getByRole("switch", { name: "Save map history" })).toBeChecked();
  await expect(page.getByText(/Up to 12 maps/)).toBeVisible();
  await expect(page.locator("article.record, progress, select")).toHaveCount(0);
  await expect(page.getByRole("button")).toHaveCount(0);
  await page.evaluate(() => { window.archive.catalog = { ...window.archive.catalog, capturePaused: true }; });
  await expect(page.getByText(/Up to 12 maps/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("storage actions work without offering comparison", async ({ page }) => {
  const first = page.locator("article.record").first();
  await first.locator("summary").click();
  await first.getByRole("textbox", { name: "Name", exact: true }).fill("Before the move");
  await first.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("switch", { name: "Save map history", exact: true }).click();
  await expect(page.getByRole("button", { name: "Compare selected" })).toHaveCount(0);
  expect(await page.evaluate(() => window.actions.map(({ action, recordIds, name }) => ({ action, recordIds, ...(name === undefined ? {} : { name }) })))).toEqual([
    { action: "rename", recordIds: [id(1)], name: "Before the move" }, { action: "pause_capture", recordIds: [] },
  ]);
  expect(await page.evaluate(() => window.comparisons)).toEqual([]);
});

test("@safety access loss removes protected records and action controls", async ({ page }) => {
  await page.evaluate(async () => { window.archive.authorized = false; await window.archive.updateComplete; });
  await expect(page.getByRole("status")).toContainText("Administrator access");
  await expect(page.locator("article.record")).toHaveCount(0);
  await expect(page.getByRole("button")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Retry access", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.archive._selected)).toEqual([]);
});

test("name drafts survive an unrelated capture but never cross robot ownership", async ({ page }) => {
  await page.locator("article.record summary").first().click();
  const field = page.locator("article.record").first().getByRole("textbox", { name: "Name", exact: true });
  await field.fill("Unsaved kitchen name");
  await page.evaluate(async () => { window.archive.catalog = { ...window.archive.catalog, generation: 8 }; await window.archive.updateComplete; });
  await expect(field).toHaveValue("Unsaved kitchen name");
  await page.evaluate(async () => { window.archive.entryId = "different-entry"; await window.archive.updateComplete; });
  await expect(field).toBeHidden();
  await page.locator("article.record summary").first().click();
  await expect(field).toHaveValue("Map 1");
});

test("@mobile archive controls keep contrast across themes, access and mixed retention", async ({ page }) => {
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate((theme) => {
      document.documentElement.style.colorScheme = theme;
      document.body.style.backgroundColor = theme === "dark" ? "#101a20" : "#f3f6f8";
      document.body.style.color = theme === "dark" ? "#eef4f7" : "#1f2933";
    }, scheme);

    await page.evaluate(async () => {
      window.archive.authorized = false;
      await window.archive.updateComplete;
    });
    await expectColorContrast(page);

    await page.evaluate(async () => {
      window.archive.authorized = true;
      await window.archive.updateComplete;
    });
    await expectColorContrast(page);
    await page.locator("article.record summary").first().click();
    await expectColorContrast(page);
  }
});
