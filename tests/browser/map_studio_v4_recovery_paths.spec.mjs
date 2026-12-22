import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const key = "matic_robot_home_shortcuts.synthetic-entry";
const userData = { [key]: { version: 2, pins: [], excluded: [] } };
const mount = async (page, options = {}) => {
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData, ...options });
  return page.locator(fixture.panelTag);
};
const snapshot = (panel) => panel.evaluate(el => el.getWorkspaceSnapshot());

test("a late shortcut read cannot replace a successful retry", async ({ page }) => {
  const panel = await mount(page);
  await page.clock.install();
  await page.evaluate(() => {
    window.__panelFixture.deferNextUserDataRead();
    document.body.append(window.__panelFixture.createPanel());
  });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingUserDataReadCount())).toBe(1);
  await page.clock.fastForward(15_100);
  const retry = panel.locator(".pins-error").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect.poll(async () => (await snapshot(panel)).homePins.status).toBe("ready");
  await page.evaluate(() => window.__panelFixture.releaseUserDataRead());
  await expect(retry).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.userData())).toEqual(userData);
});

test("a missing history module leaves a recovery action and a usable Home", async ({ page }) => {
  await page.route("**/map_studio_v4/chunks/run-history-resources-*.js", route => route.abort());
  const panel = await mount(page);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  await expect(panel.getByRole("button", { name: /^Last clean · Couldn't load/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Choose rooms" })).toBeEnabled();
  await spaceTab(panel, "Activity").click();
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Activity keeps the last good list, labels it stale and recovers in place", async ({ page }) => {
  const panel = await mount(page);
  await page.evaluate(() => {
    window.__runHistory = { entry_id: "synthetic-entry", robot_history: true, runs: [] };
    const el = window.__panelFixture.createPanel();
    const original = el.hass.fetchWithAuth.bind(el.hass);
    el.hass = { ...el.hass, fetchWithAuth: (path, ...args) =>
      window.failActivity && path.includes("/runs/") ? Promise.resolve(new Response(null, { status: 503 })) : original(path, ...args) };
    document.body.append(el);
  });
  await expect.poll(async () => (await snapshot(panel)).resources.runs.status).toBe("ready");
  await page.evaluate(() => { window.failActivity = true; });
  await spaceTab(panel, "Activity").click();
  const stale = panel.getByText("Showing saved cleans. Couldn’t refresh history.");
  await expect(stale).toBeVisible();
  await page.evaluate(() => { window.failActivity = false; });
  const timeline = panel.getByRole("region", { name: "Activity timeline" });
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("photos");
  await expect(stale).toHaveCount(0);
  await timeline.getByRole("combobox", { name: "Filter by type" }).selectOption("cleans");
  await expect(panel.getByRole("button", { name: "Try again" })).toHaveCount(1);
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => (await snapshot(panel)).resources.runs.status).toBe("ready");
  await expect(stale).toHaveCount(0);
});

test("a missing Stop reply releases Stop without replaying the command", async ({ page }) => {
  const panel = await mount(page, { initialRobotStates: {
    "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } },
  } });
  await page.clock.install();
  await page.evaluate(() => {
    window.__panelFixture.deferNextService();
    document.body.append(window.__panelFixture.createPanel());
  });
  const stop = panel.getByRole("button", { name: "Stop cleaning" });
  await stop.click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
  await page.clock.fastForward(20_100);
  await expect(stop).toBeEnabled();
  await expect.poll(async () => (await snapshot(panel)).notice?.key).toBe("v4_notice_stop_unconfirmed");
  await page.evaluate(() => window.__panelFixture.releaseService());
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.service))).toEqual(["stop_intelligent_cleaning"]);
  expect((await snapshot(panel)).command).toBe("failed");
});

for (const setting of [false,true]) for (const outcome of ["confirmed","rejected","timeout"]) {
  test(`packaged ${setting ? "double pass" : "clean everything"} — ${outcome}`, async ({page}) => {
    const panel = await mount(page,{initialPlanCatalog:{rooms:[{room_id:"room-a", name:"Kitchen"}],plans:[],selected_plan:null},
      initialRobotStates:{
        "vacuum.synthetic":{state:"docked",attributes:{matic_entry_id:"synthetic-entry"}},
        "switch.deep":{state:"off",attributes:{matic_entry_id:"synthetic-entry",matic_setting:"deep_mop"}},
      }});
    await page.clock.install();
    await page.evaluate(() => {
      window.__panelFixture.deferNextService();
      document.body.append(window.__panelFixture.createPanel());
    });
    await expect.poll(async () => (await snapshot(panel)).coherence).toBe("current");
    if (setting) await panel.locator(".robot-name").click();
    const control = setting ? panel.getByRole("switch",{name:"Double-pass mopping"})
      : panel.getByRole("button",{name:"Clean everything",exact:true});
    await control.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
    const calls = () => page.evaluate(() => window.__panelFixture.serviceCalls.map(c=>c.service));
    expect(await calls()).toEqual([setting?"turn_on":"clean_room_sequence"]);
    if (setting) {
      await expect(control).not.toBeChecked();
      await expect(control).toBeDisabled();
    } else await expect(panel.getByRole("button",{name:"Stop cleaning"})).toBeEnabled();
    if (outcome === "timeout") await page.clock.fastForward(21000);
    else if (outcome === "rejected") await page.evaluate(() => window.__panelFixture.rejectService());
    else {
      await page.evaluate(() => window.__panelFixture.releaseService());
      await panel.evaluate((el,setting) => {
        const states = structuredClone(el.hass.states);
        states[setting?"switch.deep":"vacuum.synthetic"].state = setting?"on":"cleaning";
        if (!setting) states["vacuum.synthetic"].last_reported = new Date().toISOString();
        el.hass = {...el.hass,states};
      },setting);
    }
    if (outcome !== "confirmed") {
      await expect.poll(async () => (await snapshot(panel)).notice?.tone).toBe("error");
      if (setting) {
        await expect(control).not.toBeChecked();
        await expect(control).toBeEnabled();
      } else {
        await panel.getByRole("button",{name:"Check robot status"}).click();
        await expect(panel.getByText(/No new robot status/).first()).toBeVisible();
        await expect(control).toHaveCount(0);
        expect((await snapshot(panel)).unconfirmedStart).toBe(true);
        await page.clock.fastForward(20000);
        await panel.evaluate(el => {
          const states = structuredClone(el.hass.states);
          states["vacuum.synthetic"].last_reported = new Date().toISOString();
          el.hass = {...el.hass, states};
        });
        await panel.getByRole("button",{name:"Check robot status"}).click();
        await expect(control).toBeEnabled();
      }
      if (outcome === "timeout") await page.evaluate(() => window.__panelFixture.releaseService());
    } else if (setting) await expect(control).toBeChecked();
    else await expect(panel.getByRole("button",{name:"Pause",exact:true})).toBeEnabled();
    await expect.poll(async () => (await snapshot(panel)).command).toBe("idle");
    expect(await calls()).toHaveLength(1);
  });
}
