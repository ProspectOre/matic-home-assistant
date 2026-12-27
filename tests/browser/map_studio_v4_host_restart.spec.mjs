// A page left open while Home Assistant restarts. After it answers again,
// Home Assistant lists the robot's entities before they have any state.
import { expect, test } from "@playwright/test";
import { installPanelFixture, loadsSettled, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";

const RECONNECTING = "Reconnecting to Home Assistant · Last known map · read only";
const LOCATING = "Locating · Checking the live map";
const LISTED = { "vacuum.synthetic": { platform: "matic_robot" } };

async function open(page, { states } = {}) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    // No workspace socket, as while Home Assistant starts: only the map list says the map is current.
    userData: null,
    registries: { entities: LISTED },
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
    sceneRooms: [{ id: "kitchen", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
  });
  await page.evaluate(async (states) => {
    const panel = window.__panelFixture.createPanel();
    window.__ready = panel.hass;
    window.__host = (patch) => { panel.hass = { ...window.__ready, ...patch }; };
    if (states) window.__host({ states });
    document.body.append(panel);
    await panel.updateComplete;
    window.__shown = [];
    const shell = panel.shadowRoot.querySelector("matic-map-shell-v4").shadowRoot;
    const note = () => {
      const text = ["title", "detail"].map((part) => shell.querySelector(`.now-copy .now-${part}`)?.textContent.trim()).filter(Boolean).join(" · ");
      if (text && text !== window.__shown.at(-1)) window.__shown.push(text);
    };
    new MutationObserver(note).observe(shell, { subtree: true, childList: true, characterData: true });
  }, states);
  return page.locator(panelTag);
}

const host = (page, patch = {}) => page.evaluate((patch) => window.__host(patch), patch);
const status = (panel) => panel.locator(".now-title").first();
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.length);
const everything = (panel) => panel.getByRole("button", { name: "Clean everything", exact: true });

/** Home Assistant goes away, answers without a state for the robot, then has it again. */
async function restart(page, panel, meanwhile = async () => {}) {
  await loadsSettled(page);
  const from = await page.evaluate(() => window.__shown.length);
  await host(page, { connected: false });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  // It answers a moment before it clears the old states, which reads the map once.
  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await host(page);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  await expect(status(panel)).toHaveText("Locating");
  await expect(everything(panel)).toHaveCount(0);
  await host(page, { states: {} });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  await meanwhile();
  await host(page);
  await expect(status(panel)).toHaveText("Docked");
  // Nothing else shows in between, however short.
  const shown = await page.evaluate((from) => window.__shown.slice(from), from);
  expect(shown.filter((text) => text !== RECONNECTING && text !== LOCATING && !text.startsWith("Docked"))).toEqual([]);
  expect(await calls(page)).toBe(0);
}

test("a restart never asks for a robot or calls the map missing, and keeps the last map", async ({ page }) => {
  const panel = await open(page);
  await expect(everything(panel)).toBeEnabled();
  await restart(page, panel, async () => {
    expect(await panel.evaluate((element) => {
      const { host, map, robots, resources } = element.getWorkspaceSnapshot();
      return { host, map: map.available, robots: robots.length, scene: !!resources.scene.value };
    })).toEqual({ host: { connected: false, administrator: true, robotConnected: true, robotCount: 1 }, map: true, robots: 1, scene: true });
  });
  await expect(everything(panel)).toBeEnabled();
});

test("a restart keeps a half-made plan open", async ({ page }) => {
  const panel = await open(page);
  await expect(status(panel)).toHaveText("Docked");
  await openPlanPicker(panel);
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  const name = panel.getByRole("textbox", { name: "Plan name" });
  await name.fill("Half made");
  await restart(page, panel, () => expect(name).toHaveValue("Half made"));
  await expect(name).toHaveValue("Half made");
});

test("a page opened while Home Assistant starts waits for the robot, and a removed robot asks to be added", async ({ page }) => {
  const panel = await open(page, { states: {} });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  await host(page);
  await expect(status(panel)).toHaveText("Docked");
  // Removing the integration takes the robot off Home Assistant's list too.
  await host(page, { states: {}, entities: {} });
  await expect(status(panel)).toHaveText("Connect a robot");
  await expect(panel.getByRole("link", { name: "Open integration settings" })).toBeVisible();
});
