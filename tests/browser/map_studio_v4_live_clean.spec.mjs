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

const liveClean = (root) => root.getByRole("region", { name: "This clean", exact: true });
const queue = (root) => root.getByRole("region", { name: "This clean's queue", exact: true });
const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
const facts = (root) => liveClean(root).locator("dl > div").evaluateAll((rows) =>
  rows.map((row) => [row.querySelector("dt").textContent.trim(), row.querySelector("dd").textContent.trim()]));
// The shell's own polite region, not the map's.
const politeText = (gallery) => gallery.evaluate((element) => {
  const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
  return [...shell.shadowRoot.querySelectorAll('[aria-live="polite"]')].map((region) => region.textContent.trim()).join("|");
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`a clean with progress replaces the Clean bar, under Pause and Stop, at ${viewport.width} px`, async ({ page }) => {
    const gallery = await stage(page, viewport, "steps=cleaning-progress");
    const block = liveClean(gallery);
    await expect(block).toBeVisible();
    await expect(gallery.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
    const meter = block.getByRole("progressbar", { name: "Run progress" });
    await expect(meter).toHaveAttribute("aria-valuenow", "55");
    await expect(meter).toHaveAttribute("aria-valuetext", "55%, About 44 min left");
    await expect(block).toContainText("55%");
    await expect(block).toContainText("About 44 min left");
    expect(await facts(gallery)).toEqual([["Cleaning phase", "Edges"], ["Rooms", "2 of 5 done"], ["Current room", "Office"]]);
    // The queue follows the progress and identifies its source, not a snapshot age.
    expect(await block.evaluate((element, other) => Boolean(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING),
      await queue(gallery).elementHandle())).toBe(true);
    await expect(queue(gallery).locator(".ms-meta").first()).toHaveText("Robot queue");
    await expect(queue(gallery).getByRole("listitem")).toHaveCount(3);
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

test("a clean with no progress report says so and keeps the run's rooms", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-no-progress");
  const block = liveClean(gallery);
  await expect(block).toContainText("The robot isn't reporting progress right now.");
  await expect(block.getByRole("progressbar")).toHaveCount(0);
  expect(await facts(gallery)).toEqual([["Rooms", "3 in this clean"], ["Current room", "Kitchen"]]);
  await expect(queue(gallery)).toContainText("Home Assistant can't confirm which rooms are next.");
  // A time left with no percent shows the time alone.
  await patch(gallery, { robotRun: { phase: null, percent: null, remainingSeconds: 600 } });
  await expect(block).toContainText("About 10 min left");
  await expect(block.getByRole("progressbar")).toHaveCount(0);
});

test("charging to resume shows the battery and that cleaning resumes once charged", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=recharging");
  const block = liveClean(gallery);
  const meter = block.getByRole("progressbar", { name: "Battery" });
  await expect(meter).toHaveAttribute("aria-valuenow", "18");
  await expect(block).toContainText("Cleaning resumes when the battery has charged enough.");
  await expect(block).not.toContainText(/min left/u);
  await patch(gallery, { batteryPercent: null });
  await expect(block.getByRole("progressbar")).toHaveCount(0);
  await expect(block).toContainText("Cleaning resumes when the battery has charged enough.");
});

test("only a new Now bar title is announced, never a progress tick", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=cleaning-progress");
  await expect(liveClean(gallery).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "55");
  const before = await politeText(gallery);
  for (const percent of [56, 57, 58]) {
    await patch(gallery, { robotRun: { phase: "edges", percent, remainingSeconds: (100 - percent) * 60 } });
    await expect(liveClean(gallery).getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(percent));
  }
  expect(await politeText(gallery)).toBe(before);
  await patch(gallery, { robotRun: { phase: "toekicks", percent: 59, remainingSeconds: 600 } });
  await expect.poll(() => politeText(gallery)).toBe("Cleaning toekicks");
  expect(await facts(gallery)).toContainEqual(["Cleaning phase", "Toekicks"]);
});

test("Change this clean is a button that opens its form, by keyboard too", async ({ page }) => {
  const gallery = await stage(page, { width: 1440, height: 900 }, "steps=cleaning-progress");
  const toggle = queue(gallery).getByRole("button", { name: "Change this clean", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(queue(gallery).getByRole("heading", { level: 4, name: "Change this clean" })).toBeVisible();
  await expect(queue(gallery).getByRole("combobox")).toHaveCount(0);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const form = gallery.getByRole("region", { name: "Change this clean", exact: true });
  await expect(form.getByRole("combobox", { name: "Room" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(form).toHaveCount(0);
  // A row's own Change button opens the form on that room, with focus in it.
  await queue(gallery).getByRole("button", { name: "Change Bedroom" }).press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(form.getByRole("combobox", { name: "Room" })).toBeFocused();
  await expect(form.getByRole("combobox", { name: "Room" }).locator("option:checked")).toHaveText("Bedroom");
});

test("the Now bar title stays clear of the sheet handle beside a long queue @mobile", async ({ page }) => {
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-live-queue");
  const title = nowBar(gallery).locator(".now-title");
  await expect(title).toHaveText("Cleaning");
  const handle = await gallery.locator(".sheet-handle").boundingBox();
  const box = await title.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(handle.y + handle.height);
  await expect(nowBar(gallery).getByRole("button", { name: "Finish after this room" })).toBeInViewport();
});

test("forced colors draw the meter and its fill in system colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const gallery = await stage(page, { width: 390, height: 844 }, "steps=cleaning-progress");
  const meter = liveClean(gallery).getByRole("progressbar");
  const probe = await page.evaluate(() => {
    const element = document.createElement("span");
    element.style.color = "Highlight";
    document.body.append(element);
    return getComputedStyle(element).color;
  });
  expect(await meter.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
  expect(await meter.locator("span").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(probe);
  // The fill keeps its share of the track.
  const [track, fill] = await Promise.all([meter.boundingBox(), meter.locator("span").boundingBox()]);
  expect(fill.width / track.width).toBeGreaterThan(0.5);
  expect(fill.width / track.width).toBeLessThan(0.6);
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
  const list = panel.getByRole("list", { name: "This clean's queue" });
  // Loading: the queue stands alone.
  await expect(list).toContainText("Kitchen");
  await expect(liveClean(panel)).toHaveCount(0);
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
  await expect(liveClean(gallery)).toHaveCount(0);
  await expect(reason).toHaveText("Waiting for the robot to finish what it's doing.");
  await expect(chooseRooms).toHaveAccessibleDescription(/Waiting for the robot to finish what it's doing\./u);
  // A pause whose run already ended has no clean under way either.
  await settling(false);
  await patch(gallery, { activity: "paused", heldRunId: "ended-run",
    lastRun: { runId: "ended-run", outcome: "partial", completedRoomCount: 1, roomCount: 3 } });
  await expect(liveClean(gallery)).toHaveCount(0);
  await expect(chooseRooms).toHaveAttribute("aria-disabled", "true");
  await expect(reason).toHaveText("Waiting for the robot to finish what it's doing.");
});
