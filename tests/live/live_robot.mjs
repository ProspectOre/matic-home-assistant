// The simulated robot a live test moves, and Matic Map's own view of it.
import { expect, test as baseTest } from "@playwright/test";

export const test = baseTest.extend({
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

/**
 * Waits until Home Assistant has confirmed the start of the run it sent. The simulated robot cleans at once, and a
 * session ended before that is one Home Assistant can't call its own, so the run fails.
 */
export const runIsUnderWay = (page) => expect.poll(() => page.evaluate(() =>
  Object.values(document.querySelector("home-assistant").hass.states)
    .find(({ attributes }) => attributes.active_plan)?.attributes.active_plan.status),
{ timeout: 30_000 }).toBe("running");

/** Waits until the newest run in Home Assistant's history ended with `outcome`. */
export const runEnds = (page, outcome) => expect.poll(() => page.evaluate(() =>
  Object.values(document.querySelector("home-assistant").hass.states).find(({ attributes }) => attributes.run)?.attributes.run.outcome),
{ timeout: 60_000 }).toBe(outcome);

export const cleaningPanel = (page) => page.getByRole("complementary", { name: "Cleaning panel" });

export const statusBar = (page) => page.getByRole("region", { name: "Robot status and action", exact: true });

/** Opens Matic Map, at `hash`, and waits until the docked robot can be sent out. */
export async function openMaticMap(page, hash = "") {
  // An editor closes by going back in history, which can cancel this load.
  await expect(async () => { await page.goto(`/matic-map${hash}`); }).toPass({ timeout: 30_000 });
  await waitForMaticMap(page);
}

export async function waitForMaticMap(page, readyTimeout = 60_000) {
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state?.activity, command: state?.command, scene: state?.resources.scene.status, map: state?.map.complete };
  }, { timeout: readyTimeout }).toEqual({ activity: "docked", command: "idle", scene: "ready", map: true });
}

/**
 * Waits until the docked robot can be sent out. After a command nobody confirmed, Matic Map asks the robot by itself,
 * from 20 seconds after that command.
 */
export async function panelIsFree(page) {
  await expect(cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled({ timeout: 40_000 });
}

/** Clicks the map at a point in the robot's metres. */
export async function tapMap(page, x, y) {
  const map = page.getByRole("region", { name: "Interactive map", exact: true });
  // The code that answers a tap loads after the map is drawn.
  await expect.poll(() => map.evaluate((region) => Boolean(region.getRootNode().host.rendererController.layers))).toBe(true);
  const place = () => map.evaluate((region, point) => {
    const canvas = region.getRootNode().host;
    const { x, y } = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + x, y: box.top + y };
  }, { x, y });
  // On a phone the panel comes back up a moment after Map options closes, and the map moves with it.
  let at = await place();
  await expect(async () => {
    const before = at;
    await page.waitForTimeout(400);
    at = await place();
    expect(at).toEqual(before);
  }).toPass({ timeout: 10_000 });
  await page.mouse.click(at.x, at.y);
}

/** Draws an L around `spot`, from its room's card, and sends it as a zone of the kind its button names. */
export async function drawZone(page, [x, y], kind) {
  await tapMap(page, x, y);
  await page.getByRole("button", { name: "Add a zone", exact: true }).click();
  await page.getByRole("group", { name: "Kind of zone" }).getByRole("button", { name: kind, exact: true }).click();
  await expect(page.getByRole("button", { name: "Points", exact: true })).toHaveAttribute("aria-pressed", "true");
  const corners = [[-0.3, 0.3], [0.5, 0.3], [0.5, -0.2], [0.1, -0.2], [0.1, -0.6], [-0.3, -0.6]];
  for (const [index, [dx, dy]] of corners.entries()) {
    await tapMap(page, x + dx, y + dy);
    await expect(page.getByRole("button", { name: `Point ${index + 1}`, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Add zone", exact: true }).click();
}

/** Commands that move the robot, by channel, as it received them. */
export const received = async (robot, channel = "user_command") =>
  (await robot.state()).commands.filter((command) => command.channel === channel).length;

export const workspaceState = (page) => readPanel(page, "getWorkspaceSnapshot");
export const workspaceDiagnostics = (page) => readPanel(page, "getRequestDiagnostics");

async function readPanel(page, getter) {
  return page.evaluate((method) => {
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (typeof element[method] === "function") return element[method]();
        if (element.shadowRoot) {
          const value = visit(element.shadowRoot);
          if (value) return value;
        }
      }
      return null;
    };
    return visit(document);
  }, getter);
}
