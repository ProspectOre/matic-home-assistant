// The dashboard card: the household view's map and controls on a Home
// Assistant dashboard, for everyone in the home.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loadCard } from "./map_studio_v4_card_fixture.mjs";
import { mark, tokenColor } from "./message_mark.mjs";

const VACUUM = { entity_id: "vacuum.synthetic_robot" };
const calls = (page) => page.evaluate(() => window.__card.calls);
const button = (card, name) => card.getByRole("button", { name, exact: true });
const link = (card) => card.getByRole("link", { name: "Open Matic Map", exact: true });
const canvas = (card) => card.locator(".map-canvas");
const drawn = (card) => expect.poll(() => canvas(card).evaluate(({ state }) => state?.map.available)).toBe(true);

test("a docked robot shows the live map, Clean everything and each saved plan", async ({ page }) => {
  const card = await loadCard(page);
  await expect(card.locator(".now-title")).toHaveText("Docked");
  await drawn(card);
  await expect(link(card)).toHaveAccessibleDescription(/^Live map for .*The robot's position is confirmed\.$/u);
  await button(card, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual([
    { domain: "matic_robot", service: "clean_room_sequence", data: { all_rooms: true, use_room_schedule: true }, target: VACUUM },
  ]);
});

test("@safety removing a Map camera state immediately withdraws the card map", async ({ page }) => {
  const card = await loadCard(page);
  await drawn(card);
  await page.evaluate(() => {
    const { hass, patch } = window.__card;
    const states = { ...hass.states };
    for (const id of Object.keys(states)) if (id.startsWith("camera.")) delete states[id];
    patch({ states });
  });
  await expect(canvas(card)).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
});

test("@safety a refused scene refresh clears the previous dashboard map until access returns", async ({ page }) => {
  await page.clock.install();
  const card = await loadCard(page);
  await page.clock.runFor(500);
  await drawn(card);
  await page.evaluate(() => {
    const { map, hass, patch } = window.__card;
    map.answer.scene_revision = 8;
    patch({ fetchWithAuth: (path, init) => {
      if (!path.includes("/slam_scene/")) return hass.fetchWithAuth(path, init);
      window.__sceneRefused = true;
      return new Response(null, { status: 403 });
    } });
    window.__allowScene = () => patch({ fetchWithAuth: hass.fetchWithAuth });
  });
  for (let tick = 0; tick < 10; tick++) await page.clock.runFor(500);
  await expect.poll(() => page.evaluate(() => window.__sceneRefused)).toBe(true);
  await expect(canvas(card)).toHaveCount(0);
  await expect(button(card, "Clean everything")).toBeVisible();
  await page.evaluate(() => window.__allowScene());
  await page.clock.runFor(60_000);
  await drawn(card);
  expect(await calls(page)).toEqual([]);
});

for (const change of ["user", "connection"]) {
  test(`@safety a new ${change} clears the dashboard map and cancels the previous read`, async ({ page }) => {
    const card = await loadCard(page);
    await drawn(card);
    const map = canvas(card);
    const result = await map.evaluate(async (el, owner) => {
      const { patch, hass } = window.__card;
      let release;
      const held = new Promise(resolve => { release = resolve; });
      const requests = window.__ownerRequests = [];
      patch({
        [owner]: owner === "user" ? { ...hass.user, id: "next" } : {},
        fetchWithAuth: async (path, init) => {
          requests.push(init.signal);
          await held;
          return hass.fetchWithAuth(path, init);
        },
      });
      window.__releaseOwner = release;
      await el.getRootNode().host.updateComplete;
      const { state } = el;
      return [state.map.available, state.resources.scene.value, state.resources.pose.value, state.draftMapSessionKey];
    }, change);
    expect(result).toEqual([false, null, null, null]);
    await expect.poll(() => page.evaluate(() => window.__ownerRequests.length)).toBe(1);
    await page.evaluate((owner) => {
      const { hass, patch } = window.__card;
      const deny = async () => {
        window.__denied = true;
        return new Response(null, { status: 403 });
      };
      patch({ [owner]: owner === "user" ? { ...hass.user, id: "last" } : {}, fetchWithAuth: deny });
    }, change);
    await expect.poll(() => page.evaluate(() => window.__denied)).toBe(true);
    expect(await page.evaluate(() => {
      window.__releaseOwner();
      return window.__ownerRequests[0].aborted;
    })).toBe(true);
    await expect(map).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
  });
}

test("Run starts that plan", async ({ page }) => {
  const card = await loadCard(page);
  await button(card, "Run Kitchen after dinner").click();
  await expect.poll(() => calls(page)).toEqual([
    { domain: "matic_robot", service: "run_selected_plan", data: { plan: "kitchen-plan" }, target: VACUUM },
  ]);
});

test("while the robot works the start buttons give their space to the map, and Pause and Stop act", async ({ page }) => {
  const card = await loadCard(page);
  await drawn(card);
  const before = (await canvas(card).boundingBox()).height;
  await page.evaluate(() => window.__card.load("household-cleaning"));
  await expect(button(card, "Clean everything")).toHaveCount(0);
  await expect(button(card, "Run Weekday")).toHaveCount(0);
  expect((await canvas(card).boundingBox()).height).toBeGreaterThan(before + 80);
  await button(card, "Pause").click();
  await button(card, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
  await page.evaluate(() => window.__card.load("household"));
  await expect(button(card, "Clean everything")).toBeVisible();
});

test("a paused robot offers Resume", async ({ page }) => {
  const card = await loadCard(page, { scenario: "household-paused" });
  await button(card, "Resume").click();
  await expect.poll(() => calls(page)).toEqual([
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: VACUUM },
  ]);
});

test("a refused command says so on the card", async ({ page }) => {
  const card = await loadCard(page, { scenario: "household-cleaning" });
  await page.evaluate(() => { window.__card.fails = true; });
  await button(card, "Stop cleaning").click();
  await expect(card.getByRole("alert")).toHaveText("Stop wasn't confirmed. The robot may still be moving.");
  expect(await mark(card.getByRole("alert"))).toEqual({ color: await tokenColor(card.getByRole("alert"), "--ms-danger"), drawn: true });
});

test("a press on the map opens Matic Map on this robot, by pointer and by keyboard", async ({ page }) => {
  const card = await loadCard(page);
  await drawn(card);
  await page.evaluate(() => {
    window.__opened = [];
    window.addEventListener("location-changed", () => window.__opened.push(location.pathname + location.hash));
  });
  const box = await canvas(card).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await link(card).press("Enter");
  expect(await page.evaluate(() => window.__opened)).toEqual(["/matic-map#robot/synthetic-entry", "/matic-map#robot/synthetic-entry"]);
});

test("a drag or a wheel over the map scrolls the dashboard and leaves the map alone", async ({ page, browserName }) => {
  const card = await loadCard(page);
  await drawn(card);
  await page.evaluate(() => { document.body.style.blockSize = "3000px"; });
  const camera = () => canvas(card).evaluate(({ rendererController }) => ({ ...rendererController.camera }));
  // The map is fitted to the card once its size is known.
  let before;
  await expect.poll(async () => {
    const last = before;
    before = await camera();
    return last?.distance === before.distance;
  }, { intervals: [500] }).toBe(true);
  const box = await canvas(card).boundingBox();
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => scrollY), browserName).toBeGreaterThan(0);
  expect(await camera()).toEqual(before);
  // The canvas takes no focus: Tab goes from the map's link to the controls.
  await link(card).focus();
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(button(card, "Clean everything")).toBeFocused();
});

test("the card shows only what its settings ask for", async ({ page }) => {
  const card = await loadCard(page, { config: { show_map: false, show_clean_everything: false, plans: ["Kitchen after dinner", "A deleted plan"] }, height: 0 });
  await expect(button(card, "Run Kitchen after dinner")).toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(1);
  await expect(link(card)).toHaveCount(0);
  // Without a map the card asks the server for none.
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__card.map.reads)).toEqual([]);
  // The editor's changes show at once.
  await card.evaluate((element) => element.setConfig({ type: "custom:matic-map-card", entity: "vacuum.synthetic_robot", show_plans: false }));
  await expect(link(card)).toBeVisible();
  await expect(button(card, "Clean everything")).toBeVisible();
  await expect(card.getByRole("button", { name: /^Run /u })).toHaveCount(0);
});

test("plans show in the order the card lists them", async ({ page }) => {
  const card = await loadCard(page, { config: { plans: ["Kitchen after dinner", "Weekday"] } });
  await expect(card.locator(".saved-row .ms-row__title")).toHaveText(["Kitchen after dinner", "Weekday"]);
});

test("without the Map camera the card keeps its controls and says why it has no map", async ({ page }) => {
  const card = await loadCard(page, { scenario: "household-map-off" });
  await expect(card.getByRole("status").filter({ hasText: "Home Assistant can't show the map right now." })).toBeVisible();
  await expect(link(card)).toHaveCount(0);
  await expect(button(card, "Clean everything")).toBeVisible();
});

test("a robot that is gone or out of reach offers no button, and never another robot", async ({ page }) => {
  const card = await loadCard(page, { config: { entity: "vacuum.removed" } });
  await expect(card.locator(".now-title")).toHaveText("Selected robot unavailable");
  await expect(card.locator(".now-detail")).toHaveText("Edit this card to choose another robot.");
  await expect(card.getByRole("button")).toHaveCount(0);
  await card.evaluate((element) => element.setConfig({ type: "custom:matic-map-card", entity: "vacuum.synthetic_robot" }));
  await expect(button(card, "Clean everything")).toBeVisible();
  await page.evaluate(() => window.__card.patch({ states: { ...window.__card.hass.states,
    "vacuum.synthetic_robot": { ...window.__card.hass.states["vacuum.synthetic_robot"], state: "unavailable" } } }));
  await expect(button(card, "Clean everything")).toHaveCount(0);
});

test("@safety a mapless card notices Core finishing startup with the same unavailable vacuum", async ({ page }) => {
  const card = await loadCard(page, { config: { show_map: false, entity: "vacuum.synthetic_robot" } });
  await expect(button(card, "Clean everything")).toBeVisible();
  await page.evaluate(() => {
    const { hass, patch } = window.__card;
    const id = "vacuum.synthetic_robot";
    patch({ config: { ...hass.config, state: "STARTING" },
      entities: { ...hass.entities, [id]: { platform: "matic_robot" } },
      states: { [id]: { state: "unavailable", attributes: {} } } });
  });
  await expect(card.locator(".now-title")).toHaveText("Reconnecting to Home Assistant");
  await page.evaluate(() => window.__card.patch({ config: { ...window.__card.hass.config, state: "RUNNING" } }));
  await expect(card.locator(".now-title")).toHaveText("Robot offline");
  await expect(card.getByRole("button")).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
});

for (const fresh of [false, true]) {
  test(`a card${fresh ? " opened" : ""} while Home Assistant starts waits for its robot, even when another is back first`, async ({ page }) => {
    const card = await loadCard(page, { config: { entity: "vacuum.synthetic_robot" } });
    await expect(button(card, "Clean everything")).toBeVisible();
    await page.evaluate((fresh) => {
      const { hass, card } = window.__card;
      const id = "vacuum.synthetic_robot";
      const matic = Object.keys(hass.states).filter((key) => hass.states[key].attributes?.matic_entry_id);
      const next = { ...hass,
        entities: { ...hass.entities, [id]: { ...hass.entities[id], platform: "matic_robot" }, "vacuum.upstairs": { platform: "matic_robot" } },
        states: { ...Object.fromEntries(Object.entries(hass.states).filter(([key]) => !matic.includes(key))),
          "vacuum.upstairs": { state: "docked", attributes: { matic_entry_id: "synthetic-upstairs", friendly_name: "Upstairs" } } } };
      window.__back = () => { document.querySelector("matic-map-card").hass = { ...next, states: { ...hass.states, "vacuum.upstairs": next.states["vacuum.upstairs"] } }; };
      if (!fresh) { window.__card.patch(next); return; }
      const other = document.createElement("matic-map-card");
      other.setConfig({ type: "custom:matic-map-card", entity: id });
      card.replaceWith(other);
      other.hass = next;
    }, fresh);
    await expect(card.locator(".now-title")).toHaveText("Reconnecting to Home Assistant");
    await expect(card.getByText("Edit this card to choose another robot.")).toHaveCount(0);
    await expect(card.getByRole("button")).toHaveCount(0);
    await page.evaluate(() => window.__back());
    await expect(button(card, "Clean everything")).toBeVisible();
  });
}

for (const [entity, when] of [["vacuum.synthetic_robot", "while shown"], [undefined, "while shown"],
  ["vacuum.synthetic_robot", "before the page opens"]]) {
  test(`a robot that goes offline ${when} stays the card's robot (${entity ? "chosen" : "first"})`, async ({ page }) => {
    // An unavailable entity keeps its name and capabilities; the vacuum's name its entry.
    const card = await loadCard(page, { config: { entity } });
    await expect(button(card, "Clean everything")).toBeVisible();
    await page.evaluate((fresh) => {
      const { hass, card } = window.__card;
      const id = "vacuum.synthetic_robot";
      const dropped = Object.entries(hass.states).map(([key, entity]) => [key, hass.entities[key]?.platform === "matic_robot" || entity.attributes?.matic_entry_id
        ? { state: "unavailable", attributes: key === id
          ? { friendly_name: "Downstairs", matic_entry_id: entity.attributes.matic_entry_id } : { friendly_name: key } } : entity]);
      const next = { ...hass,
        entities: { ...hass.entities, "vacuum.upstairs": { device_id: "upstairs", platform: "matic_robot" } },
        states: { ...Object.fromEntries(dropped),
          "vacuum.upstairs": { state: "docked", attributes: { matic_entry_id: "synthetic-upstairs", friendly_name: "Upstairs" } } } };
      if (!fresh) { window.__card.patch(next); return; }
      const other = document.createElement("matic-map-card");
      other.setConfig({ type: "custom:matic-map-card", entity: id });
      card.replaceWith(other);
      other.hass = next;
    }, when === "before the page opens");
    await expect(card.locator(".now-title")).toHaveText("Robot offline");
    await expect(card.locator(".robot")).toHaveText("Downstairs");
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(card.getByText(/robot's Map camera/u)).toHaveCount(0);
  });
}

test("two robots' cards each name and command their own", async ({ page }) => {
  const card = await loadCard(page, { config: { show_map: false }, height: 0 });
  await expect(card.locator(".robot")).toHaveCount(0);
  await page.evaluate(() => {
    const { hass, card } = window.__card;
    const [first, second] = ["vacuum.synthetic_robot", "vacuum.upstairs"];
    const states = { ...hass.states,
      [first]: { ...hass.states[first], attributes: { ...hass.states[first].attributes, friendly_name: "Downstairs" } },
      [second]: { state: "docked", attributes: { matic_entry_id: "synthetic-upstairs", battery_level: 51, friendly_name: "Upstairs" } } };
    const next = { ...hass, states, entities: { ...hass.entities, [second]: { device_id: "upstairs", platform: "matic_robot" } } };
    const other = document.createElement("matic-map-card");
    other.setConfig({ type: "custom:matic-map-card", entity: second, show_map: false });
    document.body.append(other);
    other.hass = next;
    card.hass = next;
  });
  const other = page.locator("matic-map-card").nth(1);
  await expect(page.locator("matic-map-card .robot")).toHaveText(["Downstairs", "Upstairs"]);
  await button(other, "Clean everything").click();
  await expect.poll(async () => (await calls(page)).map(({ target }) => target)).toEqual([{ entity_id: "vacuum.upstairs" }]);
});

test("a state change elsewhere in the home draws nothing", async ({ page }) => {
  const card = await loadCard(page, { config: { show_map: false }, height: 0 });
  await expect(button(card, "Clean everything")).toBeVisible();
  const renders = await page.evaluate(async () => {
    const body = window.__card.card.firstElementChild;
    let count = 0;
    const update = body.update;
    body.update = function (...args) { count += 1; return update.apply(this, args); };
    window.__card.patch({ states: { ...window.__card.hass.states, "light.hall": { state: "on", attributes: {} } } });
    await body.updateComplete;
    const idle = count;
    window.__card.patch({ states: { ...window.__card.hass.states,
      "vacuum.synthetic_robot": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } } });
    await body.updateComplete;
    return { idle, robot: count - idle };
  });
  expect(renders.idle).toBe(0);
  expect(renders.robot).toBeGreaterThan(0);
});

test("a card taken off the page stops reading the map, and returns with it", async ({ page }) => {
  const card = await loadCard(page);
  await drawn(card);
  const count = () => page.evaluate(() => window.__card.map.reads.length);
  await page.evaluate(() => window.__card.card.remove());
  const before = await count();
  // Home Assistant still sends it states, such as the robot starting to clean.
  await page.evaluate(() => window.__card.load("household-cleaning"));
  await page.waitForTimeout(3_500);
  expect(await count()).toBe(before);
  await page.evaluate(() => document.getElementById("cell").append(window.__card.card));
  await expect.poll(count).toBeGreaterThan(before);
  await drawn(card);
});

test("a card taken off the page before an answer has its buttons back when it returns", async ({ page }) => {
  const card = await loadCard(page, { config: { show_map: false } });
  await page.evaluate(() => { window.__card.hangs = true; });
  await button(card, "Clean everything").click();
  await expect(button(card, "Clean everything")).toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() => { const { card } = window.__card; card.remove(); document.getElementById("cell").append(card); });
  await expect(button(card, "Clean everything")).not.toHaveAttribute("aria-disabled", "true");
});

test("a card taken off the page asks for no translations until it returns", async ({ page }) => {
  await loadCard(page, { config: { show_map: false } });
  const asked = await page.evaluate(async () => {
    const { card } = window.__card;
    let count = 0;
    const loadBackendTranslation = () => { count += 1; return Promise.reject(new Error("synthetic refusal")); };
    card.remove();
    for (const battery of [50, 49, 48]) {
      const states = { ...window.__card.hass.states };
      states["vacuum.synthetic_robot"] = { ...states["vacuum.synthetic_robot"], attributes: { ...states["vacuum.synthetic_robot"].attributes, battery_level: battery } };
      window.__card.patch({ states, loadBackendTranslation, connection: { fixture: true }, language: "fr" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const away = count;
    document.getElementById("cell").append(card);
    window.__asked = () => count;
    return away;
  });
  expect(asked).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__asked())).toBe(1);
});

test("a card whose module fails to load says what to do", async ({ page }) => {
  await page.route("**/map_studio_v4/card.js", (route) => route.abort());
  const card = await loadCard(page);
  await expect(card.getByRole("alert")).toHaveText("The Matic Map card didn't load. Reload the page to try again.");
});

test("the card outlives the element registry Home Assistant installs in older browsers", async ({ page }) => {
  await loadCard(page);
  const found = await page.evaluate(async () => {
    const native = window.customElements;
    const classes = new Map();
    Object.defineProperty(window, "customElements", { configurable: true, value: {
      get: (name) => classes.get(name), define: (name, element) => classes.set(name, element),
    } });
    const before = Boolean(window.customElements.get("matic-map-card"));
    native.define("home-assistant", class extends HTMLElement {});
    await new Promise((resolve) => setTimeout(resolve));
    return [before, window.customElements.get("matic-map-card") === native.get("matic-map-card")];
  });
  expect(found).toEqual([false, true]);
});

test("Home Assistant's card picker and editor get the card, its robot and its form", async ({ page }) => {
  await loadCard(page);
  const seen = await page.evaluate(async () => {
    const Card = customElements.get("matic-map-card");
    const { hass } = window.__card;
    const [entry] = window.customCards;
    const form = await Card.getConfigForm();
    const refused = [{ entity: "light.hall" }, { plans: "Weekday" }, { plans: [1] }].map((config) => {
      try { new Card().setConfig({ type: "custom:matic-map-card", ...config }); return null; } catch (error) { return error.message; }
    });
    const sized = (config) => { const card = new Card(); card.setConfig({ type: "custom:matic-map-card", ...config }); return [card.getCardSize(), card.getGridOptions()]; };
    return {
      cards: window.customCards.length, type: entry.type, preview: entry.preview,
      suggestion: entry.getEntitySuggestion(hass, "vacuum.synthetic_robot"),
      others: ["light.hall", "camera.synthetic_robot_map", "vacuum.other"].map((id) => entry.getEntitySuggestion(hass, id)),
      stub: Card.getStubConfig(hass), empty: Card.getStubConfig({ states: {} }),
      schema: form.schema.map(({ name }) => name), plans: form.schema.at(-1).selector.select.options,
      labels: form.schema.map((item) => form.computeLabel(item)), help: form.schema.map((item) => form.computeHelper(item)),
      refused, map: sized({}), controls: sized({ show_map: false }),
    };
  });
  expect(seen).toEqual({
    cards: 1, type: "matic-map-card", preview: true,
    suggestion: { config: { type: "custom:matic-map-card", entity: "vacuum.synthetic_robot" } },
    others: [null, null, null],
    stub: { entity: "vacuum.synthetic_robot" }, empty: {},
    schema: ["entity", "show_map", "show_clean_everything", "show_plans", "plans"], plans: ["Weekday", "Kitchen after dinner"],
    labels: ["Robot", "Show the map", "Show Clean everything", "Show saved plans", "Plans to show"],
    help: [undefined, undefined, undefined, undefined, "Leave this empty to show every saved plan."],
    refused: ["entity must be a vacuum entity", "plans must be a list of plan names", "plans must be a list of plan names"],
    map: [10, { columns: 12, min_columns: 6, rows: 8, min_rows: 5 }],
    controls: [4, { columns: 12, min_columns: 6, rows: "auto" }],
  });
});

for (const [name, options, prepare] of [
  ["half a section wide", { width: 220, height: 560 }],
  ["at the least height a dashboard allows", { width: 480, height: 312 }],
  ["with no height given", { width: 480, height: 0 }],
  ["with 200% text", { width: 480, height: 900 }, () => { document.documentElement.style.fontSize = "28px"; }],
  ["right to left", { width: 480, height: 560 }, () => { document.documentElement.dir = "rtl"; }],
]) {
  test(`${name} every control is reachable, 44 px tall and inside the card`, async ({ page }) => {
    const card = await loadCard(page, options);
    await drawn(card);
    if (prepare) await page.evaluate(prepare);
    const outer = await card.boundingBox();
    expect((await canvas(card).boundingBox()).height).toBeGreaterThan(100);
    for (const control of await card.getByRole("button").all()) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box.height, await control.textContent()).toBeGreaterThanOrEqual(43.5);
      expect(box.x).toBeGreaterThanOrEqual(outer.x);
      expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
      await control.click({ trial: true });
    }
    expect(await card.locator(".controls").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });
}

for (const dark of [false, true]) {
  test(`the ${dark ? "dark" : "light"} card has no accessibility violations, idle or cleaning`, async ({ page }) => {
    const card = await loadCard(page, { hass: { themes: { darkMode: dark } } });
    if (dark) await page.evaluate(() => {
      for (const [name, value] of Object.entries({ "--primary-background-color": "#111111", "--card-background-color": "#1c1c1c",
        "--primary-text-color": "#e1e1e1", "--secondary-text-color": "#9b9b9b", "--divider-color": "#2f2f2f" })) document.documentElement.style.setProperty(name, value);
    });
    await drawn(card);
    for (const scenario of ["household", "household-cleaning"]) {
      await page.evaluate((wanted) => window.__card.load(wanted), scenario);
      await expect(card.locator(".now-title")).toHaveText(scenario === "household" ? "Docked" : "Cleaning");
      const { violations } = await new AxeBuilder({ page }).include("matic-map-card").analyze();
      expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
    }
  });
}

test("an unconfirmed start keeps Stop available on the card", async ({ page }) => {
  await page.clock.install();
  const card = await loadCard(page);
  await page.evaluate(() => { window.__card.hangs = true; });
  await button(card, "Clean everything").click();
  await page.clock.runFor(20_000);
  await expect(card.getByRole("alert")).toHaveText("The robot hasn't answered. Try again in a moment.");
  await page.evaluate(() => { window.__card.hangs = false; });
  await button(card, "Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual([
    { domain: "matic_robot", service: "clean_room_sequence", data: { all_rooms: true, use_room_schedule: true }, target: VACUUM },
    { domain: "matic_robot", service: "stop_intelligent_cleaning", data: { include_unmanaged: true }, target: VACUUM },
  ]);
});
