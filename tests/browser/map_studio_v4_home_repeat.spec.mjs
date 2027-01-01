import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const COPY = "A room has a daily clean limit. Choose rooms to start a clean that respects it.";
const LOCALIZED_COPY = "This daily limit needs a managed clean from Rooms.";
const SHORTCUTS = { "matic_robot_home_shortcuts.synthetic-entry": { version: 2, pins: [], excluded: [] } };
const TARGET = { id: "robot-12345678901234567890", ended_at: "2026-12-01T08:30:00Z", rooms: ["Kitchen"] };
const RUNS = {
  repeat_target: TARGET,
  entry_id: "synthetic-entry",
  robot_history: true,
  runs: [{ id: "robot-run", source: "home_assistant", started_at: "2026-12-01T08:00:00Z",
    ended_at: "2026-12-01T08:30:00Z", plan_name: null, outcome: "finished", ending: "finished",
    rooms: [{ name: "Hall", result: "unconfirmed" }, { name: "Den", result: "unconfirmed" },
      { name: "Kitchen", result: "completed" }], areas: [], trail: null, thumbnail: "robot-run" }],
};

const mount = async (page, history = RUNS) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: SHORTCUTS });
  await page.evaluate(({ runs, localizedCopy }) => {
    window.__runHistory = runs;
    const panel = window.__panelFixture.createPanel();
    panel.hass = { ...panel.hass, localize: (key) => key === "component.matic_robot.common.v4_repeat_daily_limit"
      ? localizedCopy : key };
    window.__repeatPanel = panel;
    document.body.append(panel);
  }, { runs: history, localizedCopy: LOCALIZED_COPY });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.status)).toBe("ready");
  await expect(panel.locator("[data-repeat-clean]")).toBeVisible();
  return panel;
};

for (const workflow of ["none", "runs"]) test(`reattaching during a pending history read retries ${workflow}`, async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: SHORTCUTS });
  await page.evaluate((runs) => {
    window.__runHistory = runs;
    window.__holdRuns = true;
    document.body.append(window.__panelFixture.createPanel());
  }, RUNS);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => page.evaluate(() => window.__heldRuns?.length)).toBeGreaterThan(0);
  if (workflow === "runs") {
    await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(
      new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: "runs" }, bubbles: true, composed: true }),
    ));
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("runs");
  }
  await panel.evaluate((element) => {
    element.remove();
    window.__holdRuns = false;
    document.body.append(element);
  });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.runs.status)).toBe("ready");
  await page.evaluate(() => window.__heldRuns.forEach((finish) => finish()));
});

test("reopening Home reads a clean completed while disconnected", async ({ page }) => {
  const panel = await mount(page);
  await panel.evaluate((element) => {
    element.remove();
    window.__runHistory.repeat_target = { id: "robot-22222222222222222222", ended_at: "2026-12-02T08:30:00Z", rooms: ["Office"] };
    document.body.append(element);
  });
  await expect(panel.getByRole("button", { name: /^Repeat last clean/ })).toHaveAccessibleName("Repeat last clean, Office");
});

test("Repeat reopens ready history after the panel is reattached", async ({ page }) => {
  const panel = await mount(page);
  await panel.evaluate((element) => {
    element.remove();
    document.body.append(element);
  });
  await panel.getByRole("button", { name: /^Repeat last clean/ }).click();
  await panel.locator("[data-repeat-option]").first().click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(
    (call) => call.data.params?.expected_session_id,
  ))).toEqual([TARGET.id]);
  const activity = (state) => panel.evaluate((element, value) => {
    element.hass = { ...element.hass, states: { ...element.hass.states,
      "vacuum.synthetic": { state: value, last_reported: new Date().toISOString(), attributes: { matic_entry_id: "synthetic-entry" } } } };
  }, state);
  await activity("cleaning");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().activity)).toBe("cleaning");
  await panel.evaluate((element) => {
    element.remove();
    document.body.append(element);
  });
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().optionalUiReady)).toBe(true);
  await page.evaluate(() => {
    window.__runHistory.repeat_target = { id: "robot-22222222222222222222", ended_at: "2026-12-02T08:30:00Z", rooms: ["Office"] };
  });
  await activity("docked");
  await expect(panel.getByRole("button", { name: /^Repeat last clean/ })).toHaveAccessibleName("Repeat last clean, Office");
});

test("Repeat dispatches only once while its service call is pending", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  const repeat = panel.getByRole("button", { name: /^Repeat last clean/ });
  await repeat.click();
  await panel.locator("[data-repeat-option]").first().click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
  await expect(repeat).toHaveCount(0);
  await panel.evaluate(el => el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(
    new CustomEvent("matic-workspace-action", {detail:{id:"repeat-clean", token:window.__runHistory.repeat_target.id, entryId:"synthetic-entry"}, bubbles:true, composed:true})));
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([{
    domain: "vacuum", service: "send_command", data: { command: "redo_last_clean", params: { expected_session_id: TARGET.id } },
    target: { entity_id: "vacuum.synthetic" },
  }]);
  await page.evaluate(() => window.__panelFixture.releaseService());
});

test("Repeat names only the native mission and refreshes a stale record without sending again", async ({ page }) => {
  const panel = await mount(page);
  const repeat = panel.getByRole("button", { name: /^Repeat last clean/ });
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Kitchen");
  await expect(panel.locator(".now-title")).toHaveText("Ready");
  await page.evaluate(() => {
    window.__runHistory.repeat_target = { id: "robot-22222222222222222222", ended_at: "2026-12-02T08:30:00Z", rooms: ["Office"] };
    window.__panelFixture.failNextService("send_command", {
      translation_domain: "matic_robot", translation_key: "redo_session_changed",
    });
  });
  await repeat.click();
  await panel.locator("[data-repeat-option]").first().click();
  await expect(panel.getByRole("region", { name: "Notifications" }).getByText(/The last clean changed. Nothing started/)).toBeVisible();
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Office");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.data.params.expected_session_id))).toEqual([TARGET.id]);
});

test("a stale Repeat event cannot start a different session or robot", async ({ page }) => {
  const panel = await mount(page);
  await panel.evaluate((element, token) => {
    const shell = [...element.shadowRoot.children].find((node) => node.localName.startsWith("matic-map-shell-v4"));
    for (const detail of [{ id: "repeat-clean" }, { id: "repeat-clean", token, entryId: "other" },
      { id: "repeat-clean", token: "robot-22222222222222222222", entryId: "synthetic-entry" }]) {
      shell.dispatchEvent(new CustomEvent("matic-workspace-action", { detail, composed: true, bubbles: true }));
    }
  }, TARGET.id);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Home refreshes Repeat and Last clean as a new clean finishes", async ({ page }) => {
  const panel = await mount(page);
  const repeat = panel.getByRole("button", { name: /^Repeat last clean/ });
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Kitchen");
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
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Kitchen");
  // The robot reports the final history after it has already gone back to the dock.
  await page.evaluate(() => {
    Object.assign(window.__runHistory.runs[0], { ended_at: "2026-12-02T08:30:00Z",
      outcome: "finished", ending: "finished", rooms: [{ name: "Office", result: "completed" }] });
    window.__runHistory.repeat_target = { id: "robot-22222222222222222222", ended_at: "2026-12-02T08:30:00Z", rooms: ["Office"] };
  });
  await expect(repeat).toHaveAccessibleName("Repeat last clean, Office");
  await expect(panel.locator(".now-title")).toHaveText("Docked");
});

test("a refused Repeat shows the verified daily-limit reason once and stays on Home", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.failNextService("send_command", {
    translation_domain: "matic_robot", translation_key: "daily_room_limit_requires_managed",
  }));
  await panel.getByRole("button", { name: /^Repeat last clean/ }).click();
  await panel.locator("[data-repeat-option]").first().click();
  const notice = panel.getByRole("region", { name: "Notifications" }).getByText(LOCALIZED_COPY, { exact: true });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCount(1);
  await expect(panel.getByRole("button", { name: /^Repeat last clean/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toBeVisible();
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(({ domain, service, data, target }) =>
    ({ domain, service, data, target })))).toEqual([{
    domain: "vacuum", service: "send_command", data: { command: "redo_last_clean", params: { expected_session_id: TARGET.id } },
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

test("an unanswered Repeat holds the next start", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.failNextService("send_command", new Error("transport lost")));
  await panel.getByRole("button", { name: /^Repeat last clean/ }).click();
  await panel.locator("[data-repeat-option]").first().click();
  await expect(panel.locator(".now-bar").first()).toContainText("Checking the robot");
  await expect(panel.locator("[data-notice-toast]")).toBeHidden();
  await expect(panel.getByRole("button", { name: "Clean everything", exact: true })).toHaveAttribute("aria-disabled", "true");
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBe(true);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await expect(panel.getByText(LOCALIZED_COPY, { exact: true })).toHaveCount(0);
});

test("Home tracks the position of Recent cleans only while its picker is open", async ({ page }) => {
  const panel = await mount(page);
  const menu = panel.locator("#recent-cleans");
  const counts = await menu.evaluate(async (menu) => {
    const root = menu.getRootNode();
    const shell = root.host;
    const trigger = menu.previousElementSibling;
    let reads = 0;
    const bounds = trigger.getBoundingClientRect.bind(trigger);
    trigger.getBoundingClientRect = () => { reads++; return bounds(); };
    const scroll = () => {
      const before = reads;
      root.dispatchEvent(new Event("scroll"));
      return reads - before;
    };
    const toggle = async (open) => {
      const toggled = new Promise((resolve) => menu.addEventListener("toggle", resolve, { once: true }));
      menu.togglePopover(open);
      await toggled;
    };
    const rerender = async () => {
      shell.requestUpdate();
      await shell.updateComplete;
    };
    await rerender();
    const closed = scroll();
    await toggle(true);
    await rerender();
    const open = scroll();
    await toggle(false);
    const dismissed = scroll();
    await toggle(true);
    window.__repeatPanel.remove();
    return [closed, open, dismissed, scroll()];
  });
  expect(counts).toEqual([0, 1, 0, 0]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Repeat opens without motion, dismisses and starts only the chosen recent clean", async ({ page }) => {
  const recent = Array.from({ length: 6 }, (_, i) => ({ ...TARGET,
    id: "robot-" + String(i + 1).repeat(20), rooms: ["Room " + (i + 1)] }));
  const panel = await mount(page, { ...RUNS, repeat_target: recent[0], repeat_targets: recent });
  const repeat = panel.getByRole("button", { name: /^Repeat last clean/ });
  await expect(repeat.locator(".ms-icon")).toHaveCount(1);
  await repeat.click();
  const choices = panel.getByRole("group", { name: "Recent cleans" }).getByRole("button");
  await expect(choices).toHaveCount(5);
  const button = await repeat.boundingBox();
  const menu = await panel.locator("#recent-cleans").boundingBox();
  const above = menu.y < button.y;
  expect(Math.abs(menu.x + menu.width - button.x - button.width)).toBeLessThan(1);
  expect(Math.abs(above ? menu.y + menu.height - button.y : button.y + button.height - menu.y)).toBeLessThan(2);
  expect(await repeat.evaluate(el => el.hasAttribute("data-above"))).toBe(above);
  await expect(repeat.locator(".ms-icon")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(choices).toHaveCount(0);
  await expect(repeat).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toHaveLength(0);
  await repeat.click();
  await choices.nth(3).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.data))).toEqual([
    { command: "redo_recent_clean", params: { expected_session_id: recent[3].id } },
  ]);
});

test("an older clean is never offered as the last one", async ({ page }) => {
  const panel = await mount(page, { ...RUNS, repeat_target: null, repeat_targets: [TARGET] });
  await expect(panel.getByRole("button", { name: /^Repeat last clean/ })).toHaveCount(0);
  await panel.getByRole("button", { name: "Recent cleans", exact: true }).click();
  await panel.getByRole("group", { name: "Recent cleans" }).getByRole("button").click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.data))).toEqual([
    { command: "redo_recent_clean", params: { expected_session_id: TARGET.id } },
  ]);
});
