// Home while a clean is under way (live-clean.ts): the clean takes the Clean
// bar's place, with the robot's progress, the run's confirmed rooms and this
// clean's queue, while Pause and Stop stay in the Now bar.
import { expect, test } from "@playwright/test";
import { installPanelFixture, openQueueChanges } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY = "matic-map-studio-gallery-v0-4-0";

// The walkthrough stage frame fills the viewport, as the panel does in Home Assistant.
async function stage(page, viewport, hash) {
  await page.setViewportSize(viewport);
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  await page.evaluate(() => {
    window.__actions = [];
    document.addEventListener("matic-workspace-action", (event) => window.__actions.push(event.detail.id), { capture: true });
  });
  return page.locator(GALLERY);
}

const patch = (gallery, applied) => gallery.evaluate((element, change) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...change });
}, applied);

const queue = (root) => root.getByRole("region", { name: "This clean", exact: true });
const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
// The shell's own polite region, not the map's.
const politeText = (gallery) => gallery.evaluate((element) => {
  const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
  return [...shell.shadowRoot.querySelectorAll('[aria-live="polite"]')].map((region) => region.textContent.trim()).join("|");
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`a clean with progress replaces the Clean bar, under Pause and Stop, at ${viewport.width} px`, async ({ page }) => {
    const gallery = await stage(page, viewport, "steps=cleaning-progress");
    const block = nowBar(gallery);
    await expect(block).toBeVisible();
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    const meter = block.getByRole("progressbar", { name: "Run progress" });
    await expect(meter).toHaveAttribute("value", "55");
    await expect(meter).toHaveAttribute("aria-valuetext", "55%, About 44 min left");
    await expect(block).toContainText("55% overall · about 44 min left");
    await expect(block.locator(".now-title")).toHaveText("Cleaning Office");
    await expect(block).toContainText("1 of 4 rooms done · Edges");
    await expect(queue(gallery).getByRole("listitem")).toHaveText([
      /Kitchen\s*Done/u, /Office\s*Cleaning now · Vacuum · Optimal/u, /Living room\s*Vacuum and mop · Optimal/u, /Bedroom\s*Vacuum · Quick/u]);
    // Nothing in the block is a live region: progress ticks are never read out.
    await expect(block.locator('[aria-live], [role="status"], [role="alert"]')).toHaveCount(0);
    // Pause and Stop stay in the Now bar, in view and one tap each.
    const pause = nowBar(gallery).getByRole("button", { name: "Pause", exact: true });
    const stop = nowBar(gallery).getByRole("button", { name: "Stop cleaning", exact: true });
    for (const button of [pause, stop]) {
      await expect(button).toBeInViewport();
      await expect(button).toBeEnabled();
    }
    await stop.click();
    await expect.poll(() => page.evaluate(() => window.__actions)).toEqual(["stop"]);
  });
}

test("a clean without a progress report keeps one status and no empty progress card", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-no-progress");
  const block = nowBar(gallery);
  await expect(block).toContainText("Kitchen");
  await expect(block.getByRole("progressbar")).toHaveCount(0);
  await expect(queue(gallery)).toContainText("Home Assistant can't confirm which rooms are next.");
  // A partial reading must not surface a misleading estimate.
  await patch(gallery, { robotRun: { phase: null, percent: null, remainingSeconds: 600 } });
  await expect(block).not.toContainText("About 10 min left");
  await expect(block.getByRole("progressbar")).toHaveCount(0);
});

test("charging to resume shows the battery and that cleaning resumes once charged", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=recharging");
  const block = nowBar(gallery);
  const meter = block.getByRole("progressbar", { name: "Battery" });
  await expect(meter).toHaveAttribute("value", "18");
  await expect(block).toContainText("Charging to resume");
  await expect(block).not.toContainText(/min left/u);
  await patch(gallery, { batteryPercent: null });
  await expect(block.getByRole("progressbar")).toHaveCount(0);
  await expect(block).toContainText("Charging to resume");
});

test("only a new Now bar title is announced, never a progress tick", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=cleaning-progress");
  await expect(nowBar(gallery).getByRole("progressbar")).toHaveAttribute("value", "55");
  const before = await politeText(gallery);
  for (const percent of [56, 57, 58]) {
    await patch(gallery, { robotRun: { phase: "edges", percent, remainingSeconds: (100 - percent) * 60 } });
    await expect(nowBar(gallery).getByRole("progressbar")).toHaveAttribute("value", String(percent));
  }
  expect(await politeText(gallery)).toBe(before);
  await patch(gallery, { robotRun: { phase: "toekicks", percent: 59, remainingSeconds: 600 } });
  await expect(nowBar(gallery)).toContainText("Toekicks");
  expect(await politeText(gallery)).toBe(before);
  // Crossing a finished room or one still waiting is not cleaning it.
  for (const room of ["Kitchen", "Bedroom"]) {
    await patch(gallery, { currentArea: room });
    await expect(nowBar(gallery).locator(".now-title")).toHaveText("Cleaning");
    await expect(nowBar(gallery)).toContainText(`In ${room} · Toekicks`);
  }
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const queue = state.resources.queue;
    const steps = queue.value.steps.filter(({ name }) => name === "Bedroom").map((step) => ({ ...step, position: "current" }));
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, queue: { ...queue, value: { ...queue.value, steps } } } });
  });
  await expect.poll(() => politeText(gallery)).toBe("Cleaning Bedroom");
});

test("a room's menu opens under its row, one at a time, by keyboard too", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=cleaning-progress");
  const list = queue(gallery);
  const office = list.getByRole("button", { name: "Change Office", exact: true });
  await expect(office).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("combobox")).toHaveCount(0);
  await office.focus();
  await page.keyboard.press("Enter");
  await expect(office).toHaveAttribute("aria-expanded", "true");
  await expect(office).toBeFocused();
  await expect(list.getByRole("group", { name: "Change Office" }).getByRole("button")).toHaveText(["Skip", "Clean again"]);
  await expect(list.getByRole("combobox", { name: "Cleaning mode" })).toBeVisible();
  const bedroom = list.getByRole("button", { name: "Change Bedroom", exact: true });
  await bedroom.press("Enter");
  await expect(office).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("group", { name: "Change Bedroom" }).getByRole("button")).toHaveText(["Skip", "Clean next"]);
  await page.keyboard.press("Space");
  await expect(bedroom).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("combobox")).toHaveCount(0);
});

test("the Now bar title stays clear of the sheet handle beside a long queue @mobile", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-live-queue");
  const title = nowBar(gallery).locator(".now-title");
  await expect(title).toHaveText("Cleaning Kitchen");
  const handle = await gallery.locator(".sheet-handle").boundingBox();
  const box = await title.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(handle.y + handle.height);
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this room" })).toBeInViewport();
});

test("forced colors retain a visible native progress control", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-progress");
  const meter = nowBar(gallery).getByRole("progressbar");
  await expect(meter).toBeVisible();
  await expect(meter).toHaveAttribute("value", "55");
  await expect(meter).toHaveAttribute("max", "100");
});

test("a one-room clean is a list of that room", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=cleaning-progress");
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const current = state.resources.queue.value.steps.find((step) => step.position === "current");
    element.replaceWorkspaceState({
      ...state,
      lastRun: { ...state.lastRun, roomCount: 1, completedRoomCount: 0 },
      resources: { ...state.resources, queue: {
        ...state.resources.queue, value: { ...state.resources.queue.value, steps: [current], past: [] },
      } },
    });
  });
  await expect(nowBar(gallery).getByRole("progressbar")).toHaveCount(1);
  await expect(nowBar(gallery).getByRole("button", { name: "Pause", exact: true })).toBeInViewport();
  await expect(nowBar(gallery).getByRole("button", { name: "Stop cleaning", exact: true })).toBeInViewport();
  await expect(gallery.getByRole("group", { name: "Shortcuts" })).toHaveCount(0);
  await expect(queue(gallery).getByRole("listitem")).toHaveCount(1);
  // The only room left can start over, not be skipped.
  await queue(gallery).getByRole("button", { name: "Change Office", exact: true }).press("Enter");
  await expect(queue(gallery).getByRole("group", { name: "Change Office" }).getByRole("button")).toHaveText(["Clean again"]);
  await expect(nowBar(gallery).getByRole("button", { name: "Stop cleaning", exact: true })).toBeInViewport();
  // Keep the queue's room when the Now bar cannot confirm it.
  await patch(gallery, { currentArea: null });
  await expect(queue(gallery).getByRole("listitem")).toContainText("Office");
});

test("the queue stays on Home while the live block's chunk loads and after it fails", async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/map_studio_v4/chunks/home-clean-history-*.js", async (route) => {
    await held;
    await route.abort();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialPlanCatalog: { rooms: [{ room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }], plans: [], selected_plan: null },
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  const list = panel.getByRole("list", { name: "This clean" });
  // Loading: the queue stands alone.
  await expect(list).toContainText("Kitchen");
  release();
  // Failed: the chunk's retry shows beside the queue, which still takes changes.
  const home = panel.getByRole("region", { name: "Home", exact: true });
  await expect(home.getByRole("alert")).toContainText("The cleaning tools didn't load.");
  await expect(home.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(list).toContainText("Kitchen");
  await openQueueChanges(panel, "Kitchen");
  await expect(panel.getByRole("button", { name: "Stop cleaning", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a held Clean bar with no clean to show keeps its reason", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=ready");
  const chooseRooms = gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: "Choose rooms", exact: true });
  const reason = gallery.locator("#home-reason");
  const settling = (pending) => gallery.evaluate((element, stopSettlePending) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry: { ...state.resources.entry, stopSettlePending } } });
  }, pending);
  // A stop still settling from elsewhere, with the robot docked: busy, but nothing under way.
  await settling(true);
  await expect(chooseRooms).toHaveAttribute("aria-disabled", "true");
  await expect(reason).toHaveText("Waiting for the robot to finish what it's doing.");
  await expect(chooseRooms).toHaveAccessibleDescription(/Waiting for the robot to finish what it's doing\./u);
  // A pause whose run already ended has no clean under way either.
  await settling(false);
  await patch(gallery, { activity: "paused", heldRunId: "ended-run",
    lastRun: { runId: "ended-run", outcome: "partial", completedRoomCount: 1, roomCount: 3 } });
  await expect(chooseRooms).toHaveAttribute("aria-disabled", "true");
  await expect(reason).toHaveText("Waiting for the robot to finish what it's doing.");
});
