// Tiptoe in Robot settings: the switch and quiet hours Home Assistant's Tiptoe
// entities expose, the writes through those entities, the restore notice, and
// the status line while quiet hours are on.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const TAG = "matic-map-studio-gallery-v0-4-0";
const HARNESS = "/tiptoe-test.js";

async function gallery(page, scenario) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  // Browser-owned module loading avoids an async promise held only by page.evaluate.
  await page.addScriptTag({ type: "module", url: "/map_studio_v4-review/review.js" });
  await page.waitForFunction((tag) => Boolean(customElements.get(tag)), TAG);
  await page.evaluate(({ tag, scenario }) => {
    const element = document.createElement(tag); element.controls = false; element.scenario = scenario;
    element.__actions = [];
    element.addEventListener("matic-workspace-action", event => element.__actions.push(event.detail));
    document.body.style.margin = "0"; document.body.append(element);
  }, { tag: TAG, scenario });
  return page.locator(TAG);
}

const actions = ui => ui.evaluate(element => element.__actions.map(({ id, setting, value }) => ({ id, setting, value })));

test("Robot settings retains its title when the robot is unavailable", async ({ page }) => {
  const ui = await gallery(page, "robot-unavailable");
  const title = ui.getByRole("heading", { level: 2, name: "Robot settings", exact: true });
  await expect(title).toHaveCount(1);
  await expect(title).toBeVisible();
});

test("Robot settings keeps one title and shows Tiptoe with quiet hours in robot time", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const title = ui.getByRole("heading", { level: 2, name: "Robot settings", exact: true });
  await expect(title).toHaveCount(1);
  await expect(title).toBeVisible();
  const toggle = ui.getByRole("switch", { name: "Tiptoe", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(toggle).toHaveAccessibleDescription("The robot moves more quietly during quiet hours.");
  await expect(ui.getByLabel("Quiet from")).toHaveValue("22:00");
  await expect(ui.getByLabel("Quiet until")).toHaveValue("07:00");
  await expect(ui.getByText("10:00 PM to 7:00 AM the next day, robot time", { exact: true })).toBeVisible();
  await toggle.click();
  await ui.getByLabel("Quiet from").fill("21:30");
  await ui.getByLabel("Quiet from").press("Enter");
  // An unchanged time sends nothing.
  await ui.getByLabel("Quiet until").focus();
  await ui.getByLabel("Quiet until").blur();
  expect(await actions(ui)).toEqual([
    { id: "set-robot-setting", setting: "tiptoe", value: false },
    { id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" },
  ]);
});

const states = {
  "robot-tiptoe-off": { checked: "false", detail: "The robot cleans at normal volume at any hour." },
  "robot-tiptoe-active": { checked: "true", detail: "Quiet now, until 7:00 AM" },
};
for (const [scenario, expected] of Object.entries(states)) {
  test(`${scenario} says what Tiptoe is doing`, async ({ page }) => {
    const ui = await gallery(page, scenario);
    const toggle = ui.getByRole("switch", { name: "Tiptoe", exact: true });
    await expect(toggle).toHaveAttribute("aria-checked", expected.checked);
    await expect(toggle).toHaveAccessibleDescription(expected.detail);
    await expect(toggle).toHaveAttribute("aria-disabled", "false");
    await expect(ui.getByRole("status").filter({ hasText: "couldn't restore Tiptoe" })).toHaveCount(0);
  });
}

test("a failing restore keeps Tiptoe's row with what Home Assistant is doing and no controls", async ({ page }) => {
  // Home Assistant's Tiptoe switch is unknown and its time entities unavailable.
  const ui = await gallery(page, "robot-tiptoe-restoring");
  await expect(ui.getByText("Waiting for Home Assistant to restore Tiptoe.", { exact: true })).toBeVisible();
  await expect(ui.getByRole("status").filter({ hasText: "couldn't restore Tiptoe" })).toHaveText(
    "Home Assistant couldn't restore Tiptoe after a plan room and keeps trying. If this stays, check Tiptoe in the Matic app.");
  await expect(ui.getByRole("switch", { name: "Tiptoe", exact: true })).toHaveCount(0);
  await expect(ui.getByLabel("Quiet until")).toHaveCount(0);
});

test("a quiet-hour change Home Assistant doesn't confirm leaves the reported time in the field", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const until = ui.getByLabel("Quiet until");
  await until.fill("06:30");
  await until.press("Enter");
  expect(await actions(ui)).toEqual([{ id: "set-robot-setting", setting: "tiptoe_end", value: "06:30" }]);
  // The write is pending, then ends while the entity still reports 07:00.
  await ui.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "pending", pendingAction: "setting:tiptoe_end" }));
  await expect(until).toHaveValue("06:30");
  await ui.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "idle", pendingAction: null }));
  await expect(until).toHaveValue("07:00");
  // Leaving the field again sends nothing.
  await until.focus();
  await until.blur();
  expect(await actions(ui)).toHaveLength(1);
});

const report = (ui, key, time) => ui.evaluate((element, { key, time }) => {
  const state = element.getWorkspaceSnapshot();
  const [entityId, entity] = state.robotSettings[key];
  element.replaceWorkspaceState({ ...state, robotSettings: { ...state.robotSettings, [key]: [entityId, { ...entity, state: `${time}:00` }] } });
}, { key, time });
const settle = (ui, pendingAction) => ui.evaluate((element, pendingAction) => element.replaceWorkspaceState({
  ...element.getWorkspaceSnapshot(), command: pendingAction ? "pending" : "idle", pendingAction,
}), pendingAction);

test("leaving a time field the person didn't change shows a time reported meanwhile and sends nothing", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const until = ui.getByLabel("Quiet until");
  await until.focus();
  // The Matic app or an automation moves the end while the field has focus.
  await report(ui, "tiptoe_end", "06:45");
  await expect(until).toHaveValue("07:00");
  await until.blur();
  await expect(until).toHaveValue("06:45");
  expect(await actions(ui)).toEqual([]);
});

test("a time entered while the other one saves is sent once that write settles", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const from = ui.getByLabel("Quiet from");
  const until = ui.getByLabel("Quiet until");
  await from.fill("21:30");
  await from.press("Enter");
  await settle(ui, "setting:tiptoe_start");
  await expect(until).toBeEnabled();
  await until.fill("06:30");
  await until.blur();
  // One write at a time: the second waits, still shown.
  expect(await actions(ui)).toEqual([{ id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" }]);
  await expect(until).toHaveValue("06:30");
  await report(ui, "tiptoe_start", "21:30");
  await settle(ui, null);
  await expect.poll(() => actions(ui)).toEqual([
    { id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" },
    { id: "set-robot-setting", setting: "tiptoe_end", value: "06:30" },
  ]);
});

test("a queued time the person refocuses is sent from blur once the write before it has settled", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const from = ui.getByLabel("Quiet from");
  const until = ui.getByLabel("Quiet until");
  await from.fill("21:30");
  await from.press("Enter");
  await settle(ui, "setting:tiptoe_start");
  await until.fill("06:30");
  await until.blur();
  await until.focus();
  await report(ui, "tiptoe_start", "21:30");
  await settle(ui, null);
  expect(await actions(ui)).toEqual([{ id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" }]);
  await until.blur();
  await expect.poll(() => actions(ui)).toEqual([
    { id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" },
    { id: "set-robot-setting", setting: "tiptoe_end", value: "06:30" },
  ]);
});

test("a time entered while the other one saves is dropped when that write fails, and its error stays", async ({ page }) => {
  const ui = await gallery(page, "robot");
  const from = ui.getByLabel("Quiet from");
  const until = ui.getByLabel("Quiet until");
  const reportedFrom = await from.inputValue();
  await from.fill("21:30");
  await from.press("Enter");
  await settle(ui, "setting:tiptoe_start");
  await until.fill("06:30");
  await until.blur();
  // Home Assistant can't confirm the first write.
  await ui.evaluate((element) => element.replaceWorkspaceState({
    ...element.getWorkspaceSnapshot(), command: "idle", pendingAction: null,
    notice: { tone: "error", key: "v4_setting_failed", fallback: "Home Assistant can't confirm the setting change. Check the setting, then try again." },
  }));
  await expect(until).toHaveValue("07:00");
  await expect(from).toHaveValue(reportedFrom);
  await expect(ui.getByRole("alert")).toHaveText("Home Assistant can't confirm the setting change. Check the setting, then try again.");
  expect(await actions(ui)).toEqual([{ id: "set-robot-setting", setting: "tiptoe_start", value: "21:30" }]);
});

test("a Tiptoe time being saved is shown", async ({ page }) => {
  const ui = await gallery(page, "robot-tiptoe-saving");
  await expect(ui.getByLabel("Quiet until")).toHaveAttribute("aria-busy", "true");
  await expect(ui.locator("#tiptoe-hours").first()).toHaveText("Saving…");
});

test("a Tiptoe change Home Assistant can't confirm is shown", async ({ page }) => {
  const ui = await gallery(page, "robot-tiptoe-unconfirmed");
  await expect(ui.getByText("Home Assistant can't confirm the setting change. Check the setting, then try again.").first()).toBeVisible();
});

test("Home says when quiet hours end while Tiptoe is on now", async ({ page }) => {
  const ui = await gallery(page, "home-tiptoe-active");
  await expect(ui.getByText(/Quiet hours until 7:00 AM/).first()).toBeVisible();
});

// A page of its own: loading the gallery twice in one page stalled in WebKit.
test("Home says nothing about quiet hours when Tiptoe is off", async ({ page }) => {
  const ready = await gallery(page, "ready");
  await expect(ready.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
  await expect(ready.getByText(/Quiet hours until/)).toHaveCount(0);
});

test("Home does not give a plan room's borrowed end time as when quiet hours end", async ({ page }) => {
  const ui = await gallery(page, "home-tiptoe-active");
  await expect(ui.getByText(/Quiet hours until 7:00 AM/).first()).toBeVisible();
  await ui.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const [id, entity] = state.robotSettings.tiptoe;
    element.replaceWorkspaceState({ ...state, robotSettings: { ...state.robotSettings,
      tiptoe: [id, { ...entity, attributes: { ...entity.attributes, room_hours: true } }] } });
  });
  await expect(ui.getByText(/Quiet hours until/)).toHaveCount(0);
});

async function setRoomHours(ui, borrowed) {
  await ui.evaluate((element, roomHours) => {
    const state = element.getWorkspaceSnapshot();
    const base = state.robotSettings;
    const setting = (attribute, value, attributes = {}) => [
      `synthetic.${attribute}`, { state: value, attributes: { matic_setting: attribute, ...attributes } },
    ];
    element.replaceWorkspaceState({ ...state, robotSettings: {
      ...base,
      tiptoe: setting("tiptoe", "on", { active: roomHours, room_hours: roomHours }),
      tiptoe_start: setting("tiptoe_start", roomHours ? "18:00:00" : "22:00:00"),
      tiptoe_end: setting("tiptoe_end", roomHours ? "18:08:00" : "07:00:00"),
    } });
  }, borrowed);
}

test("Robot settings hides a room's temporary hours until household hours return", async ({ page }) => {
  const ui = await gallery(page, "robot");
  await expect(ui.getByLabel("Quiet until")).toHaveValue("07:00");
  await setRoomHours(ui, true);
  await expect(ui.getByText("This room is using temporary quiet hours.", { exact: true })).toBeVisible();
  await expect(ui.getByRole("switch", { name: "Tiptoe", exact: true })).toHaveCount(0);
  await expect(ui.getByLabel(/Quiet from|Quiet until/)).toHaveCount(0);
  await expect(ui.getByText(/6:08 PM/)).toHaveCount(0);
  await setRoomHours(ui, false);
  await expect(ui.getByLabel("Quiet until")).toHaveValue("07:00");
  expect(await actions(ui)).toEqual([]);
});

test("a room without a Tiptoe override does not show another room's temporary hours", async ({ page }) => {
  const ui = await gallery(page, "plan-edit-smart-stop");
  await ui.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
  const sheet = ui.locator("[data-room-sheet]");
  await setRoomHours(ui, false);
  await expect(sheet.getByText(/Follows quiet hours.*7:00 AM/)).toBeVisible();
  await setRoomHours(ui, true);
  await expect(sheet.getByText("Follows the robot's quiet hours.", { exact: true })).toBeVisible();
  await expect(sheet.getByText(/6:08 PM/)).toHaveCount(0);
  await setRoomHours(ui, false);
  await expect(sheet.getByText(/Follows quiet hours.*7:00 AM/)).toBeVisible();
});

async function harness(page) {
  const bundle = await build({ stdin: { contents: `
    export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";
    export { EffectController } from "./frontend/map-studio-v4/effects";
    export { WorkspaceStore } from "./frontend/map-studio-v4/state";
    export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
  `, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route(`**${HARNESS}`, route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

test("the adapter reads the selected robot's Tiptoe entities by their setting attribute", async ({ page }) => {
  await harness(page);
  const settings = await page.evaluate(async (url) => {
    const { HassAdapter } = await import(url);
    const entity = (entry, state, setting, more = {}) => ({ state, attributes: { matic_entry_id: entry, matic_setting: setting, ...more } });
    const states = {
      "vacuum.one": { state: "docked", attributes: { matic_entry_id: "one" } },
      "switch.quiet": entity("one", "on", "tiptoe", { active: true, restoration_pending: false }),
      "time.from": entity("one", "22:00:00", "tiptoe_start"),
      "time.until": entity("one", "07:00:00", "tiptoe_end"),
      "switch.other_quiet": entity("two", "off", "tiptoe"),
    };
    const project = () => Object.fromEntries(Object.entries(new HassAdapter().project({ states }, { config: { entry_id: "one" } }).robotSettings)
      .map(([key, [id, value]]) => [key, [id, value.state]]));
    const out = { selected: project() };
    states["time.copy"] = entity("one", "21:00:00", "tiptoe_start");
    out.duplicate = project();
    return out;
  }, HARNESS);
  expect(settings.selected).toEqual({ tiptoe: ["switch.quiet", "on"], tiptoe_start: ["time.from", "22:00:00"], tiptoe_end: ["time.until", "07:00:00"] });
  expect(settings.duplicate).toEqual({ tiptoe: ["switch.quiet", "on"], tiptoe_end: ["time.until", "07:00:00"] });
});

async function setupWrite(page, restoring = false) {
  await harness(page);
  await page.evaluate(async ({ url, restoring }) => {
    const { EffectController, WorkspaceStore, createGalleryState } = await import(url);
    const initial = createGalleryState("ready");
    const store = new WorkspaceStore(initial);
    const calls = [];
    let release;
    const effects = new EffectController(store, {
      catalog: async () => [initial.resources.entry],
      history: async () => initial.resources.history.value,
      scene: async () => { throw new DOMException("Aborted", "AbortError"); },
      pose: async () => { throw new DOMException("Aborted", "AbortError"); },
      plans: async () => initial.resources.plans.value,
      service: (...args) => { calls.push(args); return new Promise((resolve, reject) => { release = (fail) => fail ? reject(new Error("refused")) : resolve(); }); },
      dispose() {},
    });
    const settings = (end, on = "on") => ({
      tiptoe: ["switch.quiet", { state: on, attributes: { matic_setting: "tiptoe", active: false, restoration_pending: restoring } }],
      tiptoe_start: ["time.from", { state: "22:00:00", attributes: { matic_setting: "tiptoe_start" } }],
      tiptoe_end: ["time.until", { state: end, attributes: { matic_setting: "tiptoe_end" } }],
    });
    const defaults = (mode = "vacuum", coverage = "standard") => ({
      cleaning_mode: ["select.mode", { state: mode, attributes: { matic_setting: "cleaning_mode", options: ["vacuum", "mop", "vacuum_and_mop"] } }],
      coverage_setting: ["select.coverage", { state: coverage, attributes: { matic_setting: "coverage_setting", options: ["quick", "standard", "heavy_duty"] } }],
    });
    const projection = { host: initial.host, activity: initial.activity, batteryPercent: 92,
      robotLabel: "Synthetic", robots: initial.robots, language: "en", userKey: "test",
      entryKey: initial.selection.entryId, vacuumEntityId: "vacuum.synthetic", robotSettings: { ...settings("07:00:00"), ...defaults() } };
    effects.sync(projection);
    await effects.refreshCatalog(true);
    window.__tiptoe = { store, effects, projection, calls, settings, defaults, release: (fail = false) => release(fail) };
  }, { url: HARNESS, restoring });
}

const state = page => page.evaluate(() => {
  const { store, calls } = window.__tiptoe;
  return { calls, command: store.value.command, pending: store.value.pendingAction, notice: store.value.notice?.key ?? null };
});

test("a Tiptoe time goes to its time entity and settles only when the entity reports it", async ({ page }) => {
  await setupWrite(page);
  await page.evaluate(() => { const run = window.__tiptoe; run.operation = run.effects.executeAction({ id: "set-robot-setting", setting: "tiptoe_end", value: "06:30" }); });
  await expect.poll(() => state(page)).toMatchObject({ command: "pending", pending: "setting:tiptoe_end" });
  expect((await state(page)).calls).toEqual([["time", "set_value", { time: "06:30:00" }, "time.until", { acknowledgementTimeout: "mutation" }]]);
  await page.evaluate(() => window.__tiptoe.release());
  expect(await state(page)).toMatchObject({ command: "pending" });
  await page.evaluate(async () => {
    const run = window.__tiptoe;
    run.effects.sync({ ...run.projection, robotSettings: run.settings("06:30:00") });
    await run.operation;
  });
  expect(await state(page)).toMatchObject({ command: "idle", pending: null, notice: null });
});

for (const [setting, value, entity, reported] of [
  ["cleaning_mode", "mop", "select.mode", ["mop"]],
  ["coverage_setting", "heavy_duty", "select.coverage", ["vacuum", "heavy_duty"]],
]) {
  test(`a new default for ${setting} goes to its select and settles only when the select reports it`, async ({ page }) => {
    await setupWrite(page);
    await page.evaluate(([setting, value]) => { const run = window.__tiptoe; run.operation = run.effects.executeAction({ id: "set-robot-setting", setting, value }); }, [setting, value]);
    await expect.poll(() => state(page)).toMatchObject({ command: "pending", pending: `setting:${setting}` });
    expect((await state(page)).calls).toEqual([["select", "select_option", { option: value }, entity, { acknowledgementTimeout: "mutation" }]]);
    await page.evaluate(() => window.__tiptoe.release());
    expect(await state(page)).toMatchObject({ command: "pending" });
    await page.evaluate(async (reported) => {
      const run = window.__tiptoe;
      run.effects.sync({ ...run.projection, robotSettings: run.defaults(...reported) });
      await run.operation;
    }, reported);
    expect(await state(page)).toMatchObject({ command: "idle", pending: null, notice: null });
  });
}

test("a refused Tiptoe change is reported as unconfirmed", async ({ page }) => {
  await setupWrite(page);
  await page.evaluate(() => { const run = window.__tiptoe; run.operation = run.effects.executeAction({ id: "set-robot-setting", setting: "tiptoe", value: false }); });
  await expect.poll(() => state(page)).toMatchObject({ pending: "setting:tiptoe" });
  expect((await state(page)).calls[0].slice(0, 4)).toEqual(["switch", "turn_off", {}, "switch.quiet"]);
  await page.evaluate(async () => { const run = window.__tiptoe; run.release(true); await run.operation; });
  expect(await state(page)).toMatchObject({ command: "idle", pending: null, notice: "v4_setting_failed" });
});

test("no Tiptoe change is sent while Home Assistant restores borrowed hours", async ({ page }) => {
  await setupWrite(page, true);
  await page.evaluate(async () => {
    const run = window.__tiptoe;
    await run.effects.executeAction({ id: "set-robot-setting", setting: "tiptoe", value: false });
    await run.effects.executeAction({ id: "set-robot-setting", setting: "tiptoe_end", value: "06:30" });
  });
  expect(await state(page)).toMatchObject({ calls: [], command: "idle" });
});
