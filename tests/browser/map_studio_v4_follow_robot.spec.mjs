import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// Follow the robot keeps the live robot centred until the user moves the map.

const openFollowing = async (page) => {
  const { panelTag } = await installPanelFixture(page);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const following = () => panel.evaluate((element) => element.getWorkspaceSnapshot().followMode !== "off");
  const followButton = panel.locator("matic-map-canvas-v4 [data-follow-map]");
  // The on-map button appears only while the robot's verified pose is moving.
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.exactPose)).toBe(true);
  await expect(followButton).toHaveCount(0);
  expect(await following()).toBe(false);
  // A moving robot keeps sending samples while the user reaches for Follow.
  const motion = await page.evaluateHandle(() => {
    const fixture = window.__panelFixture;
    const pose = document.querySelector(fixture.panelTag).getWorkspaceSnapshot().resources.pose.value;
    const [x, y] = pose.position;
    let observed = Math.floor(Date.now() / 1000) + 5;
    let step = 0;
    const move = () => {
      const offset = ++step % 2 ? 0.1 : 0.2;
      fixture.pushPose([x + offset, y], { observed_at: observed++, heading: pose.heading });
    };
    move();
    move();
    return setInterval(move, 1000);
  });
  try {
    await followButton.click();
  } finally {
    await motion.evaluate((timer) => clearInterval(timer));
    await motion.dispose();
  }
  await expect.poll(following).toBe(true);

  expect(await panel.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    return s.followMode === (s.view === "three" && Number.isFinite(s.resources.pose.value.heading) ? "ride" : "follow");
  })).toBe(true);
  const map = panel.locator("matic-map-shell-v4").locator(".map-root");
  const bounds = await map.boundingBox();
  return { following, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
};

test("Map details turns following on and a drag turns it off", async ({ page }) => {
  const { following, x, y } = await openFollowing(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(following).toBe(false);
});

test("the wheel and the arrow keys turn following off too", async ({ page }) => {
  const wheel = await openFollowing(page);
  await page.mouse.move(wheel.x, wheel.y);
  await page.mouse.wheel(40, 30);
  await expect.poll(wheel.following).toBe(false);

  await page.reload();
  const keys = await openFollowing(page);
  await page.mouse.click(keys.x, keys.y);
  expect(await keys.following()).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(keys.following).toBe(false);
});

test("Fit map turns following off", async ({ page }) => {
  const { following } = await openFollowing(page);
  const canvas = page.locator("matic-map-canvas-v4");
  await canvas.getByRole("button", { name: "Map options", exact: true }).click();
  await canvas.getByRole("button", { name: "Fit map", exact: true }).click();
  await expect.poll(following).toBe(false);
});

test("a gap in the robot's position pauses following until the position returns", async ({ page }) => {
  const { following } = await openFollowing(page);
  const waiting = page.locator("matic-map-canvas-v4").getByRole("status").filter({ hasText: "Waiting for the robot's position" });
  await page.evaluate(() => window.__panelFixture.pushPose(null));
  await expect.poll(() => page.evaluate(() =>
    document.querySelector(window.__panelFixture.panelTag).getWorkspaceSnapshot().map.exactPose)).toBe(false);
  expect(await following()).toBe(true);
  await expect(waiting).toBeVisible();

  await page.evaluate(() => window.__panelFixture.pushPose([2, 1]));
  await expect(waiting).toHaveCount(0);
  expect(await following()).toBe(true);
});

test("packaged Follow survives heading loss and exits without a position at narrow width", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const mode = () => panel.evaluate(el => el.getWorkspaceSnapshot().followMode);
  const follow = panel.locator("[data-follow-map]");
  const push = heading => page.evaluate(h => window.__panelFixture.pushPose([2,1],{heading:h}),heading);
  await expect(follow).toBeVisible();
  await push(1);
  await follow.click();
  await expect.poll(mode).toBe("ride");
  await push(null);
  await expect.poll(mode).toBe("follow");
  await push(0);
  await expect.poll(mode).toBe("ride");
  await page.evaluate(() => window.__panelFixture.pushPose(null));
  await expect(panel.getByText("Waiting for the robot's position…")).toBeVisible();
  await follow.click();
  await expect.poll(mode).toBe("off");
  await push(1);
  expect(await mode()).toBe("off");
});
