// The dashboard card on a real Home Assistant dashboard: Home Assistant finds
// it, edits it with its own form, and the card commands the simulated robot.
import { expect } from "@playwright/test";
import { test } from "./live_robot.mjs";

const call = (page, message) => page.evaluate((message) => document.querySelector("home-assistant").hass.callWS(message), message);
const URL_PATH = "matic-card-test";

test("the card shows the live map, cleans, opens Matic Map and is edited in Home Assistant's editor", async ({ page, robot }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  await page.goto("/matic-map");
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  const entity = await (await page.waitForFunction(() => Object.values(document.querySelector("home-assistant").hass.states)
    .find(({ entity_id: id, attributes }) => id.startsWith("vacuum.") && attributes.matic_entry_id)?.entity_id)).jsonValue();
  const dashboard = await call(page, { type: "lovelace/dashboards/create", url_path: URL_PATH, title: "Card", mode: "storage", require_admin: false, show_in_sidebar: false });
  try {
    await call(page, { type: "lovelace/config/save", url_path: URL_PATH, config: { views: [
      { title: "Home", type: "sections", sections: [{ type: "grid", cards: [{ type: "custom:matic-map-card", entity }] }] },
    ] } });
    await page.goto(`/${URL_PATH}/0`);
    const card = page.locator("matic-map-card");
    const clean = card.getByRole("button", { name: "Clean everything", exact: true });
    await expect(clean).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => card.locator(".map-canvas").evaluate(({ state }) => state?.map.available), { timeout: 30_000 }).toBe(true);
    if (process.env.MATIC_CARD_SHOT) await page.screenshot({ path: `${process.env.MATIC_CARD_SHOT}-docked.png` });

    await clean.click();
    const phase = async () => (await robot.state()).phase;
    await expect.poll(phase, { timeout: 30_000 }).toBe("cleaning");
    await expect(clean).toHaveCount(0, { timeout: 15_000 });
    if (process.env.MATIC_CARD_SHOT) await page.screenshot({ path: `${process.env.MATIC_CARD_SHOT}-cleaning.png` });
    await card.getByRole("button", { name: "Stop cleaning", exact: true }).click();
    await expect.poll(phase).toBe("returning");
    await robot.step("arrive_at_dock");
    await expect(clean).toBeVisible({ timeout: 30_000 });

    // Home Assistant's own editor: its form has the robot and the switches in words, and saves the change.
    await page.goto(`/${URL_PATH}/0?edit=1`);
    await page.locator("hui-card-edit-mode").hover();
    await page.locator("hui-card-edit-mode").getByRole("button", { name: "Edit card", exact: true }).click();
    const editor = page.locator("hui-dialog-edit-card");
    // Home Assistant 2026.12 names the switch itself; 2026.10 labels its host element.
    const map = editor.getByRole("switch", { name: "Show the map", exact: true }).or(editor.getByLabel("Show the map", { exact: true }));
    await expect(map).toBeVisible({ timeout: 15_000 });
    if (process.env.MATIC_CARD_SHOT) await page.screenshot({ path: `${process.env.MATIC_CARD_SHOT}-editor.png` });
    await map.press("Space");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await call(page, { type: "lovelace/config", url_path: URL_PATH, force: true })).views[0].sections[0].cards[0])
      .toEqual({ type: "custom:matic-map-card", entity, show_map: false });

    // A press on the map opens Matic Map on this robot without reloading the page.
    await call(page, { type: "lovelace/config/save", url_path: URL_PATH, config: { views: [{ title: "Home", cards: [{ type: "custom:matic-map-card", entity }] }] } });
    await page.goto(`/${URL_PATH}/0`);
    await page.evaluate(() => { window.__same = true; });
    await card.getByRole("link", { name: "Open Matic Map", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => [location.pathname, window.__same])).toEqual(["/matic-map", true]);
  } finally {
    await call(page, { type: "lovelace/dashboards/delete", dashboard_id: dashboard.id });
  }
});
