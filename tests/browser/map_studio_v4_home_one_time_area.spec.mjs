import { expect, test } from "@playwright/test";

import { readFileSync } from "node:fs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const WIRE = JSON.parse(readFileSync(new URL("./fixtures/backend_wire.json", import.meta.url), "utf8"));
const FLOOR_TOKEN = "f".repeat(64);

const homeTab = (shell, phone) => phone
  ? shell.getByRole("navigation", { name: "Spaces" }).getByRole("button", { name: "Home", exact: true })
  : shell.getByRole("tablist", { name: "Spaces" }).getByRole("tab", { name: "Home", exact: true });
async function mountPanel(page, viewport, { holdAreas = false } = {}) {
  await page.setViewportSize(viewport);
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialAreasCatalog: {
      ...WIRE.areas,
      scene_url: "/api/matic_robot/slam_scene/synthetic",
      floor_token: FLOOR_TOKEN,
    },
    scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
    sceneRooms: [
      { id: WIRE.areas.rooms[0].room_id, name: WIRE.areas.rooms[0].name, center: [25, 40],
        boundary: [[0, 0], [50, 0], [50, 80], [0, 80]] },
      { id: WIRE.areas.rooms[1].room_id, name: WIRE.areas.rooms[1].name, center: [75, 40],
        boundary: [[50, 0], [100, 0], [100, 80], [50, 80]] },
    ],
  });
  // Opening a drawing starts its own read, so hold every read the test can make.
  if (holdAreas) await page.evaluate(() => { for (let read = 0; read < 9; read += 1) window.__panelFixture.deferNextAreasRead(); });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, panelTag);
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(async () => panel.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    return state.resources.scene.status === "ready" && state.map.exactPose;
  })).toBe(true);
  return panel;
}

async function drawPaintedArea(page, panel) {
  const shell = panel.locator("matic-map-shell-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status))
    .toBe("ready");
  await shell.getByRole("button", { name: "Paint", exact: true }).click();
  const map = shell.getByRole("region", { name: "Interactive map" });
  await map.focus();
  await expect(map).toBeFocused();
  await map.press("Enter");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().draw.circles.length))
    .toBeGreaterThan(0);
}

test("the drawing tool picked while saved areas load stays picked", async ({ page }) => {
  const panel = await mountPanel(page, { width: 1280, height: 800 }, { holdAreas: true });
  const shell = panel.locator("matic-map-shell-v4");
  const status = () => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status);
  const tool = (name) => shell.getByRole("button", { name, exact: true });
  await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
  await expect.poll(status).toBe("loading");
  await shell.evaluate((element) => element.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "open-workflow", workflow: "draw" }, bubbles: true, composed: true })));
  // The first tool is the one New area starts with, however fast the areas load.
  await expect(tool("Points")).toHaveAttribute("aria-pressed", "true");
  await tool("Paint").click();
  await page.evaluate(() => { while (window.__panelFixture.pendingAreasReadCount()) window.__panelFixture.releaseAreasRead(); });
  await expect.poll(status).toBe("ready");
  await expect(tool("Paint")).toHaveAttribute("aria-pressed", "true");
});

test("a saved area read again keeps the tool picked for it", async ({ page }) => {
  const panel = await mountPanel(page, { width: 1280, height: 800 });
  const [saved] = WIRE.areas.areas;
  const shell = panel.locator("matic-map-shell-v4");
  const snapshot = () => panel.evaluate((element) => {
    const { areaDraft, draw, resources } = element.getWorkspaceSnapshot();
    return { id: areaDraft.id, tool: draw.tool, status: resources.areas.status };
  });
  const intent = (detail) => shell.evaluate((element, value) => element.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail: value, bubbles: true, composed: true })), detail);
  await expect.poll(async () => (await snapshot()).status).toBe("ready");
  await intent({ type: "open-workflow", workflow: "draw" });
  await intent({ type: "select-area", areaId: saved.id });
  await expect.poll(async () => (await snapshot()).id).toBe(saved.id);
  await shell.getByRole("button", { name: "Erase", exact: true }).click();
  await page.evaluate(() => { window.__panelFixture.deferNextAreasRead(); window.__panelFixture.announce("areas"); });
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingAreasReadCount())).toBe(1);
  await page.evaluate(() => window.__panelFixture.releaseAreasRead());
  await expect.poll(snapshot).toEqual({ id: saved.id, tool: "erase", status: "ready" });
});

for (const [label, viewport] of [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 800 }],
]) {
  test(`Home opens a one-time area drawing and Cancel discards it (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const panel = await mountPanel(page, viewport);
    const shell = panel.locator("matic-map-shell-v4");
    const cleanArea = shell.getByRole("button", { name: "Clean an area", exact: true });
    await expect(cleanArea).toBeVisible();
    await cleanArea.click();
    await shell.getByRole("button", { name: "New area", exact: true }).click();
    await expect(shell.getByRole("heading", { level: 2, name: "Draw an area", exact: true })).toBeVisible();
    await expect.poll(async () => panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, origin: state.areaOrigin, areaId: state.areaDraft.id };
    })).toEqual({ workflow: "draw", origin: "home", areaId: null });

    await drawPaintedArea(page, panel);
    const requestsBeforeCancel = await page.evaluate(() => ({
      reviews: window.__panelFixture.areaRequests.filter(({ method }) => method === "REVIEW").length,
      saves: window.__panelFixture.areaRequests.filter(({ method }) => method === "POST").length,
      services: window.__panelFixture.serviceCalls.length,
    }));
    expect(requestsBeforeCancel).toEqual({ reviews: 0, saves: 0, services: 0 });

    await shell.getByRole("button", { name: /^Back to / }).click();
    const discard = shell.getByRole("dialog").getByRole("button", { name: "Discard", exact: true });
    await discard.click();
    // The drawing was opened from the saved areas, so it goes back to them, then Home.
    await expect(shell.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
    await shell.getByRole("button", { name: /^Back to / }).click();
    await expect(cleanArea).toBeVisible();
    await expect.poll(async () => panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, areaId: state.areaDraft.id,
        points: state.draw.outline?.points.length ?? 0, circles: state.draw.circles.length };
    })).toEqual({ workflow: "none", areaId: null, points: 0, circles: 0 });
    expect(await page.evaluate(() => window.__panelFixture.areaRequests.filter(({ method }) => method === "POST"))).toEqual([]);
  });

  test(`Home can clean one drawn area once without saving it (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const panel = await mountPanel(page, viewport);
    const shell = panel.locator("matic-map-shell-v4");
    await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
    await shell.getByRole("button", { name: "New area", exact: true }).click();
    await drawPaintedArea(page, panel);
    await shell.locator(".action-bar").getByRole("button", { name: "Review", exact: true }).click();
    await expect(shell.getByRole("heading", { level: 2, name: "Review area", exact: true })).toBeVisible();
    // Back is one step: to the drawing, which is kept.
    await shell.getByRole("button", { name: "Back to Draw an area", exact: true }).click();
    await expect.poll(() => panel.evaluate((element) => {
      const { workflow, draw } = element.getWorkspaceSnapshot();
      return { workflow, kept: draw.circles.length > 0 };
    })).toEqual({ workflow: "draw", kept: true });
    // Escape and browser Back take the same step, without asking.
    for (const back of [() => page.keyboard.press("Escape"), () => page.goBack()]) {
      await shell.locator(".action-bar").getByRole("button", { name: "Review", exact: true }).click();
      await expect(shell.getByRole("heading", { level: 2, name: "Review area", exact: true })).toBeVisible();
      await back();
      await expect(shell.getByRole("heading", { level: 2, name: "Draw an area", exact: true })).toBeVisible();
      await expect(shell.getByRole("dialog")).toHaveCount(0);
    }
    await shell.locator(".action-bar").getByRole("button", { name: "Review", exact: true }).click();
    await expect(shell.getByRole("button", { name: "Clean once", exact: true })).toBeVisible();
    // Saving is offered too, as the quiet second choice.
    await expect(shell.getByRole("button", { name: "Save area", exact: true })).not.toHaveClass(/ms-btn--primary/);
    if (label === "phone") {
      await expect(homeTab(shell, true)).toHaveAttribute("aria-current", "page");
    } else {
      await expect(homeTab(shell, false)).toHaveAttribute("aria-selected", "true");
    }
    await page.evaluate(() => window.__panelFixture.deferNextService());
    const cleanOnce = shell.getByRole("button", { name: "Clean once", exact: true });
    await cleanOnce.evaluate((button) => { button.click(); button.click(); });
    await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls
      .filter(({ service }) => service === "clean_room_sequence").length)).toBe(1);

    const whilePending = await page.evaluate(() => ({
      previews: window.__panelFixture.roomPreviews,
      reviewRequests: window.__panelFixture.areaRequests.filter(({ method }) => method === "REVIEW"),
      savedWrites: window.__panelFixture.areaRequests.filter(({ method }) => method === "POST"),
      sequenceCalls: window.__panelFixture.serviceCalls.filter(({ service }) => service === "clean_room_sequence"),
    }));
    expect(whilePending.previews).toHaveLength(1);
    expect(whilePending.reviewRequests).toHaveLength(1);
    expect(whilePending.reviewRequests[0].body.floor_token).toBe(FLOOR_TOKEN);
    expect(whilePending.reviewRequests[0].body.circles.length).toBeGreaterThan(0);
    expect(whilePending.savedWrites).toEqual([]);
    expect(whilePending.sequenceCalls).toHaveLength(1);
    expect(whilePending.sequenceCalls[0].data.entries).toHaveLength(1);
    expect(whilePending.sequenceCalls[0].data.entries[0]).toMatchObject({
      area_ref: "r".repeat(43),
      name: "One-time area",
    });
    expect(whilePending.sequenceCalls[0].data.preview_token).toBe("b".repeat(64));

    await page.evaluate(() => window.__panelFixture.releaseService());
    await expect.poll(async () => panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, command: state.command, areaId: state.areaDraft.id,
        floorToken: state.areaDraftFloorToken, points: state.draw.outline?.points.length ?? 0,
        circles: state.draw.circles.length };
    })).toEqual({ workflow: "none", command: "starting", areaId: null,
      floorToken: null, points: 0, circles: 0 });
    await panel.evaluate(element => {
      const hass = element.hass, robot = hass.states["vacuum.synthetic"];
      element.hass = { ...hass, states: { ...hass.states, "vacuum.synthetic": { ...robot, state: "cleaning", last_reported: new Date().toISOString() } } };
    });
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().command)).toBe("idle");
    expect(await page.evaluate(() => window.__panelFixture.areaRequests.filter(({ method }) => method === "POST"))).toEqual([]);
  });

  test(`a floor change invalidates the open one-time draft (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const panel = await mountPanel(page, viewport);
    const shell = panel.locator("matic-map-shell-v4");
    await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
    await shell.getByRole("button", { name: "New area", exact: true }).click();
    await drawPaintedArea(page, panel);
    await shell.locator(".action-bar").getByRole("button", { name: "Review", exact: true }).click();

    const changedFloor = "e".repeat(64);
    await page.evaluate((floorToken) => {
      window.__panelFixture.setAreasCatalog({ ...window.__panelFixture.getAreasCatalog(), floor_token: floorToken });
      window.__panelFixture.announce("areas");
    }, changedFloor);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.value?.floorToken))
      .toBe(changedFloor);
    const staleState = await panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, token: state.areaDraftFloorToken,
        points: state.draw.outline?.points.length ?? 0, circles: state.draw.circles.length };
    });
    expect(staleState.workflow).toBe("areaReview");
    expect(staleState.token).not.toBe(changedFloor);
    await expect(shell.getByRole("button", { name: "Clean once", exact: true })).toBeDisabled();
    await expect(shell.getByRole("button", { name: "Save area", exact: true })).toBeDisabled();
    expect(await page.evaluate(() => ({
      reviews: window.__panelFixture.areaRequests.filter(({ method }) => method === "REVIEW").length,
      saves: window.__panelFixture.areaRequests.filter(({ method }) => method === "POST").length,
      services: window.__panelFixture.serviceCalls.length,
    }))).toEqual({ reviews: 0, saves: 0, services: 0 });

    await shell.getByRole("button", { name: "Redraw", exact: true }).click();
    await expect.poll(() => panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, floorToken: state.areaDraftFloorToken,
        points: state.draw.outline?.points.length ?? 0, circles: state.draw.circles.length };
    })).toEqual({ workflow: "draw", floorToken: null, points: 0, circles: 0 });
  });

  test(`a rejected final command preserves the reviewed drawing and explains the failure (${label})${label === "phone" ? " @mobile" : ""}`, async ({ page }) => {
    const panel = await mountPanel(page, viewport);
    const shell = panel.locator("matic-map-shell-v4");
    await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
    await shell.getByRole("button", { name: "New area", exact: true }).click();
    await drawPaintedArea(page, panel);
    await shell.locator(".action-bar").getByRole("button", { name: "Review", exact: true }).click();
    await page.evaluate(() => window.__panelFixture.failNextService("clean_room_sequence"));
    await shell.getByRole("button", { name: "Clean once", exact: true }).click();

    await expect.poll(async () => panel.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      return { workflow: state.workflow, command: state.command,
        circles: state.draw.circles.length, floorToken: state.areaDraftFloorToken,
        tone: state.notice?.tone ?? null };
    })).toEqual({ workflow: "areaReview", command: "failed", circles: 1, floorToken: FLOOR_TOKEN, tone: "error" });
    await expect(shell.locator(".now-bar").first()).toContainText("Checking the robot");
    await expect(shell.getByText("Waiting for the robot to answer.").first()).toBeVisible();
    const activity = await page.evaluate(() => ({
      reviews: window.__panelFixture.areaRequests.filter(({ method }) => method === "REVIEW"),
      previews: window.__panelFixture.roomPreviews,
      saves: window.__panelFixture.areaRequests.filter(({ method }) => method === "POST"),
      commands: window.__panelFixture.serviceCalls.filter(({ service }) => service === "clean_room_sequence"),
    }));
    expect(activity.reviews).toHaveLength(1);
    expect(activity.previews).toHaveLength(1);
    expect(activity.saves).toEqual([]);
    expect(activity.commands).toHaveLength(1);
  });
}

test("narrow Review after Redraw keeps the heading above the scrolling area summary", async ({page}) => {
  const panel = await mountPanel(page, {width: 360, height: 640});
  await panel.getByRole("button", {name:"Clean an area",exact:true}).click();
  await panel.getByRole("button", {name:"New area",exact:true}).click();
  await drawPaintedArea(page,panel);
  const review = panel.locator(".action-bar").getByRole("button",{name:"Review",exact:true});
  await review.click();
  const body = panel.locator(".sheet-body");
  const mode = body.getByRole("combobox",{name:"Cleaning mode"});
  await mode.selectOption("mop");
  await body.evaluate(el => el.scrollTop = el.scrollHeight);
  await panel.getByRole("button",{name:"Redraw",exact:true}).click();
  await panel.getByRole("button",{name:"Undo",exact:true}).click();
  await panel.getByRole("button",{name:"Redo",exact:true}).click();
  await review.click();
  await expect(mode).toHaveValue("mop");
  await expect(panel.getByRole("heading",{name:"Review area"})).toBeVisible();
  for (const offset of [0, 12, 30, 80, 400]) {
    const geometry = await body.evaluate(async (el,y) => {
      el.scrollTop = y;
      await new Promise(requestAnimationFrame);
      const heading = el.getRootNode().querySelector(".panel-heading h2").getBoundingClientRect();
      return [heading.bottom, el.getBoundingClientRect().top, el.scrollTop];
    },offset);
    expect(geometry[0]).toBeLessThanOrEqual(geometry[1]+1);
  }
});

test("the second half of a double press on Review never starts the clean", async ({ page }) => {
  const panel = await mountPanel(page, { width: 1280, height: 800 });
  const shell = panel.locator("matic-map-shell-v4");
  await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
  await shell.getByRole("button", { name: "New area", exact: true }).click();
  await drawPaintedArea(page, panel);
  const bar = shell.locator(".action-bar");
  const once = bar.getByRole("button", { name: "Clean once", exact: true });
  await bar.getByRole("button", { name: "Review", exact: true }).dblclick({ delay: 40 });
  await expect(once).toBeVisible();
  await page.waitForTimeout(300);
  await expect(once).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  // A press of its own still starts it.
  await once.click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
});

test("Clean once keeps an unsaved area that was drawn from Plans", async ({ page }) => {
  const panel = await mountPanel(page, { width: 1280, height: 800 });
  const shell = panel.locator("matic-map-shell-v4");
  await shell.getByRole("tab", { name: "Plans", exact: true }).click();
  await shell.getByRole("button", { name: /^Custom areas/ }).click();
  await shell.getByRole("button", { name: "New area", exact: true }).click();
  await drawPaintedArea(page, panel);
  const bar = shell.locator(".action-bar");
  await bar.getByRole("button", { name: /^(Review|Name and save)/ }).click();
  const name = shell.getByRole("textbox", { name: "Area name" });
  await name.fill("Under the table");
  await bar.getByRole("button", { name: "Clean once", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().command)).toBe("starting");
  await expect(name).toHaveValue("Under the table");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().draw.circles.length)).toBeGreaterThan(0);
});

test("a double tap on Review never starts the clean @mobile", async ({ page }) => {
  const panel = await mountPanel(page, { width: 390, height: 844 });
  const shell = panel.locator("matic-map-shell-v4");
  await shell.getByRole("button", { name: "Clean an area", exact: true }).tap();
  await shell.getByRole("button", { name: "New area", exact: true }).click();
  await drawPaintedArea(page, panel);
  const bar = shell.locator(".action-bar");
  const { x, y, width, height } = await bar.getByRole("button", { name: "Review", exact: true }).boundingBox();
  const at = [x + width / 2, y + height / 2];
  await page.touchscreen.tap(...at);
  await page.waitForTimeout(100);
  await page.touchscreen.tap(...at);
  const once = bar.getByRole("button", { name: "Clean once", exact: true });
  await expect(once).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  await once.tap();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
});

test("a tap stays with its button when a saved area loads under the finger @mobile", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can hold a touch down.");
  const panel = await mountPanel(page, { width: 390, height: 844 }, { holdAreas: true });
  const shell = panel.locator("matic-map-shell-v4");
  const clean = shell.getByRole("button", { name: "Clean an area", exact: true });
  const { x, y, width, height } = await clean.boundingBox();
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
  await page.evaluate(() => { while (window.__panelFixture.pendingAreasReadCount()) window.__panelFixture.releaseAreasRead(); });
  await expect.poll(async () => (await clean.boundingBox()).y).not.toBe(y);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(shell.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
});

for (const [label, off] of [["just off", 6], ["far off", 200]]) test(`sliding a pen ${label} Clean once cancels it`, async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can press with a pen.");
  const panel = await mountPanel(page, { width: 1280, height: 800 });
  const shell = panel.locator("matic-map-shell-v4");
  await shell.getByRole("button", { name: "Clean an area", exact: true }).click();
  await shell.getByRole("button", { name: "New area", exact: true }).click();
  await drawPaintedArea(page, panel);
  const bar = shell.locator(".action-bar");
  await bar.getByRole("button", { name: "Review", exact: true }).click();
  const { x, y, width, height } = await bar.getByRole("button", { name: "Clean once", exact: true }).boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pen = (type, py, button = "left") => cdp.send("Input.dispatchMouseEvent",
    { type, x: x + width / 2, y: py, button, buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen" });
  await page.waitForTimeout(600);
  await pen("mousePressed", y + 5);
  await pen("mouseMoved", y - off, "none");
  await pen("mouseReleased", y - off);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  // Lifted on the button, the pen presses it.
  await pen("mousePressed", y + height / 2);
  await pen("mouseReleased", y + height / 2);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
});

test("a quick second tap after that lands on nothing that opened @mobile", async ({ page }) => {
  const panel = await mountPanel(page, { width: 390, height: 844 });
  const shell = panel.locator("matic-map-shell-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
  await expect(shell.getByRole("button", { name: "Clean an area", exact: true })).toBeVisible();
  const taps = await shell.evaluate(async (element) => {
    const area = [...element.shadowRoot.querySelectorAll("button")].find((button) => button.textContent.trim() === "Clean an area");
    const { left, top } = area.getBoundingClientRect();
    const at = { clientX: left + 20, clientY: top + 20, bubbles: true, composed: true, cancelable: true };
    const tap = (down, up) => {
      down.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "touch", isPrimary: true }));
      up.dispatchEvent(new MouseEvent("click", { ...at, detail: 1 }));
    };
    // The first tap ends over another button, so it goes back to its own.
    tap(area, element.shadowRoot.querySelector(".workspace-toggle"));
    let opened;
    while (!(opened = element.shadowRoot.querySelector(".panel-back"))) await new Promise(requestAnimationFrame);
    let pressed = false;
    opened.addEventListener("click", () => { pressed = true; });
    tap(opened, opened);
    return { opened: !!opened, pressed };
  });
  expect(taps).toEqual({ opened: true, pressed: false });
});

for (const [press, pointerType, dy] of [["finger that drifts off the edge of", "touch", -6], ["pen that lifts inside", "pen", 6]]) test(`a ${press} a button that moved still presses it @mobile`, async ({ page }) => {
  const panel = await mountPanel(page, { width: 390, height: 844 });
  const shell = panel.locator("matic-map-shell-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
  const area = shell.getByRole("button", { name: "Clean an area", exact: true });
  // Measured as it is pressed: the button still moves once the areas have loaded.
  const { x, y } = await area.evaluate((button, pointer) => {
    button.dispatchEvent(new PointerEvent("pointerdown", { pointerType: pointer, isPrimary: true, bubbles: true, composed: true }));
    return button.getBoundingClientRect().toJSON();
  }, pointerType);
  // The button moved, so the press ends over another one, near where its own edge was.
  await shell.getByRole("button", { name: "Full map", exact: true }).dispatchEvent("click", { clientX: x + 20, clientY: y + dy,
    detail: 1, bubbles: true, composed: true, cancelable: true });
  await expect(shell.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
});

test("a second finger on another button does not take over the tap @mobile", async ({ page }) => {
  const panel = await mountPanel(page, { width: 390, height: 844 });
  const shell = panel.locator("matic-map-shell-v4");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
  const area = shell.getByRole("button", { name: "Clean an area", exact: true });
  const other = shell.getByRole("button", { name: "Full map", exact: true });
  const press = (button, isPrimary) => button.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary, bubbles: true, composed: true });
  await press(area, true);
  await press(other, false);
  // Lifted over the other button, where a guard that took the second finger would send the click.
  const box = await other.boundingBox();
  await area.dispatchEvent("click", { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2,
    detail: 1, bubbles: true, composed: true, cancelable: true });
  await expect(shell.getByRole("heading", { level: 2, name: "Clean an area", exact: true })).toBeVisible();
});
