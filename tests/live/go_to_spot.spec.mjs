// A tapped spot, from the map through Home Assistant to the robot and back.
import { expect } from "@playwright/test";
import { fitMap, selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { test, workspaceState } from "./live_robot.mjs";

const userCommands = async (robot) =>
  (await robot.state()).commands.filter(({ channel }) => channel === "user_command").length;

const command = async (page) => {
  const { activity, currentArea, command, unconfirmedStart, notice } = await workspaceState(page);
  return { activity, currentArea, command, unconfirmedStart, notice };
};

async function tapMap(page, x, y) {
  const map = page.getByRole("region", { name: "Interactive map", exact: true });
  // The code that answers a tap loads after the map is drawn.
  await expect.poll(() => map.evaluate((region) => Boolean(region.getRootNode().host.rendererController.layers))).toBe(true);
  const at = await map.evaluate((region, point) => {
    const canvas = region.getRootNode().host;
    const { x, y } = canvas.rendererController.mapToScreen(point);
    const box = canvas.renderRoot.querySelector(".scene-canvas").getBoundingClientRect();
    return { x: box.left + x, y: box.top + y };
  }, { x, y });
  await page.mouse.click(at.x, at.y);
}

test("Go to this spot parks the robot where the map was tapped and leaves the panel free", async ({ page, robot }) => {
  test.setTimeout(120_000);
  // Home Assistant signs the page in with a redirect, so wait for the panel.
  await page.goto("/matic-map");
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state?.activity, scene: state?.resources.scene.status };
  }, { timeout: 30_000 }).toEqual({ activity: "docked", scene: "ready" });
  await selectMapView(page, "2D photo");
  await fitMap(page);

  const go = page.getByRole("button", { name: "Go to this spot", exact: true });
  // The second spot is in the room the robot already stands in, right after the first.
  for (const [x, y] of [[3.4, 1.1], [2.5, 0.4]]) {
    const sent = await userCommands(robot);
    await tapMap(page, x, y);
    // Home Assistant takes half a minute after it starts to call the map complete.
    await expect(go).toBeEnabled({ timeout: 60_000 });
    await robot.step("hold_drive");
    await go.click();

    // The robot reports the drive. That confirms the command, and nothing else can start.
    await expect.poll(() => command(page)).toMatchObject({
      activity: "returning", command: "idle", unconfirmedStart: false, notice: null,
    });
    await expect(go).toBeDisabled();
    expect(await userCommands(robot)).toBe(sent + 1);

    await robot.step("finish_drive");
    await expect.poll(() => command(page)).toEqual({
      activity: "idle", currentArea: "the Study", command: "idle", unconfirmedStart: false, notice: null,
    });
    await expect(go).toBeEnabled();
    const { position } = await robot.state();
    expect(Math.hypot(position[0] - x, position[1] - y)).toBeLessThan(0.05);
  }

  await page.getByRole("region", { name: "Robot status and action" })
    .getByRole("button", { name: "Send to dock", exact: true }).click();
  await expect.poll(async () => (await robot.state()).phase).toBe("returning");
  await robot.step("arrive_at_dock");
  await expect.poll(() => command(page)).toMatchObject({ activity: "docked", command: "idle", unconfirmedStart: false });
});

test("a page too slow to send a tap says so, stays free and sends the next one once", async ({ page, robot }) => {
  test.setTimeout(120_000);
  await page.goto("/matic-map");
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state?.activity, scene: state?.resources.scene.status };
  }, { timeout: 30_000 }).toEqual({ activity: "docked", scene: "ready" });
  await selectMapView(page, "2D photo");
  await fitMap(page);
  const sent = await userCommands(robot);
  await tapMap(page, 3.4, 1.1);
  const go = page.getByRole("button", { name: "Go to this spot", exact: true });
  await expect(go).toBeEnabled({ timeout: 60_000 });

  // Hold the browser's record of commands, as a page too busy to reach it does.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("matic.motion", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("claims");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const claims = open.result.transaction("claims", "readwrite").objectStore("claims");
      const hold = () => {
        if (window.releaseClaims) open.result.close();
        else claims.get("hold").onsuccess = hold;
      };
      hold();
      resolve();
    };
  }));
  await go.click();
  await expect.poll(() => command(page), { timeout: 10_000 }).toMatchObject({
    activity: "docked", command: "idle", notice: { key: "v4_notice_not_sent" },
  });
  await expect(page.locator("[data-notice-toast]")).toContainText("Command not sent. Try again.");
  expect((await command(page)).unconfirmedStart).toBeFalsy();
  await expect(go).toBeEnabled();
  expect(await userCommands(robot)).toBe(sent);

  await page.evaluate(() => { window.releaseClaims = true; });
  await robot.step("hold_drive");
  await go.click();
  await expect.poll(() => command(page)).toMatchObject({ activity: "returning", command: "idle", unconfirmedStart: false, notice: null });
  // Only the second tap reached the robot.
  expect(await userCommands(robot)).toBe(sent + 1);

  await robot.step("finish_drive");
  await expect.poll(() => command(page)).toMatchObject({ activity: "idle", command: "idle" });
  await page.getByRole("region", { name: "Robot status and action" })
    .getByRole("button", { name: "Send to dock", exact: true }).click();
  await expect.poll(async () => (await robot.state()).phase).toBe("returning");
  await robot.step("arrive_at_dock");
  await expect.poll(() => command(page)).toMatchObject({ activity: "docked", command: "idle" });
});
