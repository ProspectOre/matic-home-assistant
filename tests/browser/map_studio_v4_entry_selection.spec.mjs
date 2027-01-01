import { expect, test } from "@playwright/test";
import { beginUnsavedDrawing, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { pauseClockAt } from "./clock.mjs";
import { robotPicker, spaceTab } from "./map_studio_v4_space_nav.mjs";

const secondEntry = () => ({
  entry_id: "synthetic-entry-b",
  scene_url: "/api/matic_robot/slam_scene/synthetic-b",
  history_url: "/api/matic_robot/slam_history/synthetic-b",
  areas_url: "/api/matic_robot/areas/synthetic-b",
  plans_url: "/api/matic_robot/plans/synthetic-b",
  map_revision: 7,
  map_floor_coherent: true,
  map_session_verified: true,
  map_session_key: "b".repeat(64),
  map_complete: true,
  map_truncated: false,
  selected_floor_ordinal: 1,
  map_floor_ordinal: 1,
  history_count: 1,
  history_floor_count: 2,
  map_health: "ready",
  stream_failures: 0,
  bootstrap_state: "complete",
  bootstrap_photo_seen: true,
  bootstrap_structure_seen: true,
  bootstrap_failures: 0,
  runner_locked: false,
  stop_settle_pending: false,
  plan_running: false,
  native_reconciliation_pending: false,
  native_session_active: false,
});

async function mountTwoRobotPanel(page, { hash = "", administrator = true, shown = "synthetic-entry", floors = 2, verifying = false } = {}) {
  const entryB = secondEntry();
  const entryA = {
    ...entryB,
    history_floor_count: floors,
    map_session_verified: !verifying,
    entry_id: "synthetic-entry",
    map_session_key: "a".repeat(64),
    scene_url: entryB.scene_url.replace("synthetic-b", "synthetic"),
    history_url: entryB.history_url.replace("synthetic-b", "synthetic"),
    areas_url: entryB.areas_url.replace("synthetic-b", "synthetic"),
    plans_url: entryB.plans_url.replace("synthetic-b", "synthetic"),
  };
  const robotStates = {
      "vacuum.synthetic": { state: "idle", attributes: { matic_entry_id: "synthetic-entry" } },
      "vacuum.synthetic_b": { state: "docked", attributes: { matic_entry_id: "synthetic-entry-b" } },
  };
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialCatalogEntries: [entryA, entryB],
    initialPlanCatalog: { floor_token: "f".repeat(64), rooms: [{ room_id: "room-a", name: "Kitchen" }], plans: [] },
    initialAreasCatalog: { rooms: [], areas: [], scene_url: entryA.scene_url, floor_token: "f".repeat(64) },
    scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0,0],[100,0],[100,80],[0,80]] }],
    initialRobotStates: robotStates,
  });
  await page.evaluate(({ hash, administrator }) => {
    if (hash) history.replaceState(null, "", `/${hash}`);
    const panel = window.__panelFixture.createPanel();
    panel.hass = { ...panel.hass, user: { ...panel.hass.user, is_admin: administrator } };
    document.body.append(panel);
  }, { hash, administrator });
  const selector = () => administrator ? robotPicker(page) : page.locator(fixture.panelTag).getByRole("combobox", { name: "Robot", exact: true });
  await expect((await selector()).locator("option")).toHaveCount(2);
  await expect.poll(() => page.locator(fixture.panelTag).evaluate((panel) =>
    panel.getWorkspaceSnapshot().selection.entryId)).toBe(shown);
  return { fixture, selector, entryA };
}

for (const administrator of [true, false]) {
  const who = administrator ? "an administrator" : "a user who is not an administrator";
  test(`@safety a card's link opens Matic Map on its own robot for ${who}`, async ({ page }) => {
    const { fixture, selector } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry-b", administrator, shown: "synthetic-entry-b" });
    await expect(await selector()).toHaveValue("synthetic-entry-b");
    expect(await page.evaluate(() => location.hash)).toBe("");
    const shown = () => page.locator(fixture.panelTag).evaluate((panel) => panel.getWorkspaceSnapshot().selection.entryId);
    // The panel already open follows the other card's link, and a robot that is gone changes nothing.
    await page.evaluate(() => { location.hash = "#robot/synthetic-entry"; });
    await expect.poll(shown).toBe("synthetic-entry");
    await page.evaluate(() => { location.hash = "#robot/gone"; });
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
    await expect(await selector()).toHaveValue("synthetic-entry");
    expect(await shown()).toBe("synthetic-entry");
  });
}

test("@safety a delayed or failed link module never offers another robot's controls", async ({ page }) => {
  let fail;
  const held = new Promise(resolve => { fail = resolve; });
  await page.route("**/chunks/space-link-*.js", async route => {
    await held;
    await route.abort();
  });
  const { fixture } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
  try {
    await expect(panel.getByRole("status").filter({ hasText: "Loading…" })).toBeVisible();
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    await expect(panel.getByRole("button")).toHaveText(["Cancel"]);
  } finally {
    fail();
  }
  await expect(panel.getByRole("alert")).toContainText("didn't load");
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(panel.getByRole("button")).toHaveText(["Try again", "Cancel"]);
  expect(await page.evaluate(() => location.hash)).toBe("#robot/synthetic-entry-b");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const administrator of [true, false]) {
  test(`@safety a reloading vacuum keeps the other robot reachable (admin ${administrator})`, async ({ page }) => {
    const { fixture, selector } = await mountTwoRobotPanel(page, { administrator });
    const panel = page.locator(fixture.panelTag);
    await panel.evaluate(el => {
      const { states } = el.hass;
      window.__startB = () => {
        el.hass = { ...el.hass, states: { ...el.hass.states, "vacuum.synthetic_b": states["vacuum.synthetic_b"] } };
      };
      el.hass = { ...el.hass, entities: { "vacuum.synthetic": { platform: "matic_robot" } },
        states: { "vacuum.synthetic": { state: "unavailable", attributes: {} } } };
    });
    const snapshot = () => panel.evaluate(el => {
      const { host, selection, robots } = el.getWorkspaceSnapshot();
      return [host.connected, selection.entryId, host.robotCount, robots.map(r => r.entryId).sort()];
    });
    await expect.poll(snapshot).toEqual([false, "synthetic-entry", 1, ["synthetic-entry"]]);
    await page.evaluate(() => window.__startB());
    await expect.poll(snapshot).toEqual([false, "synthetic-entry", 2, ["synthetic-entry", "synthetic-entry-b"]]);
    const choose = await selector();
    await expect(choose).toHaveValue("synthetic-entry");
    await choose.selectOption("synthetic-entry-b");
    await expect.poll(snapshot).toEqual([true, "synthetic-entry-b", 1, ["synthetic-entry-b"]]);
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety a device link finishes before a tab chosen during verification", async ({ page }) => {
  const { fixture, entryA } = await mountTwoRobotPanel(page, { verifying: true });
  const panel = page.locator(fixture.panelTag);
  const snapshot = () => panel.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    return [state.workflow, state.coherence];
  });
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry"; });
  await expect.poll(snapshot).toEqual(["none", "verifying"]);
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
  await spaceTab(panel, "Activity").click();
  await expect.poll(snapshot).toEqual(["runs", "verifying"]);
  await panel.evaluate((el, first) => {
    window.__panelFixture.setCatalogEntries([{ ...first, map_session_verified: true }]);
    el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-action", {
      detail: { id: "recheck-status" }, bubbles: true, composed: true,
    }));
  }, entryA);
  await expect.poll(snapshot).toEqual(["runs", "current"]);
  await expect(spaceTab(panel, "Activity")).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety failed layer restoration offers a reload without hiding Home", async ({ page }) => {
  await page.route("**/chunks/panel-restore-*.js", route => route.abort(), { times: 1 });
  const { fixture } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await spaceTab(panel, "Home").click();
  const alert = panel.getByRole("alert").filter({ hasText: "didn't load" });
  await expect(alert).toBeVisible();
  await expect(panel.getByRole("button", { name: "Choose rooms" })).toBeVisible();
  await Promise.all([page.waitForEvent("load"), alert.getByRole("button", { name: "Try again" }).click()]);
  await fixture.remount();
  const restored = page.waitForResponse("**/chunks/panel-restore-*.js");
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  expect((await restored).ok()).toBe(true);
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().optionalUiReady)).toBe(true);
  await expect(alert).toHaveCount(0);
});

for (const drawing of [false, true]) {
  test(`@safety a failed device link retries the right robot from a nested page (drawing ${drawing})`, async ({ page }) => {
    await page.route("**/chunks/space-link-*.js", route => route.abort(), { times: 1 });
    const { fixture } = await mountTwoRobotPanel(page);
    const panel = page.locator(fixture.panelTag);
    if (drawing) {
      await beginUnsavedDrawing(panel);
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().areaDraft.dirty)).toBe(true);
    } else {
      await spaceTab(panel, "Home").click();
      await panel.getByRole("button", { name: "Choose rooms" }).click();
    }
    await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth)).toBeGreaterThan(0);
    await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
    const retry = panel.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    if (drawing) await retry.click();
    const proceed = drawing ? panel.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Discard", exact: true }) : retry;
    await Promise.all([page.waitForEvent("load"), proceed.click()]);
    expect(await page.evaluate(() => location.hash)).toBe("#robot/synthetic-entry-b");
    await fixture.remount();
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().selection.entryId)).toBe("synthetic-entry-b");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety a device link leaves a robot whose map is still verifying", async ({ page }) => {
  const { fixture } = await mountTwoRobotPanel(page, { verifying: true });
  const panel = page.locator(fixture.panelTag);
  const state = () => panel.evaluate(element => element.getWorkspaceSnapshot());
  await expect.poll(async () => (await state()).coherence).toBe("verifying");
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
  await expect.poll(async () => (await state()).resources.entry?.entryId).toBe("synthetic-entry-b");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a device link waits for its robot while another map verifies", async ({ page }) => {
  const { fixture } = await mountTwoRobotPanel(page, { verifying: true });
  const panel = page.locator(fixture.panelTag);
  await panel.evaluate(el => {
    const { states } = el.hass;
    window.__showSecond = () => { el.hass = { ...el.hass, states }; };
    el.hass = { ...el.hass, states: { "vacuum.synthetic": states["vacuum.synthetic"] } };
  });
  const state = () => panel.evaluate(el => el.getWorkspaceSnapshot());
  await expect.poll(async () => [(await state()).robots.length, (await state()).coherence]).toEqual([1, "verifying"]);
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
  await page.evaluate(() => window.__showSecond());
  await expect.poll(async () => (await state()).resources.entry?.entryId).toBe("synthetic-entry-b");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a running household waits for the specific registered device named by a link", async ({ page }) => {
  const { fixture } = await mountTwoRobotPanel(page, { administrator: false });
  const panel = page.locator(fixture.panelTag);
  await panel.evaluate(el => {
    const { states } = el.hass;
    window.__showSecond = () => { el.hass = { ...el.hass, states }; };
    el.hass = {
      ...el.hass, config: { state: "RUNNING" },
      entities: { "vacuum.synthetic_b": { platform: "matic_robot", device_id: "second" } },
      devices: { second: { config_entries: ["synthetic-entry-b"] } },
      states: { "vacuum.synthetic": states["vacuum.synthetic"] },
    };
  });
  const snapshot = () => panel.evaluate(el => el.getWorkspaceSnapshot());
  await expect.poll(async () => (await snapshot()).robots.length).toBe(1);
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
  await expect(panel.getByRole("status").filter({ hasText: "Waiting for the robot" })).toBeVisible();
  await page.evaluate(() => window.__showSecond());
  await expect.poll(async () => (await snapshot()).selection.entryId).toBe("synthetic-entry-b");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const [administrator, placeholder] of [[true, false], [false, false], [false, true]]) {
  test(`@safety a device link waits for a registered robot after the first robot is ready (admin ${administrator}, placeholder ${placeholder})`, async ({ page }) => {
    const { fixture } = await mountTwoRobotPanel(page, { administrator });
    const panel = page.locator(fixture.panelTag);
    await panel.evaluate((el, stub) => {
      const { states } = el.hass;
      window.__showSecond = () => { el.hass = { ...el.hass, states }; };
      el.hass = {
        ...el.hass,
        entities: { "vacuum.synthetic": { platform: "matic_robot" }, "vacuum.synthetic_b": { platform: "matic_robot" } },
        states: {
          "vacuum.synthetic": states["vacuum.synthetic"],
          ...(stub ? { "vacuum.synthetic_b": { state: "unavailable", attributes: {} } } : {}),
        },
      };
    }, placeholder);
    const snapshot = () => panel.evaluate(el => el.getWorkspaceSnapshot());
    await expect.poll(async () => (await snapshot()).robots.length).toBe(1);
    if (administrator) await expect.poll(async () => (await snapshot()).coherence).toBe("current");
    await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
    await expect(panel.getByRole("status").filter({ hasText: "Waiting for the robot" })).toBeVisible();
    await expect(panel.getByRole("button")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await panel.evaluate(el => { el.remove(); document.body.append(el); });
    await expect(panel.getByRole("button")).toHaveText(["Cancel"]);
    await expect(panel.locator("dialog:modal")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.evaluate(() => window.__showSecond());
    await expect.poll(async () => (await snapshot()).selection.entryId).toBe("synthetic-entry-b");
    if (administrator) await expect.poll(async () => (await snapshot()).resources.entry?.entryId).toBe("synthetic-entry-b");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

for (const dismiss of ["Cancel", "Back"]) {
  test(`@safety ${dismiss} leaves the robot unchanged when a pending device comes online`, async ({ page }) => {
    const { fixture } = await mountTwoRobotPanel(page);
    const panel = page.locator(fixture.panelTag);
    await panel.evaluate(el => {
      const { states } = el.hass;
      window.__showSecond = () => { el.hass = { ...el.hass, states }; };
      el.hass = { ...el.hass, entities: { "vacuum.synthetic_b": { platform: "matic_robot" } },
        states: { "vacuum.synthetic": states["vacuum.synthetic"] } };
    });
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(1);
    await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
    const cancel = panel.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeVisible();
    if (dismiss === "Back") await page.evaluate(() => history.back());
    else await cancel.click();
    await expect(cancel).toHaveCount(0);
    await page.evaluate(() => window.__showSecond());
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(2);
    await expect(await robotPicker(page)).toHaveValue("synthetic-entry");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety Activity offers recovery when history code fails before map verification", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/run-history-resources-*.js", route => route.abort());
  const { fixture } = await mountTwoRobotPanel(page, { verifying: true });
  const panel = page.locator(fixture.panelTag);
  await spaceTab(panel, "Activity").click();
  await expect.poll(() => panel.evaluate(el => {
    const { coherence, resources } = el.getWorkspaceSnapshot();
    return [coherence, resources.runs.problem];
  })).toEqual(["verifying", "runs-module-unavailable"]);
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

async function hideRobot(panel, entryA) {
  await panel.evaluate((element, entry) => {
    const { states } = element.hass;
    window.__restoreRobot = () => {
      window.__panelFixture.setCatalogEntries([entry]);
      element.hass = { ...element.hass, states };
    };
    window.__panelFixture.setCatalogEntries([]);
    element.hass = { ...element.hass, states: { "vacuum.synthetic_b": states["vacuum.synthetic_b"] } };
  }, entryA);
}

for (const kind of ["plan", "area"]) {
  test(`@safety temporary robot removal preserves the ${kind} checkpoint across reload`, async ({ page, context }) => {
    const open = async tab => {
      const { fixture, entryA } = await mountTwoRobotPanel(tab, { hash: "#robot/synthetic-entry" });
      const panel = tab.locator(fixture.panelTag);
      await spaceTab(panel, "Plans").click();
      if (kind === "plan") {
        await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
      } else {
        await panel.getByRole("button", { name: "Custom areas", exact: true }).click();
        await panel.getByRole("button", { name: "New area", exact: true }).click();
        await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
      }
      return { panel, entryA };
    };
    const { panel, entryA } = await open(page);
    if (kind === "plan") await panel.getByRole("textbox", { name: "Plan name" }).fill("After dinner");
    else {
      await panel.getByRole("button", { name: "Paint", exact: true }).click();
      await panel.getByRole("region", { name: "Interactive map" }).press("Enter");
    }
    const saved = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("matic:draft:"))
      .map(key => localStorage.getItem(key)));
    await expect.poll(saved).toHaveLength(1);
    const checkpoint = await saved();
    await hideRobot(panel, entryA);
    await expect(panel.getByRole("button", { name: "Choose robot", exact: true })).toBeVisible();
    expect(await saved()).toEqual(checkpoint);
    await page.evaluate(() => window.__restoreRobot());
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry?.entryId)).toBe(entryA.entry_id);
    expect(await saved()).toEqual(checkpoint);
    await page.close({ runBeforeUnload: false });
    const next = await context.newPage();
    const { panel: resumed } = await open(next);
    await resumed.getByRole("button", { name: "Restore draft" }).click();
    if (kind === "plan") await expect(resumed.getByRole("textbox", { name: "Plan name" })).toHaveValue("After dinner");
    else await expect.poll(() => resumed.evaluate(el => el.getWorkspaceSnapshot().draw.circles)).toHaveLength(1);
    expect(await next.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety Activity reloads saved maps when the same single-floor robot returns", async ({ page }) => {
  const { fixture, entryA } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry", floors: 1 });
  const panel = page.locator(fixture.panelTag);
  const savedMaps = () => panel.evaluate(element => element.getWorkspaceSnapshot().resources.history.value?.entryId ?? null);
  await spaceTab(page, "Activity").click();
  await expect.poll(savedMaps).toBe("synthetic-entry");
  const reads = await page.evaluate(() => window.__panelFixture.historyReads);
  await hideRobot(panel, entryA);
  await expect.poll(savedMaps).toBeNull();
  await page.evaluate(() => window.__restoreRobot());
  await expect.poll(savedMaps).toBe("synthetic-entry");
  await expect(spaceTab(page, "Activity")).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => window.__panelFixture.historyReads)).toBe(reads + 1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety Activity reloads cleaning history before the returning map is verified", async ({ page }) => {
  const { fixture, entryA } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry", floors: 1 });
  const panel = page.locator(fixture.panelTag);
  await page.evaluate(() => { window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [] }; });
  await spaceTab(page, "Activity").click();
  const status = () => panel.evaluate(element => {
    const { resources, coherence } = element.getWorkspaceSnapshot();
    return [resources.runs.status, coherence];
  });
  await expect.poll(status).toEqual(["ready", "current"]);
  await hideRobot(panel, { ...entryA, map_session_verified: false });
  await expect.poll(async () => (await status())[0]).toBe("idle");
  await page.evaluate(() => window.__restoreRobot());
  await expect.poll(status).toEqual(["ready", "verifying"]);
  await expect(spaceTab(page, "Activity")).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a reload keeps the tab but releases the missing robot's data and commands", async ({ page }) => {
  const { fixture, entryA } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry" });
  const panel = page.locator(fixture.panelTag);
  await spaceTab(page, "Plans").click();
  const create = panel.getByRole("button", { name: "Create a plan", exact: true });
  await expect(create).toBeVisible();
  await hideRobot(panel, entryA);
  await expect.poll(() => panel.evaluate((element) => {
    const { resources, workflow, selection, map } = element.getWorkspaceSnapshot();
    return [workflow, selection.entryId, map.available, resources.plans.value, resources.entry];
  })).toEqual(["plans", "synthetic-entry", false, null, null]);
  await page.evaluate(() => window.__restoreRobot());
  await expect(create).toBeVisible();
  await expect(spaceTab(page, "Plans")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.entry?.entryId))
    .toBe("synthetic-entry");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety robot settings open after a single discard when a robot disappears during reconnect", async ({ page }) => {
  const { fixture } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry" });
  const panel = page.locator(fixture.panelTag);
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
  const name = panel.getByRole("textbox", { name: "Plan name" });
  await name.fill("Unfinished");
  const interrupt = () => panel.evaluate(el => {
    const { hass } = el;
    window.__restoreRobot = () => { el.hass = hass; };
    el.hass = { ...hass, connected: false, states: { "vacuum.synthetic_b": hass.states["vacuum.synthetic_b"] } };
  });
  await interrupt();
  const choose = panel.getByRole("button", { name: "Settings Selected robot unavailable", exact: true });
  await choose.click({ timeout: 5_000 });
  const dialog = panel.getByRole("dialog", { name: /Unsaved changes|Discard changes/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click({ timeout: 5_000 });
  await page.evaluate(() => window.__restoreRobot());
  await expect(name).toHaveValue("Unfinished");
  await interrupt();
  await choose.click({ timeout: 5_000 });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Robot", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const space of ["Plans", "Activity", "Photos"]) {
  test(`@safety a robot removed from ${space} offers a way to choose a different one`, async ({ page }) => {
    const { fixture, entryA, selector } = await mountTwoRobotPanel(page, { hash: "#robot/synthetic-entry" });
    const panel = page.locator(fixture.panelTag);
    await spaceTab(page, space).click();
    await expect(spaceTab(page, space)).toHaveAttribute("aria-selected", "true");
    await hideRobot(panel, entryA);
    await panel.getByRole("button", { name: "Choose robot", exact: true }).click({ timeout: 5000 });
    await page.evaluate(entry => window.__panelFixture.setCatalogEntries([entry]), secondEntry());
    await (await selector()).selectOption("synthetic-entry-b");
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry?.entryId)).toBe("synthetic-entry-b");
    await expect(spaceTab(page, "Home")).toHaveAttribute("aria-selected", "true");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety robot selector follows the requested entry while its catalog is pending @household", async ({ page }) => {
  const { fixture, selector } = await mountTwoRobotPanel(page);
  const initialGeneration = await page.locator(fixture.panelTag).evaluate((panel) =>
    panel.getWorkspaceSnapshot().generation);

  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await (await selector()).selectOption("synthetic-entry-b");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);

  await expect(await selector()).toHaveValue("synthetic-entry-b");
  const pending = await page.locator(fixture.panelTag).evaluate((panel) => panel.getWorkspaceSnapshot());
  expect(pending.selection.entryId).toBe("synthetic-entry-b");
  expect(pending.resources.entry).toBeNull();
  expect(pending.map.available).toBe(false);
  expect(pending.generation).toBeGreaterThan(initialGeneration);

  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect.poll(() => page.locator(fixture.panelTag).evaluate((panel) => {
    const state = panel.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId];
  })).toEqual(["synthetic-entry-b", "synthetic-entry-b"]);
  await expect(await selector()).toHaveValue("synthetic-entry-b");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety rapid switchback admits the latest requested entry after a stale catalog settles @household", async ({ page }) => {
  const { fixture, selector } = await mountTwoRobotPanel(page);
  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await (await selector()).selectOption("synthetic-entry-b");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);

  await (await selector()).selectOption("synthetic-entry");
  await expect(await selector()).toHaveValue("synthetic-entry");
  await page.evaluate(() => window.__panelFixture.releaseCatalog());

  await expect.poll(() => page.locator(fixture.panelTag).evaluate((panel) => {
    const state = panel.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId];
  })).toEqual(["synthetic-entry", "synthetic-entry"]);
  await expect(await selector()).toHaveValue("synthetic-entry");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety switching entries closes open layers without leaving phantom browser history @household", async ({ page }) => {
  const { fixture, selector } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await panel.evaluate((element) => {
    element.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "open-workflow", workflow: "rooms" }, bubbles: true, composed: true,
    }));
  });
  await panel.evaluate((element) => {
    element.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "enter-full-map" }, bubbles: true, composed: true,
    }));
  });
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.workflow, state.fullMap];
  })).toEqual(["rooms", true]);
  await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(2);

  // The switcher is in robot settings, which Full map covers: leave it first.
  // Their heading takes focus.
  await panel.getByRole("button", { name: "Exit full map", exact: true }).click();
  await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(1);
  const picker = await selector();
  await expect(panel.locator("#workspace-title")).toBeFocused();
  await picker.selectOption("synthetic-entry-b");
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.selection.entryId, state.workflow, state.fullMap];
  })).toEqual(["synthetic-entry-b", "none", false]);
  // The new robot's Home takes over, with focus on its name.
  await expect(panel.locator(".robot-name")).toBeFocused();
  await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);

  await page.evaluate(() => history.pushState({ selectionProbe: true }, "", `${location.pathname}#selection-probe`));
  await page.evaluate(async () => {
    const popped = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    history.back();
    await popped;
  });
  expect(await panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return { entryId: state.selection.entryId, workflow: state.workflow, fullMap: state.fullMap };
  })).toEqual({ entryId: "synthetic-entry-b", workflow: "none", fullMap: false });
  // The page's own entry carries the root marker (layer-history.ts).
  expect(await page.evaluate(() => history.state?.maticMapLayer?.depth)).toBe(0);
});

test("@safety the same user regains map access immediately after administrator access returns", async ({ page }) => {
  const clockAnchor = new Date("2026-09-30T12:00:00Z");
  await pauseClockAt(page, clockAnchor);
  const { fixture } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: false } };
  });
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.host.administrator, state.resources.entry, state.coherence];
  })).toEqual([false, null, "blocked"]);

  const readsBeforeRecovery = await page.evaluate(() => window.__panelFixture.catalogReads);
  await panel.evaluate((element) => {
    element.hass = { ...element.hass, user: { ...element.hass.user, is_admin: true } };
  });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads)).toBeGreaterThan(readsBeforeRecovery);
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.host.administrator, state.resources.entry?.entryId, state.resources.catalog.status];
  })).toEqual([true, "synthetic-entry", "ready"]);
});


test("@safety entry removal revokes a pending selection before its stale catalog returns @household", async ({ page }) => {
  const { fixture, selector, entryA } = await mountTwoRobotPanel(page);
  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await (await selector()).selectOption("synthetic-entry-b");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  const selectedGeneration = await page.locator(fixture.panelTag).evaluate((panel) =>
    panel.getWorkspaceSnapshot().generation);

  await page.locator(fixture.panelTag).evaluate((panel, entry) => {
    window.__panelFixture.setCatalogEntries([entry]);
    panel.hass = { ...panel.hass, states: { "vacuum.synthetic": panel.hass.states["vacuum.synthetic"] } };
  }, entryA);
  await expect.poll(() => page.locator(fixture.panelTag).evaluate((panel) => {
    const state = panel.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId ?? null];
  })).toEqual(["synthetic-entry-b", null]);
  const revoked = await page.locator(fixture.panelTag).evaluate((panel) => panel.getWorkspaceSnapshot());
  expect(revoked.generation).toBeGreaterThan(selectedGeneration);
  expect(revoked.map.available).toBe(false);

  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect.poll(() => page.locator(fixture.panelTag).evaluate((panel) => {
    const state = panel.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId ?? null];
  })).toEqual(["synthetic-entry-b", null]);
  expect(await page.locator(fixture.panelTag).evaluate((panel) => panel.getWorkspaceSnapshot().map.available))
    .toBe(false);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a removed requested robot never falls back to another loaded robot @household", async ({ page }) => {
  const anchor = new Date("2026-09-30T12:00:00Z");
  await pauseClockAt(page, anchor);
  const { fixture, selector, entryA } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await (await selector()).selectOption("synthetic-entry-b");
  await expect.poll(() => panel.evaluate((element) =>
    element.getWorkspaceSnapshot().resources.entry?.entryId)).toBe("synthetic-entry-b");
  // The workspace subscription, which brings the pose, opens once the map is drawn.
  await page.clock.runFor(2_100);
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return state.map.available && state.map.exactPose;
  })).toBe(true);

  await panel.evaluate((element) => {
    const originalFetch = element.hass.fetchWithAuth;
    window.__removedEntryProbe = { spatialReads: [] };
    element.hass = {
      ...element.hass,
      fetchWithAuth: async (path, init) => {
        if (/\/slam_scene\//.test(path)) {
          window.__removedEntryProbe.spatialReads.push(path.split("?", 1)[0]);
        }
        return originalFetch(path, init);
      },
    };
  });

  const readsBeforeRemoval = await page.evaluate(() => window.__panelFixture.catalogReads);
  await page.locator(fixture.panelTag).evaluate((element, retainedEntry) => {
    window.__panelFixture.setCatalogEntries([retainedEntry]);
    element.hass = {
      ...element.hass,
      states: {
        "vacuum.synthetic": {
          state: "cleaning",
          attributes: { matic_entry_id: "synthetic-entry", friendly_name: "Unselected robot" },
        },
      },
    };
  }, entryA);
  await panel.evaluate((element) => {
    element.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-action", {
      detail: { id: "recheck-status" }, bubbles: true, composed: true,
    }));
  });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads))
    .toBeGreaterThan(readsBeforeRemoval);
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId ?? null];
  })).toEqual(["synthetic-entry-b", null]);

  const unavailable = await panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return {
      selectedEntryId: state.selection.entryId,
      resourceEntry: state.resources.entry,
      mapAvailable: state.map.available,
      exactPose: state.map.exactPose,
    };
  });
  expect(unavailable).toMatchObject({
    selectedEntryId: "synthetic-entry-b",
    resourceEntry: null,
    mapAvailable: false,
    exactPose: false,
  });
  const robotSwitcher = () => robotPicker(panel);
  await expect(await robotSwitcher()).toHaveValue("synthetic-entry-b");
  expect(await (await robotSwitcher()).locator("option").evaluateAll((options) => options.map((option) => option.value)))
    .toEqual(["synthetic-entry-b", "synthetic-entry"]);

  await panel.evaluate((element) => {
    const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
    for (const id of ["stop", "save-area", "save-plan"]) {
      shell.dispatchEvent(new CustomEvent("matic-workspace-action", {
        detail: { id }, bubbles: true, composed: true,
      }));
    }
  });
  // A pose still pushed for the removed robot places nothing.
  await page.evaluate(() => window.__panelFixture.pushPose([1, 1]));
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().map.exactPose)).toBe(false);
  expect(await page.evaluate(() => window.__removedEntryProbe.spatialReads)).toEqual([]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);

  await (await robotSwitcher()).selectOption("synthetic-entry");
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return [state.selection.entryId, state.resources.entry?.entryId ?? null];
  })).toEqual(["synthetic-entry", "synthetic-entry"]);
  await page.clock.runFor(2_100);
  await expect.poll(() => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return state.map.available && state.map.exactPose;
  })).toBe(true);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety an unresolved robot link belongs only to the user who opened it", async ({ page }) => {
  const { fixture } = await mountTwoRobotPanel(page);
  const panel = page.locator(fixture.panelTag);
  await panel.evaluate(el => {
    const { states } = el.hass;
    window.__switchAccount = () => {
      el.remove();
      el.hass = { ...el.hass, user: { ...el.hass.user, id: "another-user" }, states };
      document.body.append(el);
    };
    el.hass = { ...el.hass, entities: { "vacuum.synthetic_b": { platform: "matic_robot" } },
      states: { "vacuum.synthetic": states["vacuum.synthetic"] } };
  });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(1);
  await page.evaluate(() => { location.hash = "#robot/synthetic-entry-b"; });
  await expect(panel.getByRole("status").filter({ hasText: "Waiting for the robot" })).toBeVisible();
  await page.evaluate(() => window.__switchAccount());
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(2);
  await expect(await robotPicker(page)).toHaveValue("synthetic-entry");
  await expect(panel.locator("dialog:modal")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
