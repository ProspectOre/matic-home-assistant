import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const openLimit = async (page, active = false) => {
  const catalog = {
    entry_id: "synthetic-entry", floor_token: "f".repeat(64), plans: [], selected_plan: null,
    rooms: [{ room_id: "room-a", name: "Kitchen", daily_limit: { limit: 6, completed_today: 2, reached: false } }],
  };
  if (active) {
    catalog.rooms[0].daily_limit_locked = true;
    catalog.rooms.push({ room_id: "room-b", name: "Office" });
  }
  const fixture = await installPanelFixture(page, { initialPlanCatalog: catalog,
    initialRobotStates: active ? { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } } : null,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(catalog => {
    const panel = window.__limitPanel = window.__panelFixture.createPanel();
    const original = panel.hass.fetchWithAuth;
    window.__limits = [];
    window.__rename = changed => {
      catalog.rooms[0].name = changed ? "Office" : "Pantry";
      if (changed) {
        catalog.floor_token = "a".repeat(64);
        catalog.rooms[0].daily_limit = { limit: 6, completed_today: 0, reached: true, reason: "room_identity_unconfirmed" };
      }
      window.__panelFixture.setPlanCatalog(catalog);
    };
    window.__reserve = locked => {
      catalog.rooms[0].daily_limit_locked = locked;
      window.__panelFixture.setPlanCatalog(catalog);
    };
    panel.hass = { ...panel.hass, fetchWithAuth: async (path, options) => {
      if (!path.endsWith("/daily_limit")) return original(path, options);
      const { limit } = JSON.parse(options.body);
      window.__limits.push(limit);
      const result = await new Promise(resolve => { window.__respond = resolve; });
      if (result === "reserved") {
        window.__reserve(true);
        return Response.json({ error: "room_reserved" }, { status: 409 });
      }
      if (result === "refused") return new Response(null, { status: 503 });
      catalog.rooms[0].daily_limit = { limit, completed_today: catalog.rooms[0].daily_limit.completed_today, reached: false };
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
  // The toast says it first; the panel slot takes it once the toast hides.
  await expect(panel.locator("[data-notice-toast]").getByText("Couldn’t confirm the daily limit. Try again.")).toBeVisible();
  await expect(field).toHaveValue("9");
  await expect(row.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.__limits)).toEqual([9]);
});

test("daily limit unlocks after a clean without losing the entry @mobile", async ({ page }, info) => {
  await page.clock.install();
  const { panel, row } = await openLimit(page);
  await row.locator("[data-custom-limit]").click();
  const field = row.getByRole("textbox");
  await field.fill("8");
  const save = row.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([8]);
  await page.evaluate(() => window.__respond("reserved"));
  await expect(row.getByText("Edit after this clean ends.")).toBeVisible();
  await expect(field).toHaveValue("8");
  await expect(save).toBeDisabled();
  await panel.locator(".mobile-sheet").screenshot({ path: info.outputPath("limit-active.png"), scale: "css", animations: "disabled" });
  await page.evaluate(() => window.__reserve(false));
  await page.clock.runFor(31000);
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue("8");
  expect(await page.evaluate(() => window.__limits)).toEqual([8]);
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([8, 8]);
  await page.evaluate(() => window.__respond("saved"));
  await expect(row).toContainText("2 of 8 completed today");
});

test("daily limit stays editable outside the active clean @mobile", async ({ page }, info) => {
  const { panel, row } = await openLimit(page, true);
  await expect(row).toContainText("Edit after this clean ends.");
  await expect(row).not.toContainText("6 per day");
  await expect(row.getByRole("button")).toHaveCount(0);
  await panel.locator(".mobile-sheet").screenshot({ path: info.outputPath("limit-current.png"), scale: "css", animations: "disabled" });
  const office = panel.locator('[data-limit-room="room-b"]');
  await office.locator("summary").click();
  await office.locator("[data-custom-limit]").click();
  await office.getByRole("textbox").fill("4");
  await expect(office.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.__limits)).toEqual([]);
});

for (const target of ["robot", "Home Assistant"]) {
  test(`daily limit keeps an edit while ${target} is offline @mobile`, async ({ page }, info) => {
    const { panel, row } = await openLimit(page);
    await row.locator("[data-custom-limit]").click();
    const field = row.getByRole("textbox");
    await field.fill("8");
    const setOffline = offline => panel.evaluate((element, { target, offline }) => {
      const hass = element.hass;
      const id = "vacuum.synthetic";
      element.hass = target === "robot"
        ? { ...hass, states: { ...hass.states, [id]: { ...hass.states[id], state: offline ? "unavailable" : "idle" } } }
        : { ...hass, connected: !offline };
    }, { target, offline });
    await setOffline(true);
    const save = row.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await expect(row).toContainText("6 per day");
    await expect(row).toContainText(target === "robot" ? "Wait for the robot to reconnect." : "Wait for Home Assistant to reconnect.");
    await field.fill("9");
    await field.press("Enter");
    if (target === "robot") await panel.locator(".mobile-sheet").screenshot({ path: info.outputPath("limit-offline.png"), scale: "css", animations: "disabled" });
    await expect(field).toHaveValue("9");
    await expect(row.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await setOffline(false);
    await expect(save).toBeEnabled({ timeout: 10000 });
    await expect(field).toHaveValue("9");
    await setOffline(true);
    await expect(save).toBeDisabled();
    await row.getByRole("button", { name: "Cancel" }).click();
    await expect(row.locator("summary")).toBeFocused();
    await expect(field).toHaveCount(0);
    await setOffline(false);
    await expect(row.locator("[data-custom-limit]")).toBeVisible();
    expect(await page.evaluate(() => window.__limits)).toEqual([]);
  });
}

test("daily limit follows a rename but a reused room ID needs a fresh choice @mobile", async ({ page }, info) => {
  await page.clock.install();
  const { row, panel } = await openLimit(page);
  await row.locator("[data-custom-limit]").click();
  const field = row.getByRole("textbox");
  await field.fill("9");
  await page.evaluate(() => window.__rename(false));
  await page.clock.runFor(31000);
  await expect(field).toHaveAccessibleName("Daily clean limit for Pantry");
  await expect(field).toHaveValue("9");
  await page.evaluate(() => window.__rename(true));
  await page.clock.runFor(31000);
  await expect(row).toContainText("Office");
  await expect(field).toHaveCount(0);
  expect(await page.evaluate(() => window.__limits)).toEqual([]);
  await row.locator("summary").click();
  await expect(row).toContainText("Map changed · Choose a limit");
  await expect(row.locator('[aria-pressed="true"]')).toHaveCount(0);
  await panel.locator(".mobile-sheet").screenshot({ path: info.outputPath("limit-remap.png"), scale: "css", animations: "disabled" });
  await row.locator("[data-custom-limit]").click();
  await expect(field).toHaveValue("");
  await field.fill("6");
  const save = row.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([6]);
  await page.evaluate(() => window.__respond("refused"));
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue("6");
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__limits)).toEqual([6, 6]);
  await page.evaluate(() => window.__respond("saved"));
  await expect(row).toContainText("0 of 6 completed today");
  await expect(field).toHaveCount(0);
});
