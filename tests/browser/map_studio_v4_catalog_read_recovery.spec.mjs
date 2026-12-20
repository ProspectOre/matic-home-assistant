import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const prepare = async (page, resource, status = 503, active = false) => {
  await page.clock.install();
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", userData: null,
    ...(active && {initialRobotStates: {"vacuum.synthetic": {state: "cleaning", attributes: {matic_entry_id: "synthetic-entry"}}}}),
  });
  await page.evaluate(([resource, status]) => {
    const panel = window.__panelFixture.createPanel();
    const original = panel.hass;
    window.catalogFaultReads = 0;
    panel.hass = { ...original, fetchWithAuth: (path, init) => {
      if (path.endsWith(`/${resource}/synthetic`) && ++window.catalogFaultReads === 1)
        return Promise.resolve(new Response(null, { status }));
      return original.fetchWithAuth(path, init);
    } };
    document.body.append(panel);
  }, [resource, status]);
  const panel = page.locator(panelTag);
  const state = (read) => panel.evaluate((element, name) => element.getWorkspaceSnapshot().resources[name].status, read);
  const navigate = (workflow) => panel.locator("matic-map-shell-v4").evaluate((shell, workflow) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow }, bubbles: true, composed: true }),
  ), workflow);
  await expect.poll(() => state("scene")).toBe("ready");
  if (!active) await navigate(resource === "plans" ? "plans" : "areas");
  await expect.poll(() => state(resource)).toBe("error");
  return { panel, state, navigate };
};
const advanceBackoff = async page => page.clock.setSystemTime(await page.evaluate(() => Date.now() + 30_000));

for (const resource of ["plans", "areas"]) {
  test(`a transient ${resource} read recovers without a click or a write`, async ({page}) => {
    const {panel, state} = await prepare(page, resource);
    await advanceBackoff(page);
    await expect.poll(() => state(resource), { timeout: 10_000 }).toBe("ready");
    expect(await panel.evaluate(element => element.getWorkspaceSnapshot().workflow)).toBe(resource);
    expect(await page.evaluate(() => window.catalogFaultReads)).toBe(2);
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("a transient Plans read is not retried after leaving that workflow", async ({page}) => {
  const {navigate} = await prepare(page, "plans");
  await navigate("none");
  const reads = await page.evaluate(() => window.__panelFixture.catalogReads);
  await advanceBackoff(page);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.catalogReads), { timeout: 12_000 }).toBeGreaterThan(reads);
  expect(await page.evaluate(() => window.catalogFaultReads)).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("an area retry stays on the same floor when a local draft changes", async ({page}) => {
  const {panel, state} = await prepare(page, "areas");
  await panel.locator("matic-map-shell-v4").evaluate(shell => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", {
      detail: {type: "patch-area-draft", patch: {name: "Unsaved cleanup"}},
      bubbles: true, composed: true,
    }),
  ));
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().areaDraft.name)).toBe("Unsaved cleanup");
  await advanceBackoff(page);
  await expect.poll(() => state("areas"), {timeout: 10_000}).toBe("ready");
  expect(await panel.evaluate(el => {
    const {name, dirty} = el.getWorkspaceSnapshot().areaDraft;
    return [name, dirty];
  })).toEqual(["Unsaved cleanup", true]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Home recovers a failed pushed zone update in place", async ({page}) => {
  const outline = [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]];
  const {panelTag} = await installPanelFixture(page, {moduleSource: "packaged", initialAreasCatalog: {
    scene_url: "/api/matic_robot/slam_scene/synthetic", rooms: [], areas: [], selected_area: null,
    zones: [{kind: "no_go", outline, holes: [], room_ids: [], area_ids: []}],
  }});
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const status = () => panel.evaluate(el => el.getWorkspaceSnapshot().resources.areas.status);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.openSubscriptions)).toBe(1);
  await panel.evaluate(el => {
    const hass = el.hass;
    window.zoneRefreshReads = 0;
    el.hass = { ...hass, fetchWithAuth: (path, init) => {
      if (path.endsWith("/areas/synthetic") && ++window.zoneRefreshReads === 1)
        return Promise.resolve(new Response(null, {status: 503}));
      return hass.fetchWithAuth(path, init);
    } };
    window.__panelFixture.announce("areas");
  });
  // On a busy browser the next catalog result may already have replaced the
  // error by the time another assertion runs. The wrapper records both reads.
  await expect.poll(() => page.evaluate(() => window.zoneRefreshReads), {timeout: 12_000}).toBeGreaterThanOrEqual(2);
  await expect.poll(status).toBe("ready");
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().workflow)).toBe("none");
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().resources.areas.value.zones.map(zone => zone.kind))).toEqual(["no_go"]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Home recovers a failed plans read while a clean is active and no plan is pinned", async ({page}) => {
  const {panel, state} = await prepare(page, "plans", 503, true);
  expect(await panel.evaluate(el => {
    const {workflow, activity, homePins} = el.getWorkspaceSnapshot();
    return [workflow, activity, homePins.pins.length];
  })).toEqual(["none", "cleaning", 0]);
  await advanceBackoff(page);
  await expect.poll(() => state("plans"), {timeout: 10_000}).toBe("ready");
  expect(await page.evaluate(() => window.catalogFaultReads)).toBe(2);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
