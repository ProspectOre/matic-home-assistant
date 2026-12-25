import { expect, test } from "@playwright/test";

import { installPanelFixture, openPlanRules } from "./map_studio_v4_panel_fixture.mjs";

// A link into the panel (space-link.ts): #home, #plans/{id}, #activity/{run
// id} or #room/{id}, which Repairs and the device page open. It opens its
// place once, leaves the address, and lands an unknown id on its space's root
// without a notice. The review stage's #w=…&h=…&step=N is no link.

const KITCHEN = "room_aaaaaaaaaaaaaaaa";
// 1.5 cm cells from (0.15 m, 0.15 m): Kitchen, then Office to its right.
const ROOMS = [
  { room_id: KITCHEN, name: "Kitchen", center: [30, 40], boundary: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  { room_id: "room_bbbbbbbbbbbbbbbb", name: "Office", center: [80, 40], boundary: [[60, 0], [100, 0], [100, 80], [60, 80]] },
];
const PLANS = {
  rooms: ROOMS.map(({ room_id, name }) => ({ room_id, name })),
  plans: [{
    id: "daily", name: "Daily", enabled: true, run_behavior: "ordered",
    rooms: [{ room_id: KITCHEN, cleaning_mode: "vacuum", coverage_setting: "standard" }],
    room_order: [KITCHEN], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50,
  }],
};
const run = (id, plan, day) => ({
  id, source: "home_assistant", plan_name: plan, outcome: "finished", ending: "finished",
  started_at: `2026-11-${day}T09:00:00+00:00`, ended_at: `2026-11-${day}T10:00:00+00:00`,
  rooms: [{ name: "Kitchen", result: "completed" }], areas: [], trail: null, thumbnail: null,
});
const RUNS = { entry_id: "synthetic-entry", robot_history: true,
  runs: [run("run-3", "Daily", 28), run("run-2", "Weekly", 21), run("run-1", "Deep", 14)] };

const mount = async (page, hash, prepare) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", sceneRooms: ROOMS, initialPlanCatalog: PLANS });
  await prepare?.();
  await page.evaluate(({ hash, runs }) => {
    window.__runHistory = runs;
    if (hash) history.replaceState(null, "", `/${hash}`);
    document.body.append(window.__panelFixture.createPanel());
  }, { hash, runs: RUNS });
  return page.locator(fixture.panelTag);
};
const snapshot = (panel) => panel.evaluate((element) => {
  const { workflow, selection, notice, dialog, resources } = element.getWorkspaceSnapshot();
  return { workflow, planId: selection.planId, notice: notice?.key ?? null, dialog,
    plans: resources.plans.status, runs: resources.runs.status, scene: resources.scene.status };
});
const address = (page) => page.evaluate(() => location.hash);
const follow = (page, hash) => page.evaluate((value) => { location.hash = value; }, hash);
const runRows = (panel) => panel.locator("matic-run-history-v4 button[data-run]");
const runPage = (panel) => panel.locator("matic-run-page-v4").getByRole("heading");
const card = (panel) => panel.locator(".inspect");

test.describe("deep links open the right place and fall back to the root", () => {
  test("a known plan opens its Run view", async ({ page }) => {
    const panel = await mount(page, "#plans/daily");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily", notice: null });
    await expect(panel.getByRole("heading", { level: 2, name: "Daily" })).toBeVisible();
    expect(await address(page)).toBe("");
  });

  test("an unknown plan stays at Plans with no notice", async ({ page }) => {
    const panel = await mount(page, "#plans/gone");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans", plans: "ready" });
    expect(await address(page)).toBe("");
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    expect(await snapshot(panel)).toMatchObject({ workflow: "plans", notice: null, dialog: null });
  });

  test("a known run opens its page in Activity; an unknown one leaves the list", async ({ page }) => {
    const panel = await mount(page, "#activity/run-2");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready", notice: null });
    await expect(runPage(panel)).toHaveText("Weekly");
    await expect(runPage(panel)).toBeFocused();
    expect(await address(page)).toBe("");

    await follow(page, "#activity/gone");
    await expect.poll(() => address(page)).toBe("");
    await expect(runPage(panel)).toHaveCount(0);
    await expect(runRows(panel)).toHaveCount(3);
    expect(await snapshot(panel)).toMatchObject({ workflow: "runs", notice: null });
  });

  test("a room opens its card on Home; a removed room opens none", async ({ page }) => {
    const panel = await mount(page, `#room/${KITCHEN}`);
    await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
    expect(await snapshot(panel)).toMatchObject({ workflow: "none", notice: null });
    expect(await address(page)).toBe("");

    await card(panel).getByRole("button", { name: "Close" }).click();
    await expect(card(panel)).toHaveCount(0);
    await follow(page, "#room/room_ffffffffffffffff");
    await expect.poll(() => address(page)).toBe("");
    // The control: the same link to a room on the map opens its card.
    await follow(page, `#room/${encodeURIComponent(KITCHEN)}`);
    await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
    await expect(card(panel)).toHaveCount(1);
    expect(await snapshot(panel)).toMatchObject({ workflow: "none", notice: null });
  });

  test("a linked room's card has no tapped point, so it goes to the room", async ({ page }) => {
    const panel = await mount(page, `#room/${KITCHEN}`);
    await expect(card(panel).locator(".inspect-actions button")).toHaveText(["Clean", "Go to room"]);
    await card(panel).getByRole("button", { name: "Go to room", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service, data }) => [service, data.room])))
      .toEqual([["go_to_room", KITCHEN]]);
  });

  test("a removed room on a fresh page stays on Home with no card", async ({ page }) => {
    const panel = await mount(page, "#room/room_ffffffffffffffff");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none", scene: "ready" });
    await expect.poll(() => address(page)).toBe("");
    // The layers chunk draws the card; once it is in, the link has had its turn.
    const canvas = panel.locator("matic-map-canvas-v4");
    await canvas.getByRole("button", { name: "Map options", exact: true }).click();
    await expect(canvas.locator("[data-layer-control=trail]")).toBeVisible();
    await expect(card(panel)).toHaveCount(0);
    expect(await snapshot(panel)).toMatchObject({ workflow: "none", notice: null });
  });

  test("the review stage's hash is left alone, and a later link still opens", async ({ page }) => {
    const panel = await mount(page, "#w=390&h=844&step=3");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none", scene: "ready" });
    await expect(panel.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
    expect(await address(page)).toBe("#w=390&h=844&step=3");
    expect(await snapshot(panel)).toMatchObject({ workflow: "none", notice: null });

    await follow(page, "#activity");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
    expect(await address(page)).toBe("");
  });
});

test.describe("after a link", () => {
  test("an unknown plan opens Plans even where Plans last showed a plan", async ({ page }) => {
    const panel = await mount(page, "#plans/daily");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily" });
    await follow(page, "#home");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
    await follow(page, "#plans/gone");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans", notice: null, dialog: null });
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    expect(await address(page)).toBe("");
  });

  test("a link followed while the page steps back from a closed plan still opens", async ({ page }) => {
    const panel = await mount(page, "#plans/daily");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily" });
    // Closing the plan steps the browser back; the link is followed before that step lands.
    await panel.evaluate((element) => {
      const go = history.go.bind(history);
      history.go = (delta) => {
        history.go = go;
        go(delta);
        location.hash = "#plans/gone";
      };
      element.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent",
        { detail: { type: "open-space", space: "home" }, bubbles: true, composed: true }));
    });
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans", notice: null, dialog: null });
    expect(await address(page)).toBe("");
  });

  test("a room link from Choose rooms opens the room's card on Home", async ({ page }) => {
    const panel = await mount(page, null);
    await expect.poll(() => snapshot(panel)).toMatchObject({ scene: "ready" });
    const canvas = panel.locator("matic-map-canvas-v4");
    await canvas.getByRole("button", { name: "Map options", exact: true }).click();
    await expect(canvas.locator("[data-layer-control=trail]")).toBeVisible();
    await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent",
      { detail: { type: "open-workflow", workflow: "rooms" }, bubbles: true, composed: true })));
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "rooms" });
    await follow(page, `#room/${KITCHEN}`);
    await expect(card(panel).getByRole("heading", { name: "Kitchen" })).toBeVisible();
    expect(await snapshot(panel)).toMatchObject({ workflow: "none", notice: null });
    expect(await address(page)).toBe("");
  });

  test("a run's page opens for its link only, and again when the link is followed again", async ({ page }) => {
    const panel = await mount(page, "#activity/run-2");
    await expect(runPage(panel)).toHaveText("Weekly");
    await follow(page, "#home");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
    await follow(page, "#activity");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
    await expect(runRows(panel)).toHaveCount(3);
    await expect(runPage(panel)).toHaveCount(0);
    await follow(page, "#home");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
    await follow(page, "#activity/run-2");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs" });
    await expect(runPage(panel)).toHaveText("Weekly");
  });
});

test("quick Escape presses close a clean's page once and stay in Matic Map", async ({ page }) => {
  await page.goto("/");
  const panel = await mount(page, "#activity/run-2");
  await expect(runPage(panel)).toBeFocused();
  await panel.evaluate(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    window.__steps = 0;
    window.addEventListener("popstate", () => { window.__steps += 1; });
    const press = () => active.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }));
    for (let count = 0; count < 3; count += 1) press();
    // The page has closed by now, and its step back has not landed.
    queueMicrotask(() => queueMicrotask(press));
  });
  await expect(runPage(panel)).toHaveCount(0);
  await expect(runRows(panel)).toHaveCount(3);
  // A second step back would land here, in a new document without the count.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__steps)).toBe(1);
  expect(await snapshot(panel)).toMatchObject({ workflow: "runs" });
});

test("a clean linked once Activity has loaded keeps focus on its own heading", async ({ page }) => {
  const panel = await mount(page, "#activity");
  await expect(runRows(panel)).toHaveCount(3);
  await follow(page, "#home");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
  // The page can be in before the frame in which the shell places focus.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => window.setTimeout(() => frame(callback), 200);
  });
  await follow(page, "#activity/run-2");
  await expect(runPage(panel)).toHaveText("Weekly");
  await page.waitForTimeout(500);
  await expect(runPage(panel)).toBeFocused({ timeout: 1 });
});

test("Escape closes robot settings opened from a clean's page", async ({ page }) => {
  const panel = await mount(page, "#activity/run-2");
  await expect(runPage(panel)).toBeFocused();
  const entries = await page.evaluate(() => history.length);
  await panel.locator(".robot-name").click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "robot" });
  // One entry, the settings' own: a second one would take this Escape's step back.
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);
  await page.keyboard.press("Escape");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs" });
});

test("Escape still goes back when a reload keeps a closed page's history marker", async ({ page }) => {
  const panel = await mount(page, "#activity/run-2");
  await expect(runPage(panel)).toBeFocused();
  await page.reload();
  expect(await page.evaluate(() => history.state?.maticPage)).toBe(1);
  await mount(page);
  await expect.poll(() => snapshot(panel)).toMatchObject({ scene: "ready" });
  await panel.locator(".robot-name").click();
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "robot" });
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await snapshot(panel)).workflow).not.toBe("robot");
});

test.describe("a hash that is no link leaves Back, Escape and Back to plans as they were", () => {
  const openDaily = async (page, panel) => {
    await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent",
      { detail: { type: "open-workflow", workflow: "plans" }, bubbles: true, composed: true })));
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily" });
  };

  test("Back asks once before leaving a dirty draft", async ({ page }) => {
    const panel = await mount(page, "#plans/");
    await expect.poll(() => snapshot(panel)).toMatchObject({ scene: "ready" });
    await panel.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent",
      { detail: { type: "open-workflow", workflow: "plans" }, bubbles: true, composed: true })));
    // A new plan sits one step above Plans, so Back lands on the page's own entry.
    await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "New plan" })).toBeVisible();
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily, renamed");
    const discard = panel.getByRole("dialog", { name: "Unsaved changes" });
    for (let press = 0; press < 2; press += 1) {
      await page.evaluate(() => history.back());
      await expect(discard).toBeVisible();
      await expect(discard).toHaveCount(1);
      // Escape closes the prompt with its first press and keeps the edit.
      await page.keyboard.press("Escape");
      await expect(discard).toHaveCount(0);
      await expect(panel.getByRole("textbox", { name: "Plan name" })).toHaveValue("Daily, renamed");
      expect(await snapshot(panel)).toMatchObject({ workflow: "plan", dialog: null });
    }
    expect(await address(page)).toBe("#plans/");
  });

  test("Escape and Done each leave a plan with one press", async ({ page }) => {
    const panel = await mount(page, "#plans/");
    await expect.poll(() => snapshot(panel)).toMatchObject({ scene: "ready" });
    await openDaily(page, panel);
    const entries = await page.evaluate(() => history.length);
    await page.keyboard.press("Escape");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans" });
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan" });
    await panel.getByRole("button", { name: "Done" }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans" });
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan" });
    expect(await page.evaluate(() => history.length)).toBe(entries);
    expect(await address(page)).toBe("#plans/");
  });
});

test("#home returns to Home from another space", async ({ page }) => {
  const panel = await mount(page, "#plans");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans" });
  await follow(page, "#home");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "none" });
  expect(await address(page)).toBe("");
});

test("a link replaces the workflow a Try again reload would resume", async ({ page }) => {
  const panel = await mount(page, "#activity", async () => {
    // Hold the link's chunk until long after the floor is located, when the
    // resumed workflow would open.
    await page.route("**/chunks/space-link-*.js", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fallback();
    });
    await page.evaluate(() => {
      sessionStorage.setItem("matic-map-resume", JSON.stringify({ workflow: "plans", at: Date.now() }));
      window.__seen = new Set();
      const record = () => {
        const panel = document.querySelector("body > *:last-child");
        const workflow = panel?.getWorkspaceSnapshot?.().workflow;
        if (workflow) window.__seen.add(workflow);
        requestAnimationFrame(record);
      };
      requestAnimationFrame(record);
    });
  });
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready" });
  expect(await page.evaluate(() => [...window.__seen])).toEqual(["none", "runs"]);
});

test.describe("a link that would leave a dirty draft asks once", () => {
  const editDaily = async (page) => {
    const panel = await mount(page, "#plans/daily");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily" });
    await panel.getByRole("button", { name: "Edit Daily", exact: true }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "Daily" })).toBeFocused();
    await openPlanRules(panel);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily, renamed");
    return panel;
  };
  const discard = (panel) => panel.getByRole("dialog", { name: "Unsaved changes" });

  test("Keep editing keeps the plan edit and drops the link; Discard follows it", async ({ page }) => {
    const panel = await editDaily(page);
    await follow(page, "#activity/run-2");
    await expect(discard(panel)).toBeVisible();
    await expect(discard(panel)).toHaveCount(1);
    await discard(panel).getByRole("button", { name: "Keep editing" }).click();
    await expect(discard(panel)).toHaveCount(0);
    await expect(panel.getByRole("textbox", { name: "Plan name" })).toHaveValue("Daily, renamed");
    expect(await snapshot(panel)).toMatchObject({ workflow: "plan", dialog: null });
    expect(await address(page)).toBe("");

    await follow(page, "#activity/run-2");
    await expect(discard(panel)).toBeVisible();
    await discard(panel).getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "runs", runs: "ready", dialog: null });
    await expect(runPage(panel)).toHaveText("Weekly");
    await expect(discard(panel)).toHaveCount(0);
  });

  test("a link to a plan asks before leaving a drawn area", async ({ page }) => {
    const panel = await mount(page, "#plans");
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plans", plans: "ready" });
    await panel.locator("matic-map-shell-v4").evaluate((shell) => {
      for (const detail of [
        { type: "open-workflow", workflow: "areas" },
        { type: "open-workflow", workflow: "draw" },
        { type: "patch-area-draft", patch: { dirty: true } },
      ]) shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
    });
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "draw" });
    await follow(page, "#plans/daily");
    await expect(discard(panel)).toBeVisible();
    await expect(discard(panel)).toHaveCount(1);
    await discard(panel).getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily", dialog: null });
    await expect(panel.getByRole("heading", { level: 2, name: "Daily" })).toBeVisible();
  });
});

test("a link opens a plan on a phone @mobile", async ({ page }) => {
  const panel = await mount(page, "#plans/daily");
  await expect.poll(() => snapshot(panel)).toMatchObject({ workflow: "plan", planId: "daily", notice: null });
  await expect(panel.getByRole("heading", { level: 2, name: "Daily" })).toBeAttached();
  expect(await address(page)).toBe("");
});
