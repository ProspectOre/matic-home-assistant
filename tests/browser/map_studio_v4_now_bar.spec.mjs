// The Now bar (docs/redesign/structure.md): one place for the robot's status
// and for Pause, Resume and Stop, in the wide inspector, at the top of the
// phone sheet at every detent and as the Full map pill.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";
const ACTIVE_HISTORY = JSON.parse(readFileSync(new URL("./fixtures/matic_active_cleaning_history.json", import.meta.url), "utf8"));
const KITCHEN = { id: "room-kitchen", name: "Kitchen", center: [0.5, 0.5], boundary: [[0, 0], [1, 0], [1, 1], [0, 1]] };

async function loadGallery(page, scenario, narrow) {
  if (!narrow) await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ tag, scenario, narrow }) => {
    await import("/map_studio_v4-review/review.js");
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = scenario;
    gallery.narrow = narrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
    // What the panel would execute: the gallery has no backend.
    window.__actions = [];
    document.addEventListener("matic-workspace-action", (event) => window.__actions.push(event.detail.id));
  }, { tag: GALLERY_TAG, scenario, narrow });
  return page.locator(GALLERY_TAG);
}

const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);

const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
const stopButton = (root) => nowBar(root).getByRole("button", { name: "Stop cleaning", exact: true });

for (const narrow of [false, true]) {
  test(`Stop is in the Now bar at peek, half, full and in full map${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, "cleaning", narrow);
    await expect(nowBar(gallery)).toHaveCount(1);
    await expect(nowBar(gallery).locator(".now-title")).toHaveText("Cleaning");
    if (narrow) {
      const sheet = gallery.locator(".mobile-sheet");
      const collapse = gallery.getByRole("button", { name: "Collapse panel", exact: true });
      const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
      while (await collapse.isEnabled()) await collapse.click();
      for (const detent of ["peek", "half", "full"]) {
        await expect(sheet).toHaveAttribute("data-detent", detent);
        await expect(stopButton(gallery)).toBeVisible();
        await expect(stopButton(gallery)).toHaveClass(/ms-btn--danger/);
        if (detent !== "full") await expand.click();
      }
    } else {
      await expect(stopButton(gallery)).toBeVisible();
      await expect(stopButton(gallery)).toHaveClass(/ms-btn--danger/);
    }
    // The screen's own primary is never Stop.
    await expect(gallery.locator(".action-bar").getByRole("button", { name: /Stop/ })).toHaveCount(0);
    await gallery.getByRole("button", { name: "Full map", exact: true }).click();
    await expect(nowBar(gallery)).toHaveCount(1);
    await expect(nowBar(gallery).getByRole("button")).toHaveText(["Pause", "Stop", "Exit full map"]);
    await stopButton(gallery).click();
    await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["stop"]);
    await expect(gallery.getByRole("button", { name: "Exit full map", exact: true })).toBeVisible();
  });
}

test("Choose rooms keeps its own action while cleaning", async ({ page }) => {
  const gallery = await loadGallery(page, "rooms-ready", false);
  const selection = await gallery.evaluate((element) => element.getWorkspaceSnapshot().selection);
  await patchState(gallery, { activity: "cleaning", selection: { ...selection, roomIds: selection.roomIds.slice(0, 2), roomSettings: selection.roomSettings.slice(0, 2) } });
  const primary = gallery.locator(".action-bar").getByRole("button", { name: "Clean 2 rooms", exact: true });
  await expect(primary).toHaveAttribute("aria-disabled", "true");
  await expect(primary).toHaveAccessibleDescription("Stop the current clean first.");
  await expect(stopButton(gallery)).toBeEnabled();
});

test("the Now bar stays live on a saved map", async ({ page }) => {
  const gallery = await loadGallery(page, "history", false);
  await expect(nowBar(gallery).locator(".now-title")).toHaveText("Saved map");
  await expect(nowBar(gallery).getByRole("button")).toHaveCount(0);
  await patchState(gallery, { activity: "cleaning" });
  await expect(nowBar(gallery).locator(".now-title")).toHaveText("Cleaning");
  await stopButton(gallery).click();
  await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["stop"]);
});

for (const scenario of ["access", "robot-offline"]) {
  test(`someone without access sees no actions and one reason: ${scenario}`, async ({ page }) => {
    const gallery = await loadGallery(page, scenario, false);
    await patchState(gallery, { activity: "cleaning" });
    const reason = scenario === "access" ? "Administrator only" : "Last known map · read only";
    await expect(nowBar(gallery).locator(".now-title")).toHaveText(scenario === "access" ? "Access required" : "Robot offline");
    await expect(nowBar(gallery).getByRole("button")).toHaveCount(0);
    await expect(gallery.getByText(reason, { exact: true })).toHaveCount(1);
    await expect(gallery.locator(".action-bar").getByRole("button")).toHaveCount(0);
  });
}

async function openPanel(page, states = {}) {
  const { installPanelFixture } = await import("./map_studio_v4_panel_fixture.mjs");
  const fixture = await installPanelFixture(page, { sceneRooms: [KITCHEN], initialRobotStates: {
    "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry", battery_level: 70 } },
    "sensor.synthetic_current_room": { state: "Kitchen", attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
    ...states,
  } });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  return page.locator(fixture.panelTag);
}

// Change entity states the way Home Assistant does: a new states object.
const setStates = (page, change) => page.evaluate((change) => {
  const panel = document.querySelector(window.__panelFixture.panelTag);
  const states = structuredClone(panel.hass.states);
  if (change.vacuum) states["vacuum.synthetic"].state = change.vacuum;
  if (change.run) Object.assign(states["sensor.synthetic_cleaning_history"].attributes.run, change.run);
  panel.hass = { ...panel.hass, states };
}, change);

const motionCalls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls
  .filter(({ domain }) => domain === "vacuum" || domain === "matic_robot")
  .map(({ domain, service, data, target }) => ({ domain, service, data, target })));

test("Pause calls vacuum.pause and then offers Resume", async ({ page }) => {
  const panel = await openPanel(page);
  await expect(nowBar(panel).getByRole("button")).toHaveText(["Pause", "Stop"]);
  await nowBar(panel).getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(() => motionCalls(page)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: { entity_id: "vacuum.synthetic" } },
  ]);
  await setStates(page, { vacuum: "paused" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Paused in Kitchen");
  await expect(nowBar(panel).getByRole("button")).toHaveText(["Resume", "Stop"]);
});

test("pausing a plan run keeps the plan", async ({ page }) => {
  const panel = await openPanel(page, {
    "sensor.synthetic_cleaning_history": { state: "ready", attributes: structuredClone(ACTIVE_HISTORY) },
  });
  const runId = () => panel.evaluate((element) => element.getWorkspaceSnapshot().lastRun?.runId ?? null);
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Cleaning");
  await nowBar(panel).getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(async () => (await motionCalls(page)).length).toBe(1);
  // A paused part holds: the run stays running and its rooms stay its own.
  await setStates(page, { vacuum: "paused" });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Paused in Kitchen");
  await nowBar(panel).getByRole("button", { name: "Resume", exact: true }).click();
  await expect.poll(() => motionCalls(page)).toEqual([
    { domain: "vacuum", service: "pause", data: {}, target: { entity_id: "vacuum.synthetic" } },
    { domain: "vacuum", service: "send_command", data: { command: "resume" }, target: { entity_id: "vacuum.synthetic" } },
  ]);
  expect(await runId()).toBe("partial-1");
  // The hold outlasted the plan's completion timeout and Home Assistant
  // ended the run while the robot still reports paused.
  await setStates(page, { vacuum: "paused", run: { outcome: "failed", completed_room_count: 1 } });
  await expect(nowBar(panel).locator(".now-title")).toHaveText("Last run did not finish");
  await expect(nowBar(panel).getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await expect(stopButton(panel)).toBeVisible();
});
