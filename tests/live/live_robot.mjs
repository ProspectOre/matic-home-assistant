// The simulated robot a live test moves, and Matic Map's own view of it.
import { expect, test as baseTest } from "@playwright/test";

export const test = baseTest.extend({
  pageErrors: [async ({ page }, use, testInfo) => {
    const show = (kind, text) => console.log(`[${kind}] ${testInfo.title.slice(0, 50)}: ${text.slice(0, 300)}`);
    page.on("pageerror", (error) => show("pageerror", `${error.message} ${error.stack ?? ""}`));
    page.on("console", (message) => { if (message.type() === "error") show("console", `${message.text()} @${message.location().url}`); });
    page.on("requestfailed", (request) => show("failed", `${request.url()} ${request.failure()?.errorText}`));
    page.on("response", (response) => { if (response.status() >= 400) show("status", `${response.status()} ${response.url()}`); });
    await use();
    if (testInfo.status !== testInfo.expectedStatus) for (const line of (await page.locator("body").ariaSnapshot().catch(() => "")).split("\n").slice(0, 90)) console.log(`[aria] ${line}`);
  }, { auto: true }],
  robot: async ({ request }, use, testInfo) => {
    const controlURL = testInfo.project.metadata.liveSimulatorControlURL;
    if (typeof controlURL !== "string") {
      throw new Error("The live simulator control URL is missing from the Playwright project");
    }
    await use({
      step: async (name) => {
        const response = await request.post(`${controlURL}/step/${name}`);
        expect(response.ok()).toBe(true);
      },
      state: async () => {
        const response = await request.get(`${controlURL}/state`);
        expect(response.ok()).toBe(true);
        return response.json();
      },
    });
  },
});

/** Sends one Home Assistant websocket message as the page's user. */
export const callWS = (page, message) =>
  page.evaluate((message) => document.querySelector("home-assistant").hass.callWS(message)
    .catch((error) => { throw new Error(JSON.stringify(error)); }), message);

/** The first state whose entity ID matches, as the page's user sees it. */
export const entity = (page, pattern) => page.evaluate((source) => {
  const { states } = document.querySelector("home-assistant").hass;
  const id = Object.keys(states).find((id) => new RegExp(source, "u").test(id));
  return id ? { id, state: states[id].state, attributes: states[id].attributes } : null;
}, pattern);

export const robotIs = (robot, phase) =>
  expect.poll(async () => (await robot.state()).phase, { timeout: 40_000 }).toBe(phase);

/** Waits until the newest run in Home Assistant's history ended with `outcome`. */
export const runEnds = (page, outcome) => expect.poll(() => page.evaluate(() =>
  Object.values(document.querySelector("home-assistant").hass.states).find(({ attributes }) => attributes.run)?.attributes.run.outcome),
{ timeout: 60_000 }).toBe(outcome);

export const cleaningPanel = (page) => page.getByRole("complementary", { name: "Cleaning panel" });

export const statusBar = (page) => page.getByRole("region", { name: "Robot status and action", exact: true });

/** Opens Matic Map, at `hash`, and waits until the docked robot can be sent out. */
export async function openMaticMap(page, hash = "") {
  await page.goto(`/matic-map${hash}`);
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  // Home Assistant takes half a minute after it starts to call the map complete.
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state?.activity, command: state?.command, scene: state?.resources.scene.status, map: state?.map.complete };
  }, { timeout: 60_000 }).toEqual({ activity: "docked", command: "idle", scene: "ready", map: true });
}

/** Clicks the map at a point in the robot's metres. */
export async function tapMap(page, x, y) {
  const map = page.getByRole("region", { name: "Interactive map", exact: true });
  // The code that answers a tap loads after the map is drawn.
  await expect.poll(() => map.evaluate((region) => Boolean(region.getRootNode().host.rendererController.layers))).toBe(true);
  const at = await map.evaluate((region, point) => {
    const canvas = region.getRootNode().host;
    const { x, y } = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + x, y: box.top + y };
  }, { x, y });
  await page.mouse.click(at.x, at.y);
}

/** Commands that move the robot, by channel, as it received them. */
export const received = async (robot, channel = "user_command") =>
  (await robot.state()).commands.filter((command) => command.channel === channel).length;

export async function workspaceState(page) {
  return page.evaluate(() => {
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (typeof element.getWorkspaceSnapshot === "function") return element.getWorkspaceSnapshot();
        if (element.shadowRoot) {
          const value = visit(element.shadowRoot);
          if (value) return value;
        }
      }
      return null;
    };
    return visit(document);
  });
}
