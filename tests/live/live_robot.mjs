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

/** Waits until the newest run in Home Assistant's history ended with `outcome`. */
export const runEnds = (page, outcome) => expect.poll(() => page.evaluate(() =>
  Object.values(document.querySelector("home-assistant").hass.states).find(({ attributes }) => attributes.run)?.attributes.run.outcome),
{ timeout: 60_000 }).toBe(outcome);

export const cleaningPanel = (page) => page.getByRole("complementary", { name: "Cleaning panel" });

export const statusBar = (page) => page.getByRole("region", { name: "Robot status and action", exact: true });

/** Opens Matic Map, at `hash`, and waits until the docked robot can be sent out. */
export async function openMaticMap(page, hash = "") {
  await page.addInitScript(() => {
    window.__taps = [];
    for (const type of ["pointerdown", "pointerup", "pointercancel", "click", "blur", "visibilitychange"]) window.addEventListener(type, (e) => {
      const t = e.composedPath()[0];
      window.__taps.push([type, Math.round(performance.now()), Math.round(e.clientX), Math.round(e.clientY), t.localName ?? "window", e.defaultPrevented]);
      if (window.__taps.length > 14) window.__taps.shift();
    }, true);
  });
  // An editor closes by going back in history, which can cancel this load.
  await expect(async () => { await page.goto(`/matic-map${hash}`); }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  // Home Assistant takes half a minute after it starts to call the map complete.
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state?.activity, command: state?.command, scene: state?.resources.scene.status, map: state?.map.complete };
  }, { timeout: 60_000 }).toEqual({ activity: "docked", command: "idle", scene: "ready", map: true });
}

/**
 * Waits until the docked robot can be sent out, checking its status as a person would if a command went unconfirmed.
 * Matic Map refuses a check in the 20 seconds after that command.
 */
export async function panelIsFree(page) {
  const check = cleaningPanel(page).getByRole("button", { name: "Check robot status", exact: true });
  await expect(async () => {
    if (await check.isVisible()) await check.click({ timeout: 1_000 });
    await expect(cleaningPanel(page).getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled({ timeout: 3_000 });
  }).toPass({ timeout: 40_000 });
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
  const before = process.env.MISS ? await workspaceState(page) : null;
  await page.mouse.click(at.x, at.y);
  if (!before) return;
  const stain = page.getByRole("button", { name: "Clean a stain", exact: true });
  if (await expect(stain).toBeVisible({ timeout: 6_000 }).then(() => true, () => false)) return;
  console.log("[miss]", JSON.stringify({ at, before: [before.coherence, before.resources.entry?.mapSessionKey, before.map, before.resources.scene.status], state: await page.evaluate(() => {
    const deep = (root, sel) => { for (const e of root.querySelectorAll("*")) { if (e.matches(sel)) return e; const f = e.shadowRoot && deep(e.shadowRoot, sel); if (f) return f; } return null; };
    const canvas = deep(document, "[aria-label='Interactive map']").getRootNode().host;
    const s = canvas.state, r = canvas.rendererController, trail = s.trail?.segments.flat() ?? [];
    return { now: Math.round(performance.now()), workflow: s.workflow, coherence: s.coherence, key: s.resources.entry?.mapSessionKey, activity: s.activity, command: s.command, map: s.map, scene: s.resources.scene.status, plans: s.resources.plans.status, pose: s.resources.pose.value?.position, seen: s.seen, trail: trail.length, trailEnds: [trail[0], trail.at(-1)], layers: Boolean(r.layers), camera: r.camera, spot: r.mapToScreen({ x: 3.4, y: 1.1 }), taps: window.__taps, map_text: canvas.renderRoot.textContent.replace(/\s+/g, " ").slice(0, 700), zones: JSON.stringify([s.zones, s.map.zones, s.resources.scene.value?.metadata.zones, s.resources.entry?.zones]).slice(0, 900), buttons: [...canvas.renderRoot.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => (b.getAttribute('aria-label') ?? b.textContent).trim()), host: s.host };
  }).catch(String) }));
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
