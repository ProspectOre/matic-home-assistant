import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const openLimit = async page => {
  const catalog = {
    entry_id: "synthetic-entry", floor_token: "f".repeat(64), plans: [], selected_plan: null,
    rooms: [{ room_id: "room-a", name: "Kitchen", daily_limit: { limit: 6, completed_today: 2, reached: false } }],
  };
  const fixture = await installPanelFixture(page, { initialPlanCatalog: catalog });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(catalog => {
    const panel = window.__limitPanel = window.__panelFixture.createPanel();
    const original = panel.hass.fetchWithAuth;
    window.__limits = [];
    panel.hass = { ...panel.hass, fetchWithAuth: async (path, options) => {
      if (!path.endsWith("/daily_limit")) return original(path, options);
      const { limit } = JSON.parse(options.body);
      window.__limits.push(limit);
      const result = await new Promise(resolve => { window.__respond = resolve; });
      if (result === "refused") return new Response(null, { status: 503 });
      catalog.rooms[0].daily_limit.limit = limit;
      window.__panelFixture.setPlanCatalog(catalog);
      if (result === "lost") throw new Error("Response lost");
      return Response.json(catalog.rooms[0].daily_limit);
    } };
    document.body.append(panel);
  }, catalog);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => page.evaluate(() => window.__limitPanel.getWorkspaceSnapshot().map.exactPose)).toBe(true);
  await spaceTab(panel, "Plans").click();
  await panel.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await panel.getByText("Daily clean limits", { exact: true }).click();
  const row = panel.locator('[data-limit-room="room-a"]');
  await row.locator("summary").click();
  return { panel, row };
};

test("custom daily limit survives a failed save and retries without retyping @mobile", async ({ page }, info) => {
  const { panel, row } = await openLimit(page);
  await row.locator("[data-custom-limit]").click();
  const field = row.getByRole("textbox");
  const save = row.getByRole("button", { name: "Save", exact: true });
  await field.fill("8");
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([8]);
  await expect(save).toBeDisabled();
  await expect(field).toHaveValue("8");
  await expect(row).toContainText("2 of 6 completed today");
  await page.evaluate(() => window.__respond("refused"));
  await expect(panel.getByText("Couldn’t confirm the daily limit. Try again.", { exact: true }).first()).toBeVisible();
  await expect(field).toHaveValue("8");
  await expect(save).toBeEnabled();
  await panel.locator(".mobile-sheet").screenshot({ path: info.outputPath("limit-retry.png"), scale: "css", animations: "disabled" });
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([8, 8]);
  await page.evaluate(() => window.__respond("saved"));
  await expect(row).toContainText("2 of 8 completed today");
  await expect(field).toHaveCount(0);
  await expect(row.locator("[data-custom-limit]")).toBeFocused();
  await expect(panel.locator(".mobile-sheet").getByText("Couldn’t confirm the daily limit. Try again.")).toHaveCount(0);
  await expect(panel.locator('.ms-sr-only[aria-live="polite"]').filter({ hasText: "Daily limit saved" })).toHaveCount(1);
});

test("daily limit checks a lost response without a second write @mobile", async ({ page }) => {
  const { row, panel } = await openLimit(page);
  await row.getByRole("button", { name: "3", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([3]);
  await page.evaluate(() => window.__respond("lost"));
  await expect(row).toContainText("2 of 3 completed today");
  await expect(row.getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.locator(".mobile-sheet").getByText("Couldn’t confirm the daily limit. Try again.")).toHaveCount(0);
  await expect(panel.locator('.ms-sr-only[aria-live="polite"]').filter({ hasText: "Daily limit saved" })).toHaveCount(1);
  expect(await page.evaluate(() => window.__limits)).toEqual([3]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("daily limit keeps the draft if verification fails @mobile", async ({ page }) => {
  const { row, panel } = await openLimit(page);
  await row.locator("[data-custom-limit]").click();
  const field = row.getByRole("textbox");
  await field.fill("9");
  await field.press("Enter");
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([9]);
  await page.evaluate(() => {
    window.__panelFixture.failNextPlansRead();
    window.__respond("saved");
  });
  await expect(panel.locator(".mobile-sheet").getByText("Couldn’t confirm the daily limit. Try again.")).toBeVisible();
  await expect(field).toHaveValue("9");
  await expect(row.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.__limits)).toEqual([9]);
});
