// Mopping water flow and Pet-waste avoidance in Robot settings, and a map
// version the integration can't read.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const TAG = "matic-map-studio-gallery-v0-4-0";

async function gallery(page, scenario) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
  await page.evaluate(({ tag, scenario }) => {
    const element = document.createElement(tag);
    element.controls = false;
    element.scenario = scenario;
    element.__events = [];
    element.addEventListener("matic-workspace-action", event => element.__events.push({ setting: event.detail.setting, value: event.detail.value }));
    document.body.style.margin = "0"; document.body.append(element);
  }, { tag: TAG, scenario });
  return page.locator(TAG);
}

const patch = (ui, change) => ui.evaluate((element, { settings = {}, ...rest }) => {
  const state = element.getWorkspaceSnapshot();
  const robotSettings = { ...state.robotSettings };
  for (const [key, value] of Object.entries(settings)) robotSettings[key] = [robotSettings[key][0], { ...robotSettings[key][1], state: value }];
  element.replaceWorkspaceState({ ...state, robotSettings, ...rest });
}, change);

test("Mopping water flow is one choice in the robot's steps and Pet-waste avoidance a switch", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const flow = ui.getByRole("combobox", { name: "Mopping water flow", exact: true });
  await expect(flow).toHaveAccessibleDescription("How much water the robot uses when it mops.");
  await expect(flow.locator("option")).toHaveText(["0.5", "0.6", "0.7", "0.8", "0.9", "1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9", "2.0"].map(value => `${value}×`));
  await expect(flow).toHaveValue("1");
  const pet = ui.getByRole("switch", { name: "Pet-waste avoidance", exact: true });
  await expect(pet).toHaveAttribute("aria-checked", "true");
  await flow.selectOption("1.4");
  await pet.click();
  expect(await ui.evaluate(element => element.__events)).toEqual([
    { setting: "water_flow", value: "1.4" }, { setting: "pet_waste_avoidance", value: false },
  ]);

  await patch(ui, { command: "pending", pendingAction: "setting:water_flow" });
  await expect(flow).toHaveValue("1");
  await expect(flow).toHaveAttribute("aria-busy", "true");
  await expect(flow).toHaveAccessibleDescription("Saving…");
  await flow.evaluate(element => { element.value = "2"; element.dispatchEvent(new Event("change", { bubbles: true })); });
  // The field keeps to what the robot reports, and a held choice sends nothing.
  await expect(flow).toHaveValue("1");
  expect(await ui.evaluate(element => element.__events.length)).toBe(2);

  await patch(ui, { command: "idle", pendingAction: null, settings: { water_flow: "unknown", pet_waste_avoidance: "unavailable" } });
  await expect(flow).toHaveCount(0);
  await expect(pet).toHaveCount(0);
  for (const id of ["water-flow", "pet-waste-avoidance"]) {
    await expect(ui.locator(`#${id}-scope`)).toHaveText("Waiting for the robot to report this setting.");
  }
});

const HARNESS = "/robot-cleaning-settings-test.js";
async function harness(page) {
  const bundle = await build({ stdin: { contents: `
    export { EffectController } from "./frontend/map-studio-v4/effects";
    export { WorkspaceStore } from "./frontend/map-studio-v4/state";
    export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
  `, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route(`**${HARNESS}`, route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async (url) => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import(url);
    window.__open = async (scenario, settings = {}) => {
      const initial = createGalleryState(scenario);
      const entry = initial.resources.entry;
      const store = new WorkspaceStore(initial);
      const calls = [];
      const aborted = async () => { throw new DOMException("Aborted", "AbortError"); };
      const effects = new EffectController(store, {
        catalog: async () => [entry], history: async () => initial.resources.history.value, scene: aborted, pose: aborted,
        plans: async () => initial.resources.plans.value, service: async (...args) => { calls.push(args.slice(0, 4)); }, dispose() {},
      });
      const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92, robotLabel: "Synthetic", robots: initial.robots,
        language: "en", userKey: "test", entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic", robotSettings: settings };
      effects.sync(projection);
      await effects.refreshCatalog(true);
      return { store, effects, calls, projection };
    };
  }, HARNESS);
}

for (const [reported, notice] of [["1.4", null], ["1.0", "v4_notice_setting_failed"]]) {
  test(`water flow writes its number once and waits for the robot to report it (${reported})`, async ({ page }) => {
    await harness(page);
    const result = await page.evaluate(async (reported) => {
      const flow = state => ({ water_flow: ["number.renamed_flow", { state, attributes: { matic_setting: "water_flow" } }] });
      const run = await window.__open("ready", flow("1.0"));
      const write = run.effects.executeAction({ id: "set-robot-setting", setting: "water_flow", value: "1.4" });
      await new Promise(resolve => setTimeout(resolve, 50));
      const pending = run.store.value.pendingAction;
      run.effects.sync({ ...run.projection, robotSettings: flow(reported) });
      await write;
      const { command, notice } = run.store.value;
      run.effects.dispose();
      return { calls: run.calls, pending, command, notice: notice?.key ?? null };
    }, reported);
    expect(result.calls).toEqual([["number", "set_value", { value: 1.4 }, "number.renamed_flow"]]);
    expect(result).toMatchObject({ pending: "setting:water_flow", command: "idle" });
    if (notice) expect(result.notice).not.toBeNull();
    else expect(result.notice).toBeNull();
  });
}

test("a map version the integration can't read says so once and what still works", async ({ page }) => {
  await harness(page);
  expect(await page.evaluate(async () => {
    const run = await window.__open("unsupported");
    const { coherence } = run.store.value;
    run.effects.dispose();
    return coherence;
  })).toBe("blocked");
  const ui = await gallery(page, "unsupported");
  await expect(ui.getByText("Map version not supported", { exact: true }).first()).toBeVisible();
  await expect(ui.getByText("Start cleans in the Matic app, and check for a Matic (Unofficial) update.", { exact: true })).toHaveCount(1);
  await expect(ui.getByText("Locating the current map")).toHaveCount(0);
});

test("Home gives one reason while the robot starts and while a change saves", async ({ page }) => {
  const ui = await gallery(page, "starting");
  await expect(ui.getByText(/^Waiting for/)).toHaveText(["Waiting for the robot"]);
  await ui.evaluate(element => element.setScenario("ready"));
  const run = ui.getByRole("button", { name: /^Run / }).first();
  await expect(run).not.toHaveAttribute("aria-disabled", "true");
  await patch(ui, { command: "pending" });
  await expect(run).toHaveAttribute("aria-disabled", "true");
  await expect(run).toHaveAccessibleDescription("Waiting for the current change to finish.");
  await expect(ui.getByText(/^Waiting for/)).toHaveText(["Waiting for the current change to finish."]);
});

for (const [width, height] of [[390, 844], [320, 568], [1440, 900]]) {
  test(`why an area can't be deleted shows in full at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const ui = await gallery(page, "area-review-saved");
    await ui.getByRole("textbox", { name: "Area name" }).fill("Entryway under the long table by the window");
    await ui.getByRole("button", { name: "More actions" }).click();
    const reason = ui.locator("#delete-reason");
    await expect(reason).toHaveText("Save or discard your changes first.");
    // Nothing clips it: the reason itself is what is drawn at each of its corners.
    expect(await reason.evaluate(element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return [[left + 2, top + 2], [right - 2, bottom - 2]].every(([x, y]) => element.getRootNode().elementFromPoint(x, y) === element);
    })).toBe(true);
    const name = ui.locator("#workspace-title bdi");
    expect(await name.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  });
}
