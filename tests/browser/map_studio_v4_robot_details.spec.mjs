// Robot settings rows from entities Home Assistant already has: Child lock,
// the bag, firmware and the calendar of the robot's schedules.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const TAG = "matic-map-studio-gallery-v0-4-0";

async function gallery(page, scenario) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
  await page.evaluate(({ tag, scenario }) => {
    if (!customElements.get(tag)) throw new Error("The review module did not register the gallery");
    const element = document.createElement(tag);
    element.controls = false;
    element.scenario = scenario;
    element.__events = [];
    element.addEventListener("matic-workspace-action", event => element.__events.push({ setting: event.detail.setting, value: event.detail.value }));
    window.addEventListener("hass-more-info", event => element.__events.push({ moreInfo: event.detail.entityId }));
    document.body.style.margin = "0"; document.body.append(element);
  }, { tag: TAG, scenario });
  return page.locator(TAG);
}

const events = ui => ui.evaluate(element => element.__events);

test("Child lock writes through its switch and firmware and schedules open their entities", async ({ page }) => {
  const ui = await gallery(page, "robot");
  // Opening Schedules adds a page to the history; only a load replaces the document.
  let documentLoads = 0;
  page.on("domcontentloaded", () => { documentLoads += 1; });
  const lock = ui.getByRole("switch", { name: "Child lock", exact: true });
  await expect(lock).toHaveAttribute("aria-checked", "false");
  await lock.click();
  // Without a bag problem the robot alert sensor can't tell a fine bag from a missing reading.
  await expect(ui.getByRole("group", { name: "Bag" })).toHaveCount(0);
  const firmware = ui.getByRole("button", { name: /Robot Firmware 1\.2\.3 · Compatible/ });
  await firmware.click();
  await ui.getByRole("button", { name: /^Schedules/ }).click();
  await ui.getByRole("button", { name: "Open calendar" }).click();
  expect(await events(ui)).toEqual([
    { setting: "child_lock", value: true },
    { moreInfo: "update.synthetic_firmware" },
    { moreInfo: "calendar.synthetic_schedules" },
  ]);
  await ui.getByRole("button", { name: "Back to Robot settings" }).click();
  // Change the fixture state, not the document that owns its modules.
  await ui.evaluate(element => element.setScenario("robot-child-lock-on"));
  await expect(lock).toHaveAttribute("aria-checked", "true");
  expect(documentLoads).toBe(0);
});

for (const [scenario, state, action] of [
  ["robot-bag-full", "Bag is full", "Replace the bag and close the lid."],
  ["robot-bag-missing", "Bag not detected", "Insert the bag fully and close the lid."],
]) {
  test(`${scenario} says what to do`, async ({ page }) => {
    const ui = await gallery(page, scenario);
    const bag = ui.getByRole("group", { name: "Bag", exact: true });
    await expect(bag).toContainText(state);
    await expect(bag).toContainText(action);
  });
}

test("the adapter reads the selected robot's details by their matic_detail attribute", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";`, resolveDir: process.cwd() },
    bundle: true, format: "esm", write: false });
  await page.route("**/robot-details-test.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const details = await page.evaluate(async () => {
    const { HassAdapter } = await import("/robot-details-test.js");
    const detail = (entry, key) => ({ state: "on", attributes: { matic_entry_id: entry, matic_detail: key } });
    const states = {
      "vacuum.one": { state: "docked", attributes: { matic_entry_id: "one" } },
      "update.one": detail("one", "firmware"), "calendar.one": detail("one", "schedules"),
      "update.two": detail("two", "firmware"),
    };
    const ids = projection => Object.fromEntries(Object.entries(projection.robotDetails).map(([key, [id]]) => [key, id]));
    const adapter = new HassAdapter();
    const selected = ids(adapter.project({ states }, { config: { entry_id: "one" } }));
    delete states["vacuum.one"];
    return { selected, none: ids(adapter.project({ states }, { config: { entry_id: "one" } })) };
  });
  expect(details).toEqual({ selected: { firmware: "update.one", schedules: "calendar.one" }, none: {} });
});
