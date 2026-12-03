import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const COPY = "A room has a daily clean limit. Choose rooms to start a clean that respects it.";
const LOCALIZED_COPY = "This daily limit needs a managed clean from Rooms.";
const SHORTCUTS = { "matic_robot_home_shortcuts.synthetic-entry": { version: 2, pins: [], excluded: [] } };
const RUNS = {
  entry_id: "synthetic-entry",
  robot_history: true,
  runs: [{ id: "robot-run", source: "home_assistant", started_at: "2026-12-01T08:00:00Z",
    ended_at: "2026-12-01T08:30:00Z", plan_name: null, outcome: "finished", ending: "finished",
    rooms: [{ name: "Kitchen", result: "completed" }], areas: [], trail: null, thumbnail: "robot-run" }],
};

const mount = async (page) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: SHORTCUTS });
  await page.evaluate(({ runs, localizedCopy }) => {
    window.__runHistory = runs;
    const panel = window.__panelFixture.createPanel();
    panel.hass = { ...panel.hass, localize: (key) => key === "component.matic_robot.common.v4_repeat_daily_limit"
      ? localizedCopy : key };
    window.__repeatPanel = panel;
    document.body.append(panel);
  }, { runs: RUNS, localizedCopy: LOCALIZED_COPY });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.status)).toBe("ready");
  await expect(panel.getByRole("button", { name: "Repeat", exact: true })).toBeVisible();
  return panel;
};

test("Repeat dispatches only once while its service call is pending", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  const repeat = panel.getByRole("button", { name: "Repeat", exact: true });
  await repeat.dispatchEvent("click");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
  await repeat.dispatchEvent("click");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([{
    domain: "vacuum", service: "send_command", data: { command: "redo_last_clean" },
    target: { entity_id: "vacuum.synthetic" },
  }]);
  await page.evaluate(() => window.__panelFixture.releaseService());
});

test("Home refreshes Repeat and Last clean as a new clean finishes", async ({ page }) => {
  const panel = await mount(page);
  const repeat = panel.getByRole("button", { name: "Repeat", exact: true });
  await expect(repeat).toHaveAccessibleDescription(/Kitchen/);
  await panel.evaluate((element) => {
    const history = window.__runHistory;
    const running = { ...history.runs[0], id: "new-run", started_at: "2026-12-02T08:00:00Z",
      ended_at: null, outcome: "running", ending: "running", rooms: [{ name: "Office", result: "running" }] };
    history.runs.unshift(running);
    const states = structuredClone(element.hass.states);
    states["vacuum.synthetic"].state = "cleaning";
    element.hass = { ...element.hass, states };
  });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.value.runs[0].outcome))
    .toBe("running");
  await panel.evaluate((element) => {
    window.__holdRuns = true;
    const states = structuredClone(element.hass.states);
    states["vacuum.synthetic"].state = "docked";
    element.hass = { ...element.hass, states };
  });
  await expect.poll(() => page.evaluate(() => window.__heldRuns?.length ?? 0)).toBe(1);
  await page.evaluate(() => { window.__holdRuns = false; window.__heldRuns.shift()(); });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.status)).toBe("ready");
  await expect(repeat).toHaveAccessibleDescription(/Kitchen/);
  // The robot reports the final history after it has already gone back to the dock.
  await page.evaluate(() => Object.assign(window.__runHistory.runs[0], { ended_at: "2026-12-02T08:30:00Z",
    outcome: "finished", ending: "finished", rooms: [{ name: "Office", result: "completed" }] }));
  await expect(repeat).toHaveAccessibleDescription(/Office/);
  await panel.getByRole("button", { name: /Last clean/ }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().selection.runId)).toBe("new-run");
});

test("a refused Repeat shows the verified daily-limit reason once and stays on Home", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.failNextService("send_command", {
    translation_domain: "matic_robot", translation_key: "daily_room_limit_requires_managed",
  }));
  await panel.getByRole("button", { name: "Repeat", exact: true }).click();
  const notice = panel.getByRole("region", { name: "Notifications" }).getByText(LOCALIZED_COPY, { exact: true });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCount(1);
  await expect(panel.getByRole("button", { name: "Repeat", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service, data, target }) =>
    ({ domain, service, data, target })))).toEqual([{
    domain: "vacuum", service: "send_command", data: { command: "redo_last_clean" },
    target: { entity_id: "vacuum.synthetic" },
  }]);
});

test("cold idle Home reads runs only after map admission and optional UI frames", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: SHORTCUTS });
  await page.evaluate((runs) => {
    window.__runHistory = runs;
    window.__holdRuns = true;
    window.__panelFixture.deferNextSceneRead();
    document.body.append(window.__panelFixture.createPanel());
  }, RUNS);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingSceneReadCount())).toBe(1);
  expect(await panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return { map: state.map.available, optionalUiReady: state.optionalUiReady, runs: state.resources.runs.status };
  })).toEqual({ map: false, optionalUiReady: false, runs: "idle" });
  expect(await page.evaluate(() => window.__panelFixture.historyReads)).toBe(0);

  await page.evaluate(() => window.__panelFixture.releaseSceneRead());
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().optionalUiReady)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__heldRuns?.length ?? 0)).toBe(1);
  expect(await panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return { map: state.map.available, optionalUiReady: state.optionalUiReady, runs: state.resources.runs.status };
  })).toEqual({ map: true, optionalUiReady: true, runs: "loading" });
  expect(await page.evaluate(() => window.__panelFixture.historyReads)).toBe(1);
  const chunks = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(({ name }) => new URL(name).pathname).filter((path) => path.includes("/chunks/")));
  expect(chunks.some((path) => /\/(?:home|activity)-space-/u.test(path))).toBe(false);
  expect(chunks.some((path) => /\/run-history-resources-/u.test(path))).toBe(true);

  await page.evaluate(() => { window.__holdRuns = false; window.__heldRuns.splice(0).forEach((release) => release()); });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.status)).toBe("ready");
});

test("unrecognized Repeat failures retain the unconfirmed notice", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.failNextService("send_command", new Error("transport lost")));
  await panel.getByRole("button", { name: "Repeat", exact: true }).click();
  await expect(panel.getByRole("region", { name: "Notifications" })
    .getByText("Home Assistant can't confirm that command, so check the robot before trying again.", { exact: true })).toBeVisible();
  await expect(panel.getByText(LOCALIZED_COPY, { exact: true })).toHaveCount(0);
});
