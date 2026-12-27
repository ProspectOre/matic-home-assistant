// A clean paused before Home Assistant has answered its start: that answer
// comes only after Resume, so Resume must not wait for it.
import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const UNANSWERED_MS = 25_000;

async function mount(page) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{ id: "room-a", name: "Kitchen", center: [50, 40], boundary: [[0, 0], [100, 0], [100, 80], [0, 80]] }],
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans: [] },
    initialRobotStates: {
      "vacuum.synthetic": { state: "docked", last_reported: new Date(Date.now() - 1_000).toISOString(), attributes: { matic_entry_id: "synthetic-entry" } },
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "idle", activity: "docked" });
  return panel;
}

const button = (panel, name) => panel.getByRole("button", { name, exact: true }).first();
const calls = (page) => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service));
const snapshot = (panel) => panel.evaluate((element) => {
  const { command, activity, unconfirmedStart, notice } = element.getWorkspaceSnapshot();
  return { command, activity, unconfirmedStart, notice: notice?.key ?? null };
});
const settled = (activity) => ({ command: "idle", activity, unconfirmedStart: false, notice: null });

const report = (panel, activity) => panel.evaluate((element, state) => {
  const states = structuredClone(element.hass.states);
  Object.assign(states["vacuum.synthetic"], { state, last_reported: new Date().toISOString() });
  element.hass = { ...element.hass, states };
}, activity);

async function startUnanswered(page) {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.clock.fastForward(2_000);
  return panel;
}

test("a start paused before its answer offers Resume at once and no error @safety", async ({ page }) => {
  const panel = await startUnanswered(page);
  await report(panel, "paused");
  await expect.poll(() => snapshot(panel)).toEqual(settled("paused"));
  await expect(button(panel, "Resume")).toBeEnabled();
  await page.clock.fastForward(UNANSWERED_MS);
  await expect.poll(() => snapshot(panel)).toEqual(settled("paused"));
  await button(panel, "Resume").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "send_command"]);
  await report(panel, "cleaning");
  await page.evaluate(() => window.__panelFixture.releaseService());
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
});

test("a robot that already cleans can be paused before its start is answered @safety", async ({ page }) => {
  const panel = await startUnanswered(page);
  await report(panel, "cleaning");
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  await button(panel, "Pause").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "pause"]);
  await report(panel, "paused");
  await page.clock.fastForward(UNANSWERED_MS);
  await expect.poll(() => snapshot(panel)).toEqual(settled("paused"));
  await expect(button(panel, "Resume")).toBeEnabled();
});

test("an answer that names a problem still shows once the robot reports the clean @safety", async ({ page }) => {
  const panel = await startUnanswered(page);
  await report(panel, "cleaning");
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  await page.evaluate(() => window.__panelFixture.rejectService(0, Object.assign(new Error("limit"), { translation_domain: "matic_robot", translation_key: "daily_room_limit_reached" })));
  await expect.poll(async () => (await snapshot(panel)).notice).toBe("v4_notice_start_daily_limit");
  await expect.poll(async () => (await snapshot(panel)).command).toBe("idle");
});

test("a Pause that fails while the robot cleans on still says so @safety", async ({ page }) => {
  const panel = await startUnanswered(page);
  await report(panel, "cleaning");
  await expect.poll(() => snapshot(panel)).toEqual(settled("cleaning"));
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Pause").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "pause"]);
  await page.clock.fastForward(2_000);
  await report(panel, "cleaning");
  await page.evaluate(() => window.__panelFixture.rejectService(1, new Error("synthetic failure")));
  await expect.poll(async () => (await snapshot(panel)).notice).toBe("v4_notice_action_unconfirmed");
});

test("a start the robot never reports is still unconfirmed @safety", async ({ page }) => {
  const panel = await startUnanswered(page);
  await page.clock.fastForward(UNANSWERED_MS);
  await expect.poll(() => snapshot(panel)).toMatchObject({ command: "failed", unconfirmedStart: true, notice: "v4_notice_action_unconfirmed" });
});

test("rooms chosen for a clean that pauses before its answer leave the screen @safety", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(panel, "Choose rooms").click();
  await panel.getByRole("checkbox", { name: "Kitchen", exact: true }).check();
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await button(panel, "Clean 1 room").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.clock.fastForward(2_000);
  await report(panel, "paused");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
});

for (const activity of ["paused", "cleaning"]) test(`everyone at home can act on a robot that is ${activity} before its start is answered`, async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => { element.householdHangs = true; });
  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await gallery.evaluate((element, next) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: next });
  }, activity);
  const action = gallery.getByRole("button", { name: activity === "paused" ? "Resume" : "Pause", exact: true });
  await expect(action).toBeEnabled();
  await expect(action).not.toHaveAttribute("aria-disabled", "true");
  await page.clock.runFor(UNANSWERED_MS);
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  await expect(action).not.toHaveAttribute("aria-disabled", "true");
});

for (const [key, text] of [
  ["coverage_native_session_active", "The robot is already cleaning, so wait for it to finish."],
  ["daily_room_limit_reached", "Daily limit reached · Resets at midnight"],
  ["coverage_start_unconfirmed", null],
]) test(`everyone at home sees why a start was refused after another clean began: ${key}`, async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "household" });
  await gallery.evaluate((element) => {
    element.householdHangs = new Promise((_resolve, reject) => { window.refuse = reject; });
  });
  await gallery.getByRole("button", { name: "Clean everything", exact: true }).click();
  await gallery.evaluate((element) => {
    element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: "cleaning" });
  });
  await expect(gallery.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
  await page.evaluate((key) => window.refuse({ translation_domain: "matic_robot", translation_key: key }), key);
  const notice = gallery.locator(".notice");
  if (text) await expect(notice).toHaveText(text);
  else {
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    await expect(notice).toHaveCount(0);
  }
});
