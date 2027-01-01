// A page left open while Home Assistant restarts. After it answers again,
// Home Assistant lists the robot's entities before they have any state.
import { expect, test } from "@playwright/test";
import { installPanelFixture, loadsSettled, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";

const RECONNECTING = "Reconnecting to Home Assistant · Last known map · read only";
const LOCATING = "Locating · Checking the live map";
const LISTED = { "vacuum.synthetic": { platform: "matic_robot" } };

async function open(page, { states, slow } = {}) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    // No workspace socket, as while Home Assistant starts: only the map list says the map is current.
    userData: null,
    registries: { entities: LISTED },
    initialRobotStates: { "vacuum.synthetic": { state: "docked", attributes: { matic_entry_id: "synthetic-entry" } } },
    sceneRooms: [{ id: "kitchen", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
  });
  await page.evaluate(async ({ states, slow }) => {
    const panel = window.__panelFixture.createPanel();
    window.__ready = panel.hass;
    window.__host = (patch) => { panel.hass = { ...window.__ready, ...patch }; };
    if (states) window.__host({ states });
    document.body.append(panel);
    if (slow) {
      // Home Assistant puts a page in place, takes it out and puts it back as it opens.
      panel.remove();
      window.__panelFixture.deferNextCatalog();
      document.body.append(panel);
    }
    await panel.updateComplete;
    window.__shown = [];
    const shell = panel.shadowRoot.querySelector("matic-map-shell-v4").shadowRoot;
    const note = () => {
      const text = ["title", "detail"].map((part) => shell.querySelector(`.now-copy .now-${part}`)?.textContent.trim()).filter(Boolean).join(" · ");
      if (text && text !== window.__shown.at(-1)) window.__shown.push(text);
    };
    new MutationObserver(note).observe(shell, { subtree: true, childList: true, characterData: true });
  }, { states, slow });
  return page.locator(panelTag);
}

const host = (page, patch = {}) => page.evaluate((patch) => window.__host(patch), patch);
const status = (panel) => panel.locator(".now-title").first();
const message = (panel) => panel.locator(".map-message");
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.length);
const everything = (panel) => panel.getByRole("button", { name: "Clean everything", exact: true });

/** Has every read of the robot's map list refused, as before Matic has loaded, and counts them. */
async function refuseCatalog(page) {
  await page.evaluate(() => {
    const read = window.__ready.fetchWithAuth;
    window.__refused = 0;
    window.__ready = { ...window.__ready, fetchWithAuth: (path, options) => {
      if (!path.endsWith("slam_entries")) return read(path, options);
      window.__refused += 1;
      return Promise.resolve(new Response(null, { status: 404 }));
    } };
  });
  return () => page.evaluate(() => window.__refused);
}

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
    })).toEqual({ host: { connected: false, administrator: true, robotConnected: false, robotCount: 1 }, map: true, robots: 1, scene: true });
    await expect(everything(panel)).toBeDisabled();
    await everything(panel).dispatchEvent("click");
    expect(await calls(page)).toBe(0);
  });
  await expect(everything(panel)).toBeEnabled();
});

test("a page that opens says it is locating the map until the first answer", async ({ page }) => {
  const panel = await open(page, { slow: true });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  await expect(status(panel)).toHaveText("Locating");
  await expect(message(panel)).toHaveText("Locating the current map");
  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect(status(panel)).toHaveText("Docked");
});

test("Home Assistant answering before it has loaded Matic leaves the last map to the next read", async ({ page }) => {
  await page.clock.install();
  const panel = await open(page);
  await expect(status(panel)).toHaveText("Docked");
  await loadsSettled(page);
  await host(page, { connected: false });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  const refused = await refuseCatalog(page);
  const catalog = () => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.catalog.status);
  await host(page);
  await expect.poll(refused).toBe(1);
  await expect.poll(catalog).toBe("error");
  await expect(status(panel)).toHaveText("Locating");
  await expect(everything(panel)).toHaveCount(0);
  // A map that is still missing five seconds later is said to be.
  await page.clock.runFor(5_000);
  await expect.poll(refused).toBe(2);
  await expect(status(panel)).toHaveText("Map is read-only");
});

test("a refused read leaves an open saved map alone, which no later read would settle", async ({ page }) => {
  const panel = await open(page);
  await expect(status(panel)).toHaveText("Docked");
  const intent = (detail) => panel.locator("matic-map-shell-v4").evaluate((shell, detail) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true })), detail);
  const floors = () => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.history.value?.floors ?? []);
  await intent({ type: "open-workflow", workflow: "history" });
  await expect.poll(async () => (await floors()).length).toBeGreaterThan(0);
  await intent({ type: "set-history", historyId: (await floors()).flatMap(({ snapshots }) => snapshots)[0].id });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingHistoryScenes.length)).toBe(1);
  await page.evaluate(() => window.__panelFixture.pendingHistoryScenes[0]());
  const view = () => panel.evaluate((element) => {
    const { coherence, dataMode, resources } = element.getWorkspaceSnapshot();
    return [dataMode, resources.scene.status, coherence];
  });
  await expect.poll(async () => (await view()).slice(0, 2)).toEqual(["history", "ready"]);
  await loadsSettled(page);
  await host(page, { connected: false });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  const refused = await refuseCatalog(page);
  await host(page);
  await expect.poll(refused).toBeGreaterThan(0);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.catalog.status)).toBe("error");
  expect(await view()).toEqual(["history", "ready", "degraded"]);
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
  await expect(message(panel)).toHaveText("Your map will appear here");
  await host(page);
  await expect(status(panel)).toHaveText("Docked");
  // Removing the integration takes the robot off Home Assistant's list too.
  await host(page, { states: {}, entities: {} });
  await expect(status(panel)).toHaveText("Connect a robot");
  await expect(panel.getByRole("link", { name: "Open integration settings" })).toBeVisible();
});

test("@safety Core can still report RUNNING when a reconnect clears the state list", async ({ page }) => {
  const panel = await open(page);
  const config = { state: "RUNNING" };
  await expect(everything(panel)).toBeEnabled();
  await host(page, { connected: false, config });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  await host(page, { states: {}, connected: true, config });
  await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
  await expect(everything(panel)).toBeDisabled();
  await host(page, { config });
  await expect(everything(panel)).toBeEnabled();
  expect(await calls(page)).toBe(0);
});

for (const known of [false, true]) {
  test(`@safety a failed robot setup explains what is offline after Core starts (known: ${known})`, async ({ page }) => {
    const states = { "vacuum.synthetic": { state: "unavailable", attributes: { restored: true } } };
    const panel = await open(page, known ? {} : { states });
    if (known) await expect(everything(panel)).toBeEnabled();
    await host(page, { states, config: { state: "STARTING" } });
    await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
    await host(page, { states, config: { state: "RUNNING" } });
    await expect(status(panel)).toHaveText("Robot offline");
    await expect(panel.locator(".now-detail")).toContainText("Wi-Fi");
    if (known) await expect(everything(panel)).toBeDisabled();
    else await expect(everything(panel)).toHaveCount(0);
    await expect(panel.getByRole("link", { name: "Open integration settings" })).toHaveCount(0);
    await host(page, { states, connected: false, config: { state: "RUNNING" } });
    await expect(status(panel)).toHaveText("Reconnecting to Home Assistant");
    await host(page);
    await expect(everything(panel)).toBeEnabled();
    expect(await calls(page)).toBe(0);
  });
}

test("one changed battery report scans the household only once", async ({ page }) => {
  const app = await open(page);
  await expect(app.getByRole("button", { name: "Map options" })).toBeVisible();
  const scans = await app.evaluate(async panel => {
    const id = "vacuum.synthetic";
    const robot = panel.hass.states[id];
    let scans = 0;
    const states = new Proxy({
      ...panel.hass.states,
      [id]: { ...robot, attributes: { ...robot.attributes, battery_level: 63 } },
    }, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
    panel.hass = { ...panel.hass, states };
    await panel.updateComplete;
    return scans;
  });
  await expect(app.getByText("63% battery", { exact: true })).toBeVisible();
  expect(scans).toBe(1);
});
