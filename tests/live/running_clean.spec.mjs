// Changing a clean under way, and cleaning again.
import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { callWS, cleaningPanel, entity, openMaticMap, robotIs, runEnds, runIsUnderWay, statusBar, test } from "./live_robot.mjs";

const plan = async (robot) => (await robot.state()).plan;
const reload = (page, entry) => page.evaluate((entry) =>
  document.querySelector("home-assistant").hass.callApi("POST", `config/config_entries/entry/${entry}/reload`), entry);

test.beforeEach(() => test.setTimeout(180_000));

test("a room mapped in the Matic app joins the clean and is brought forward", async ({ page, robot }) => {
  const { entry_id: entry } = await robot.state();
  await openMaticMap(page);
  await robot.step("map_hall");
  try {
    // A page that read the map less than 10 seconds ago leaves it for the next opening.
    await expect(async () => {
      await openMaticMap(page);
      await expect.poll(async () => Object.values((await entity(page, "^vacuum\\.")).attributes.rooms ?? {}), { timeout: 12_000 }).toContain("Hall");
    }).toPass({ timeout: 60_000 });
    const panel = cleaningPanel(page);
    const cleanAll = panel.getByRole("button", { name: "Clean everything", exact: true });
    await expect(cleanAll).toBeEnabled({ timeout: 60_000 });
    await cleanAll.click();
    await robotIs(robot, "cleaning");
    expect(await plan(robot)).toEqual(["Kitchen", "Study", "Hall"]);

    await panel.getByRole("button", { name: "Change Hall", exact: true }).click({ timeout: 30_000 });
    await panel.getByRole("button", { name: "Clean next", exact: true }).click();
    await expect.poll(() => plan(robot), { timeout: 30_000 }).toEqual(["Kitchen", "Hall", "Study"]);
    await expect(page.locator("[data-notice-toast]").getByText("Hall is next.")).toBeVisible();
    await runIsUnderWay(page);
    for (let room = 0; room < 3; room++) await robot.step("finish_room");
    await robot.step("finish_session");
    await robot.step("arrive_at_dock");
    await runEnds(page, "completed");
  } finally {
    await robot.step("unmap_hall");
    await reload(page, entry);
  }
});

// One run each: Matic Map trusts the robot's state only 20 s after a start, longer than a simulated room takes.
for (const now of [false, true]) {
  test(`Smart Stop ${now ? "can be cut short with Stop now" : "finishes the room and docks"}`, async ({ page, robot }) => {
    await openMaticMap(page);
    const vacuum = (await entity(page, "^vacuum\\.")).id;
    const action = (service, data) => callWS(page, {
      type: "call_service", domain: "matic_robot", service, service_data: data, target: { entity_id: vacuum },
    });
    await action("save_plan", {
      name: "Finish what you start",
      rooms: ["Kitchen", "Study"].map((room) => ({ room, smart_stop: true, smart_stop_threshold: 0 })),
    });
    try {
      const bar = statusBar(page);
      await spaceTab(page, "Plans").click();
      await cleaningPanel(page).getByRole("button", { name: "Run Finish what you start", exact: true }).click();
      await robotIs(robot, "cleaning");
      const { current_area: room } = await robot.state();
      await expect(bar.getByText(`Cleaning ${room}`)).toBeVisible({ timeout: 30_000 });
      await runIsUnderWay(page);
      await bar.getByRole("button", { name: "Finish after this room", exact: true }).click({ timeout: 30_000 });
      await expect(bar.getByText(`Finishing ${room}`)).toBeVisible({ timeout: 30_000 });
      // The status names the intent. Wait for the robot's actual queue
      // before ending the visit or it can record a two-room partial clean.
      await expect.poll(() => plan(robot), { timeout: 30_000 }).toEqual([room]);
      expect((await robot.state()).phase).toBe("cleaning");
      if (now) await bar.getByRole("button", { name: "Stop now and dock", exact: true }).click({ timeout: 30_000 });
      else {
        await robot.step("finish_room");
        await robot.step("finish_session");
        expect((await robot.state()).last_finished_session).toMatchObject({ completed: true, rooms: [room] });
      }
      await robotIs(robot, "returning");
      await robot.step("arrive_at_dock");
      await expect(bar.getByText("Docked", { exact: true })).toBeVisible({ timeout: 40_000 });
      await expect.poll(async () => {
        const history = await entity(page, "^sensor\\..*_cleaning_history$");
        const { active_plan, native_reconciliation_pending, run } = history?.attributes ?? {};
        return [active_plan, native_reconciliation_pending, run?.completed_room_count];
      }, { timeout: 30_000 }).toEqual([null, false, now ? 0 : 1]);
    } finally {
      await action("delete_plan", { plan: "Finish what you start" });
    }
  });
}

test("the last clean runs again, and Activity shows its rooms and its trail", async ({ page, robot }) => {
  await openMaticMap(page);
  const panel = cleaningPanel(page);
  // The clean before was stopped too early to run again, so the button may offer the ones before it.
  await panel.getByRole("button", { name: /^(Repeat last clean|Recent cleans)/u }).click();
  await panel.getByRole("button", { name: /Run$/u }).first().click();
  await robotIs(robot, "cleaning");
  await expect(statusBar(page).getByText("Cleaning Kitchen")).toBeVisible({ timeout: 30_000 });
  expect(await plan(robot)).toEqual(["Kitchen", "Study"]);
  // Long enough on the floor for a trail.
  await page.waitForTimeout(5_000);
  for (let room = 0; room < 2; room++) await robot.step("finish_room");
  await robot.step("finish_session");
  await robot.step("arrive_at_dock");
  await expect(statusBar(page).getByText("Docked", { exact: true })).toBeVisible({ timeout: 40_000 });

  await openMaticMap(page, "#activity");
  const newest = panel.getByRole("region", { name: "Today" }).locator("[data-run]").first();
  // The robot lists a clean a moment after it docks; until then the one before it is on top.
  await expect(newest).not.toContainText("Finish what you start", { timeout: 30_000 });
  await newest.click();
  const clean = page.locator("matic-run-page-v4");
  await expect(clean.getByText("Finished", { exact: true })).toBeVisible();
  for (const room of ["Kitchen", "Study"]) await expect(clean.getByRole("term").filter({ hasText: room })).toBeVisible();
  // The page draws the trail by itself, ready to replay.
  await expect(clean.getByRole("button", { name: "Play trail", exact: true })).toBeEnabled();
  await expect(clean.getByRole("slider", { name: "Clean trail" })).toBeEnabled();
});

test("a link opens a plan, a clean, a room or a space", async ({ page }) => {
  await openMaticMap(page);
  const vacuum = await entity(page, "^vacuum\\.");
  const panel = cleaningPanel(page);
  const heading = (name) => panel.getByRole("heading", { name, exact: true });
  for (const [hash, name] of [["#plans", "Plans"], ["#photos", "Photos"], ["#activity", "Activity"], ["#home", "Home"]]) {
    await page.goto("about:blank");
    await openMaticMap(page, hash);
    await expect(heading(name)).toBeVisible();
    // The address drops the link, so a reload does not follow it again.
    await expect.poll(() => new URL(page.url()).hash).toBe("");
  }
  const [room] = Object.keys(vacuum.attributes.rooms);
  await page.goto("about:blank");
  await openMaticMap(page, `#room/${room}`);
  await expect(page.getByRole("region", { name: "Kitchen", exact: true })).toBeVisible({ timeout: 20_000 });
  await page.goto("about:blank");
  await openMaticMap(page, "#plans/a-plan-that-is-gone");
  await expect(heading("Plans")).toBeVisible();
});
