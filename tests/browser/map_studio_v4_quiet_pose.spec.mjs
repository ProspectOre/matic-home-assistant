import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

for (const held of [false, true]) test(held
  ? "a fresh pushed position retires a pending quiet-feed read"
  : "a quiet acknowledged position feed recovers from HA without restarting the stream", async ({page}) => {
  await page.clock.install();
  const {panelTag} = await installPanelFixture(page, {moduleSource: "packaged",
    initialRobotStates: {"vacuum.synthetic": {state: "cleaning", attributes: {matic_entry_id: "synthetic-entry"}}},
  });
  await page.evaluate(held => {
    const panel = window.__panelFixture.createPanel();
    const original = panel.hass;
    window.poseRecoveryReads = 0;
    panel.hass = {...original, fetchWithAuth: (path, init) => {
      if (path !== "/api/matic_robot/slam_pose/synthetic-entry") return original.fetchWithAuth(path, init);
      window.poseRecoveryReads++;
      const response = () => Response.json({
        position: [2, 3], heading: 0, source: "exact_pose", map_floor_coherent: true,
        map_session_key: "a".repeat(64), pose_age_seconds: 0, observed_at: 1_800_000_002,
      });
      if (held) {
        window.pendingPoseSignal = init.signal;
        return new Promise(resolve => { window.releasePose = () => resolve(response()); });
      }
      return Promise.resolve(response());
    }};
    document.body.append(panel);
  }, held);
  const panel = page.locator(panelTag);
  const exact = () => panel.evaluate(el => el.getWorkspaceSnapshot().map.exactPose);
  const reads = () => page.evaluate(() => window.poseRecoveryReads);
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().map.available)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.openSubscriptions)).toBe(1);
  await page.evaluate(() => window.__panelFixture.pushPose([1, 1], {observed_at: 1_800_000_001}));
  await expect.poll(exact).toBe(true);
  expect(await reads()).toBe(0);
  await page.clock.runFor(5_001);
  await expect.poll(exact).toBe(false);
  await page.clock.runFor(2_100);
  await expect.poll(reads).toBe(1);
  if (held) {
    await page.evaluate(() => window.__panelFixture.pushPose([5, 6], {observed_at: 1_800_000_003}));
    await expect.poll(() => page.evaluate(() => window.pendingPoseSignal.aborted)).toBe(true);
    await page.evaluate(() => window.releasePose());
  }
  await expect.poll(exact).toBe(true);
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().resources.pose.value?.position)).toEqual(held ? [5, 6] : [2, 3]);
  await page.clock.runFor(3_000);
  expect(await reads()).toBe(1);
  await panel.evaluate(el => {
    const h = el.hass, id = "vacuum.synthetic";
    el.hass = {...h, states: {...h.states, [id]: {...h.states[id], state: "docked"}}};
  });
  await page.clock.runFor(8_000);
  expect(await reads()).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.openSubscriptions)).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
