import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

// Ride along keeps the live robot centered while the viewer changes the angle.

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
  // A moving robot keeps sending samples while the user reaches for Ride along.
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

test("Ride along lets the browser rest when the robot stops turning", async ({ page }) => {
  const { following } = await openFollowing(page);
  const rested = await page.evaluate(async () => {
    const native = window.requestAnimationFrame;
    let requested = 0;
    window.requestAnimationFrame = (callback) => { requested += 1; return native.call(window, callback); };
    try {
      // Let any interpolation finish. The compass must not poll a still camera.
      for (let frame = 0, quiet = 0; frame < 180; frame += 1) {
        const before = requested;
        await new Promise((resolve) => native.call(window, resolve));
        quiet = requested === before ? quiet + 1 : 0;
        if (quiet === 8) return true;
      }
      return false;
    } finally {
      window.requestAnimationFrame = native;
    }
  });
  expect(rested).toBe(true);
  expect(await following()).toBe(true);
});

test("Map options stays under a press when Ride along appears", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.exactPose)).toBe(true);
  const followButton = panel.locator("matic-map-canvas-v4 [data-follow-map]");
  await expect(followButton).toHaveCount(0);
  const options = panel.getByRole("button", { name: "Map options", exact: true });
  const before = await options.boundingBox();
  // The robot starts moving between the press and the release.
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.evaluate(() => {
    const fixture = window.__panelFixture;
    const pose = document.querySelector(fixture.panelTag).getWorkspaceSnapshot().resources.pose.value;
    const [x, y] = pose.position;
    const observed = Math.floor(Date.now() / 1000) + 5;
    fixture.pushPose([x + 0.1, y], { observed_at: observed, heading: pose.heading });
    fixture.pushPose([x + 0.2, y], { observed_at: observed + 1, heading: pose.heading });
  });
  await expect(followButton).toBeVisible();
  expect(await options.boundingBox()).toEqual(before);
  await page.mouse.up();
  await expect(panel.getByRole("group", { name: "View", exact: true })).toBeVisible();
});

test("Ride along stays centered during a drag", async ({ page }) => {
  const { following, x, y } = await openFollowing(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(following).toBe(true);
});

test("wheel and arrow keys adjust Ride along without leaving it", async ({ page }) => {
  const wheel = await openFollowing(page);
  await page.mouse.move(wheel.x, wheel.y);
  await page.mouse.wheel(40, 30);
  await expect.poll(wheel.following).toBe(true);

  await page.reload();
  const keys = await openFollowing(page);
  await page.mouse.click(keys.x, keys.y);
  expect(await keys.following()).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(keys.following).toBe(true);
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

for (const link of ["Home Assistant", "robot"]) {
  test(`packaged Ride along pauses through a ${link} disconnect and resumes on a verified map`, async ({ page }) => {
    const { panelTag } = await installPanelFixture(page, {
      moduleSource: "packaged",
      posePosition: null,
      liveManifest: true,

      initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(panelTag);
    const state = () => panel.evaluate(el => {
      const s = el.getWorkspaceSnapshot();
      return { follow: s.followMode, exactPose: s.map.exactPose, map: s.map.available };
    });
    const setOffline = offline => panel.evaluate((el, { link, offline }) => {
      const hass = el.hass;
      const id = "vacuum.synthetic";
      el.hass = link === "robot"
        ? { ...hass, states: { ...hass.states, [id]: { ...hass.states[id], state: offline ? "unavailable" : "cleaning" } } }
        : { ...hass, connected: !offline };
    }, { link, offline });
    const push = (x) => page.evaluate(x => window.__panelFixture.pushPose([x, 1], { heading: 1 }), x);
    const ride = panel.locator("[data-follow-map]");
    const ready = async () => {
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
      await expect.poll(() => page.evaluate(() => window.__panelFixture.openSubscriptions)).toBeGreaterThan(0);
    };
    await ready();
    await push(1);
    await expect(ride).toBeVisible();
    await ride.click();
    await expect.poll(state).toEqual({ follow: "ride", exactPose: true, map: true });

    await setOffline(true);
    await expect.poll(state).toEqual({ follow: "ride", exactPose: false, map: true });
    await expect(ride).toHaveAttribute("aria-pressed", "true");
    await push(2);
    expect(await state()).toEqual({ follow: "ride", exactPose: false, map: true });

    await setOffline(false);
    const waiting = panel.getByText("Waiting for the robot's position…");
    await expect(waiting).toBeVisible();
    await expect.poll(state).toEqual({ follow: "ride", exactPose: false, map: true });
    await ready();
    await push(3);
    await expect.poll(state).toEqual({ follow: "ride", exactPose: true, map: true });
    await expect(waiting).toHaveCount(0);

    await setOffline(true);
    await ride.click();
    await expect.poll(async () => (await state()).follow).toBe("off");
    await setOffline(false);
    await ready();
    await push(4);
    await expect.poll(state).toEqual({ follow: "off", exactPose: true, map: true });
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("packaged Ride along survives heading loss and exits without a position at narrow width", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const mode = () => panel.evaluate(el => el.getWorkspaceSnapshot().followMode);
  const follow = panel.locator("[data-follow-map]");
  const push = heading => page.evaluate(h => window.__panelFixture.pushPose([2,1],{heading:h}),heading);
  await expect(follow).toHaveAccessibleName("Ride along");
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

test("packaged Ride along orbits a centered robot with one finger @mobile", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag), map = panel.locator("matic-map-canvas-v4");
  const ride = map.getByRole("button",{name:"Ride along",exact:true});
  const camera = () => map.evaluate(el=>el.rendererController.camera);
  await expect(ride).toBeVisible();
  await expect(ride).toBeInViewport({ratio:0.98});
  expect(await ride.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true);
  await page.evaluate(()=>window.__panelFixture.pushPose([1,1],{heading:0}));
  await ride.click();
  await expect.poll(async () => (await camera()).pitch).toBeCloseTo(1.04);
  const before = await camera();
  await map.locator(".map-root").evaluate(root => {
    const box = root.getBoundingClientRect();
    // Synthetic pointer IDs have no browser-owned capture session.
    root.setPointerCapture = root.releasePointerCapture = () => {};
    for (const [type,dx,dy] of [["pointerdown",0,0],["pointermove",60,30],["pointerup",60,30]]) {
      root.dispatchEvent(new PointerEvent(type,{bubbles:true,composed:true,pointerId:7,pointerType:"touch",
        isPrimary:true,buttons:type==="pointerup"?0:1,clientX:box.x+box.width/2+dx,clientY:box.y+box.height/2+dy}));
    }
  });
  await expect(ride).toHaveAttribute("aria-pressed","true");
  const after = await camera();
  expect(after.yaw).toBeCloseTo(before.yaw+0.27,3);
  expect(after.pitch).toBeCloseTo(before.pitch-0.12,3);
  expect(after.targetX).toBeCloseTo(before.targetX,4);
  expect(after.targetZ).toBeCloseTo(before.targetZ,4);
  await page.evaluate(()=>window.__panelFixture.pushPose([1,1],{heading:null}));
  await expect.poll(()=>panel.evaluate(el=>el.getWorkspaceSnapshot().followMode)).toBe("follow");
  expect((await camera()).pitch).toBeCloseTo(after.pitch);
  await page.evaluate(()=>window.__panelFixture.pushPose([1,1],{heading:0.4}));
  await expect.poll(async () => (await camera()).yaw).toBeCloseTo(after.yaw+0.4,3);
  await ride.click();
  await expect(ride).toHaveAttribute("aria-pressed","false");
});

test("Ride along waits for the same verified frame after the catalog temporarily loses it", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    posePosition: null,
    liveManifest: true,
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const ride = panel.locator("[data-follow-map]");
  const observe = () => panel.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    return { follow: s.followMode, exact: s.map.exactPose, readOnly: s.floor.readOnly };
  });
  const recheck = changes => panel.evaluate(async (el, changes) => {
    const { entries } = await (await el.hass.fetchWithAuth("/api/matic_robot/slam_entries")).json();
    window.__panelFixture.setCatalogEntries(entries.map(entry => ({ ...entry, ...changes })));
    el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-action", {
      detail: { id: "recheck-status" }, bubbles: true, composed: true,
    }));
  }, changes);
  const push = x => page.evaluate(x => window.__panelFixture.pushPose([x, 1], { heading: 1 }), x);
  const ready = () => expect.poll(() => page.evaluate(() => window.__panelFixture.openSubscriptions)).toBeGreaterThan(0);
  await ready();
  await push(1);
  await ride.click();
  await expect.poll(observe).toEqual({ follow: "ride", exact: true, readOnly: false });

  const session = await panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry.mapSessionKey);
  await recheck({ map_floor_coherent: false, map_session_verified: false, map_session_key: null });
  await expect.poll(observe).toEqual({ follow: "ride", exact: false, readOnly: true });
  await push(2);
  expect((await observe()).exact).toBe(false);

  await recheck({ map_floor_coherent: true, map_session_verified: true, map_session_key: session });
  await ready();
  await expect.poll(async () => (await observe()).readOnly).toBe(false);
  await push(3);
  await expect.poll(observe).toEqual({ follow: "ride", exact: true, readOnly: false });

  await recheck({ map_session_key: "c".repeat(64) });
  await expect.poll(async () => (await observe()).follow).toBe("off");
});

test("leaving Ride along returns to the view it was pressed in, though its code loaded after a change of view", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let load;
  const wanted = new Promise((resolve) => { load = resolve; });
  await page.route("**/chunks/camera-follow-*.js", async (route) => { await wanted; await route.continue(); });
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const map = page.locator(panelTag).locator("matic-map-canvas-v4");
  const flat = () => map.evaluate((element) => element.rendererController.camera.orthographic);
  const select = async (name) => {
    await map.getByRole("button", { name: "Map options", exact: true }).click();
    await map.getByRole("button", { name, exact: true }).click();
  };
  await select("2D rooms");
  await expect.poll(flat).toBe(true);
  await page.evaluate(() => window.__panelFixture.pushPose([1, 1], { heading: 0 }));
  const follow = map.locator("[data-follow-map]");
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await select("3D");
  await expect.poll(flat).toBe(false);

  const before = await map.evaluate((element) => element.rendererController.camera.targetX);
  load();
  // The map moves to the robot once the code is there.
  await expect.poll(() => map.evaluate((element) => element.rendererController.camera.targetX)).not.toBe(before);
  await follow.click();

  await expect.poll(flat).toBe(true);
});
