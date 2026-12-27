// Home Assistant takes Matic Map off the page while it starts, and puts a new
// one there once Matic has loaded.
import { expect } from "@playwright/test";
import { openMaticMap, received, test, workspaceState } from "./live_robot.mjs";

const WRONG = /Connect a robot|Map unavailable|Map is read-only|Selected robot unavailable|Robot offline/u;

/** Notes in every frame what stands where Matic Map does, as somebody who looks at it reads it. */
const watch = (page) => page.evaluate(() => {
  const find = (root, wanted, found = []) => {
    for (const element of root.querySelectorAll("*")) {
      if (wanted(element)) found.push(element);
      if (element.shadowRoot) find(element.shadowRoot, wanted, found);
    }
    return found;
  };
  window.seen = [];
  const pages = [];
  const look = () => {
    const [map] = find(document, (element) => typeof element.getWorkspaceSnapshot === "function");
    if (map && !pages.includes(map)) pages.push(map);
    const text = map
      ? find(map.shadowRoot, (element) => element.matches(".now-title, .now-detail, .map-message")).map((element) => element.textContent.trim()).filter(Boolean).join(" · ")
      : find(document, (element) => element.localName === "hass-loading-screen").length ? "Home Assistant's loading screen" : "";
    const now = map ? `${pages.indexOf(map) + 1}: ${text}` : text;
    if (text && now !== window.seen.at(-1)) window.seen.push(now);
    requestAnimationFrame(look);
  };
  look();
});

test("a slow start of Home Assistant shows only what is true, and the plan being made can be restored", async ({ page, robot }) => {
  test.setTimeout(200_000);
  await openMaticMap(page);
  const sent = await received(robot);
  const makePlan = async () => {
    await page.getByRole("tab", { name: "Plans", exact: true }).click();
    await page.getByRole("button", { name: "Create a plan", exact: true }).click();
  };
  const name = page.getByRole("textbox", { name: "Plan name" });
  await makePlan();
  await name.fill("Half made");
  await watch(page);

  await robot.step("load_late");
  await page.evaluate(() => document.querySelector("home-assistant").hass.callService("homeassistant", "restart").catch(() => null));
  await expect.poll(() => page.evaluate(() => window.seen), { timeout: 90_000 }).toContain("Home Assistant's loading screen");
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return [state?.host.connected, state?.activity, state?.resources.scene.status];
  }, { timeout: 90_000 }).toEqual([true, "docked", "ready"]);

  const seen = await page.evaluate(() => window.seen);
  expect(seen.filter((text) => WRONG.test(text))).toEqual([]);
  // The new page has no last map to show.
  expect(seen).toContain("2: Your map will appear here · Reconnecting to Home Assistant");

  await makePlan();
  await expect(name).toHaveValue("");
  await page.getByRole("button", { name: "Restore draft", exact: true }).click();
  await expect(name).toHaveValue("Half made");
  expect(await received(robot)).toBe(sent);
});
