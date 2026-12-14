import { test, expect } from "@playwright/test";
import { archiveId as id, closeArchive, mountArchive } from "./archive_workspace_fixture.mjs";

test.beforeEach(async ({ page }) => { await mountArchive(page, { detail: true });
  await page.locator(".detail").evaluate((node) => { node.getRootNode().host.diagnostics = true; }); });
test.afterEach(async ({ page }) => { await closeArchive(page); });

test("Compare with now captures a distinct map and opens the mounted comparison", async ({ page }) => {
  await page.evaluate(() => {
    window.archiveRun.control.capture = { created: true, snapshot: { id: "3".padStart(32, "0"),
      content_id: "3".repeat(24), created_at: "2026-11-01T12:30:00Z", revision: 8, point_count: 5300,
      scene_url: `/saved/${"3".padStart(32, "0")}`, name: "Current capture", retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 55 } };
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare with now", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.archiveRun.element._pair)).toEqual([id(1), id(3)]);
  await expect.poll(() => page.evaluate(() => window.archiveRun.control.events.some((event) =>
    event.type === "set-comparison-active" && event.value))).toBe(true);
  await expect(page.getByRole("combobox", { name: "Map A" })).toHaveValue(id(1));
  await expect(page.getByRole("combobox", { name: "Map B" })).toHaveValue(id(3));
  await expect(page.getByRole("region", { name: "Room changes" })).toHaveCount(0);
  const comparedMaps = page.locator("matic-map-comparison-v4 p.ms-sr-only");
  await expect(comparedMaps).toContainText("Saved 1");
  await expect(comparedMaps).toContainText("Current capture");
  await expect(comparedMaps).toContainText("2026");
  expect(await page.evaluate(() => window.archiveRun.control.calls
    .filter((call) => call.operation === "current").map((call) => call.body))).toEqual([{ compare_record_id: id(1) }]);
  expect(await page.evaluate(() => window.archiveRun.control.calls
    .filter((call) => call.operation === "manage").length)).toBe(1); // initial read only; capture carried its atomic readback
});

test("same-map capture reports the saved date without replacing the selected detail", async ({ page }) => {
  await page.evaluate(() => {
    window.archiveRun.control.capture = { created: false, snapshot: { id: "1".padStart(32, "0"),
      content_id: "1".repeat(24), created_at: "2026-10-31T10:00:00Z", revision: 7, point_count: 5300,
      scene_url: `/saved/${"1".padStart(32, "0")}`, name: "Saved 1", retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 50 } };
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("This saved map already matches the current map. Saved");
  await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  expect(await page.evaluate(() => ({ pair: window.archiveRun.element._pair,
    selected: window.archiveRun.store.value.selection.historyId }))).toEqual({ pair: null, selected: id(1) });
});

test("capture failure preserves the selected detail and does not start a comparison", async ({ page }) => {
  await page.evaluate(() => { window.archiveRun.control.captureError = 503; });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Couldn’t confirm the current map was saved. Try again when the map is ready.");
  await expect(page.getByRole("region", { name: "Saved map details" })).toBeVisible();
  expect(await page.evaluate(() => ({ pair: window.archiveRun.element._pair,
    selected: window.archiveRun.store.value.selection.historyId }))).toEqual({ pair: null, selected: id(1) });
  expect(await page.evaluate(() => window.archiveRun.control.events
    .filter((event) => event.type === "set-comparison-active"))).toEqual([]);
});

test("comparison capture without its atomic catalog fails without a second read", async ({ page }) => {
  await page.evaluate(() => {
    window.archiveRun.control.missingCaptureCatalog = true;
    window.archiveRun.control.capture = { created: true, snapshot: { id: "3".padStart(32, "0"),
      content_id: "3".repeat(24), created_at: "2026-11-01T12:30:00Z", revision: 8, point_count: 5300,
      scene_url: `/saved/${"3".padStart(32, "0")}`, name: "Current capture", retention: "automatic",
      deleted_until: null, imported: false, comparison_group: null, frame: null, compressed_bytes: 55 } };
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Couldn’t confirm the current map was saved. Try again when the map is ready.");
  expect(await page.evaluate(() => window.archiveRun.control.calls
    .filter((call) => call.operation === "manage").length)).toBe(1);
});

test("capture access loss clears the private saved map", async ({ page }) => {
  await page.evaluate(() => { window.archiveRun.control.captureError = 403; });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved map details" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Compare saved maps" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.archiveRun.control.events.some(
    (event) => event.type === "archive-access-denied",
  ))).toBe(true);
});

test("a delayed capture failure stays with the originally selected map", async ({ page }) => {
  await page.evaluate(() => {
    const { control } = window.archiveRun;
    control.captureError = 503;
    control.pendingCapture = new Promise((resolve) => { control.finishCapture = resolve; });
  });
  await page.getByRole("button", { name: "Compare with now", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.archiveRun.control.calls.some(
    (call) => call.operation === "current",
  ))).toBe(true);
  await page.evaluate(async () => {
    const { control, effects, element } = window.archiveRun;
    await effects.selectHistory("2".padStart(32, "0"));
    element.detailId = "2".padStart(32, "0");
    control.finishCapture();
  });
  await expect(page.getByRole("button", { name: "Compare with now", exact: true })).toBeEnabled();
  await expect(page.getByRole("region", { name: "Saved map details" })).toContainText("Saved 2");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
