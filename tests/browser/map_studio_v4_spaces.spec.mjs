// The three spaces (docs/redesign/structure.md): Home, Plans and Activity,
// switched by tabs that keep each space's place. Phones get a tab bar at the
// bottom of the sheet at half and full; wide screens get a segmented tab list
// under the Now bar. Back, Escape, browser Back and a tab all ask once before
// a dirty draft is lost.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openSavedMaps } from "./map_studio_v4_space_nav.mjs";

const GALLERY = "matic-map-studio-gallery-v0-4-0";

// The walkthrough stage frame fills the viewport, as the panel does in HA.
async function stage(page, hash, viewport) {
  await page.setViewportSize(viewport);
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  return page.locator(GALLERY);
}

async function mountPanel(page, options) {
  const fixture = await installPanelFixture(page, options);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    window.__spacesPanel = window.__panelFixture.createPanel();
    document.body.append(window.__spacesPanel);
  });
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "none", scene: "ready" });
  return panel;
}

const snapshot = (page) => page.evaluate(() => {
  const { workflow, dialog, resources } = window.__spacesPanel.getWorkspaceSnapshot();
  return { workflow, dialog, scene: resources.scene.status };
});
const intent = (root, detail) => root.locator("matic-map-shell-v4").first().evaluate((shell, sent) => shell.dispatchEvent(
  new CustomEvent("matic-workspace-intent", { detail: sent, bubbles: true, composed: true })), detail);

// Wide: a tab list of role=tab; phone: a navigation of buttons.
const tabList = (root) => root.getByRole("tablist", { name: "Spaces" });
const tabBar = (root) => root.getByRole("navigation", { name: "Spaces" });
const tab = (root, name) => tabList(root).getByRole("tab", { name, exact: true }).or(tabBar(root).getByRole("button", { name, exact: true }));
const heading = (root, name) => root.getByRole("heading", { level: 2, name, exact: true });
const nowBar = (root) => root.getByRole("region", { name: "Robot status and action" });
// Your areas, from the Plans root.
const customAreas = async (root) => {
  await tab(root, "Plans").click();
  await root.getByRole("button", { name: /^Custom areas/ }).click();
  await expect(heading(root, "Your areas")).toBeVisible();
};

test("tabs keep each space's place", async ({ page }) => {
  const panel = await mountPanel(page);
  await expect(tab(panel, "Home")).toHaveAttribute("aria-selected", "true");
  await customAreas(panel);
  await expect(tab(panel, "Plans")).toHaveAttribute("aria-selected", "true");

  await tab(panel, "Activity").click();
  await expect(heading(panel, "Activity")).toBeVisible();
  await tab(panel, "Home").click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "none" });
  await tab(panel, "Plans").click();
  await expect(heading(panel, "Your areas")).toBeVisible();
  await expect(tab(panel, "Plans")).toHaveAttribute("aria-selected", "true");
  await expect(tab(panel, "Home")).toHaveAttribute("aria-selected", "false");

  // A tab adds no entry of its own: browser Back from the place a tab
  // restored goes to that space's parent, not to the tab pressed before.
  await page.evaluate(() => history.back());
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "plans" });
  // Back at a space's root has no panel layer left to close.
  await expect(panel.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.history.state?.maticMapLayer?.depth)).toBe(0);
});

test("Back is the parent's name and does what Escape does", async ({ page }) => {
  const panel = await mountPanel(page);
  await customAreas(panel);
  await panel.getByRole("button", { name: "New area" }).click();
  await expect(heading(panel, "Draw an area")).toBeVisible();
  const back = panel.getByRole("button", { name: "Back to Your areas", exact: true });
  await expect(back).toContainText("Your areas");
  await back.click();
  await expect(heading(panel, "Your areas")).toBeVisible();
  await panel.getByRole("button", { name: "Back to Plans", exact: true }).click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "plans" });
  await expect(panel.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
});

test.describe("a dirty draft asks once when switching tab, pressing Back, pressing Esc or using browser Back", () => {
  const dirtyDraw = async (page) => {
    const panel = await mountPanel(page);
    await customAreas(panel);
    await panel.getByRole("button", { name: "New area" }).click();
    await expect(heading(panel, "Draw an area")).toBeVisible();
    await intent(panel, { type: "patch-area-draft", patch: { name: "Hall" } });
    return panel;
  };
  const leaves = {
    tab: (page, panel) => tab(panel, "Home").click(),
    Back: (page, panel) => panel.getByRole("button", { name: "Back to Your areas", exact: true }).click(),
    Esc: (page) => page.keyboard.press("Escape"),
    "browser Back": (page) => page.evaluate(() => history.back()),
  };
  for (const [path, leave] of Object.entries(leaves)) {
    test(`${path} shows one Discard changes? and Keep editing returns to the draft`, async ({ page }) => {
      const panel = await dirtyDraw(page);
      await leave(page, panel);
      await expect(panel.locator("dialog.ms-modal")).toHaveCount(1);
      await expect(panel.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
      await panel.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(panel.locator("dialog.ms-modal")).toHaveCount(0);
      await expect(heading(panel, "Draw an area")).toBeVisible();
      // Keep editing hands focus back to the tab that asked.
      if (path === "tab") await expect(tab(panel, "Home")).toBeFocused();
      expect(await snapshot(page)).toMatchObject({ workflow: "draw", dialog: null });
      // A second try asks again, once.
      await leave(page, panel);
      await expect(panel.locator("dialog.ms-modal")).toHaveCount(1);
    });
  }

  test("Discard from a tab lands on the space the tab asked for", async ({ page }) => {
    const panel = await dirtyDraw(page);
    await tab(panel, "Activity").click();
    await panel.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "runs", dialog: null });
    await expect(tab(panel, "Activity")).toHaveAttribute("aria-selected", "true");
  });

  test("Discard from the robot's name lands on robot settings", async ({ page }) => {
    const panel = await dirtyDraw(page);
    await panel.locator(".robot-name").click();
    await panel.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "robot", dialog: null });
  });

  test("Save from the robot's name saves the plan, then opens robot settings", async ({ page }) => {
    const panel = await mountPanel(page, { initialPlanCatalog: {
      rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [6, 0], [6, 5], [0, 5]] }],
      selected_plan: "daily",
      plans: [{ id: "daily", name: "Daily", enabled: true, run_behavior: "ordered",
        rooms: [{ room_id: "kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
        room_order: ["kitchen"], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50 }],
    } });
    await tab(panel, "Plans").click();
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await panel.getByRole("button", { name: "Edit Daily", exact: true }).click();
    await expect(heading(panel, "Edit plan")).toBeFocused();
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily tidy");
    await panel.locator(".robot-name").click();
    await panel.getByRole("dialog", { name: "Discard changes?" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "robot", dialog: null });
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service, data }) => [service, data.name])))
      .toEqual([["save_plan", "Daily tidy"]]);
  });
});

test("Tab into the wide tab list lands on the selected tab", async ({ page }) => {
  const panel = await mountPanel(page);
  await tab(panel, "Plans").click();
  await page.keyboard.press("ArrowRight");
  await expect(tab(panel, "Activity")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(tab(panel, "Plans")).toBeFocused();
});

test("a tab says where it landed", async ({ page }) => {
  const panel = await mountPanel(page);
  const spoken = () => panel.locator("matic-map-shell-v4").evaluate((shell) =>
    shell.shadowRoot.querySelector("div.ms-sr-only[aria-live=polite]")?.textContent.trim());
  await tab(panel, "Plans").click();
  await expect.poll(spoken).toBe("Plans");
  await customAreas(panel);
  await tab(panel, "Home").click();
  await expect.poll(spoken).toBe("Home");
  await tab(panel, "Plans").click();
  await expect.poll(spoken).toBe("Your areas");
});

test("a tab back to a drawing puts the sheet at peek, off the map @mobile", async ({ page }) => {
  const gallery = await stage(page, "steps=ready", { width: 390, height: 844 });
  const sheet = gallery.locator(".mobile-sheet");
  await customAreas(gallery);
  await gallery.getByRole("button", { name: "New area" }).click();
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await tab(gallery, "Home").click();
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await tab(gallery, "Plans").click();
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("draw");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
});

test("peek shows the Now bar and hides the tabs @mobile", async ({ page }) => {
  const gallery = await stage(page, "steps=cleaning", { width: 390, height: 844 });
  const sheet = gallery.locator(".mobile-sheet");
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await expect(tabBar(gallery).getByRole("button")).toHaveCount(3);
  await expect(tab(gallery, "Home")).toHaveAttribute("aria-current", "page");
  await expect(tab(gallery, "Plans")).not.toHaveAttribute("aria-current", /.*/);
  await gallery.getByRole("button", { name: "Collapse panel", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(nowBar(gallery)).toBeVisible();
  await expect(tabBar(gallery)).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-detent", "full");
  await expect(tabBar(gallery)).toBeInViewport();
});

test("a room picked on the map at full sets the sheet to half @mobile", async ({ page }) => {
  const gallery = await stage(page, "steps=rooms", { width: 390, height: 844 });
  const sheet = gallery.locator(".mobile-sheet");
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-detent", "full");
  const room = await gallery.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.value.rooms[0].roomId);
  // The gesture controller's room tap, as the canvas sends it.
  await gallery.locator("matic-map-canvas-v4").evaluate((canvas, roomId) => canvas.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "toggle-room", roomId }, bubbles: true, composed: true })), room);
  await expect(sheet).toHaveAttribute("data-detent", "half");
});

for (const [name, viewport, mobile] of [
  ["a 400 px tall landscape phone", { width: 844, height: 400 }, true],
  ["400% zoom", { width: 320, height: 256 }, false],
]) {
  test(`${name} keeps Stop and the tabs reachable${mobile ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await stage(page, "steps=cleaning", viewport);
    const sheet = gallery.locator(".mobile-sheet");
    const stop = nowBar(gallery).getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeInViewport();
    const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
    while (await sheet.getAttribute("data-detent") !== "full") await expand.click();
    await expect(stop).toBeInViewport();
    for (const space of ["Home", "Plans", "Activity"]) await expect(tab(gallery, space)).toBeInViewport();
    await tab(gallery, "Plans").click();
    await expect(stop).toBeInViewport();
    await expect(tab(gallery, "Plans")).toHaveAttribute("aria-current", "page");
  });
}

test.describe("tabs pass axe in light, dark, forced colors and RTL", () => {
  for (const [label, hash, forced] of [
    ["light", "theme=light", false],
    ["dark", "theme=dark", false],
    ["forced colors", "theme=light", true],
    ["RTL", "dir=rtl", false],
  ]) {
    for (const narrow of [false, true]) {
      test(`${label}, ${narrow ? "phone" : "wide"}`, async ({ page, browserName }) => {
        test.skip(forced && browserName !== "chromium", "forced-colours emulation is Chromium's");
        if (forced) await page.emulateMedia({ forcedColors: "active" });
        const gallery = await stage(page, `steps=ready&${hash}`, narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 });
        const tabs = narrow ? tabBar(gallery) : tabList(gallery);
        await expect(tabs).toBeVisible();
        // Any finding on the tabs, and no serious one anywhere.
        const { violations } = await new AxeBuilder({ page }).analyze();
        const findings = violations.flatMap(({ id, impact, nodes }) => nodes
          .map((node) => `${id}: ${JSON.stringify(node.target)}`)
          .filter((line) => /ms-tabbar|space-tabs/u.test(line) || impact === "serious" || impact === "critical"));
        expect(findings).toEqual([]);
        // One visible indicator for the current space, in forced colours too.
        const current = tab(gallery, "Home");
        const other = tab(gallery, "Plans");
        const paint = (locator) => (narrow ? locator.locator(".ms-icon") : locator)
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(await paint(current)).not.toBe(await paint(other));
      });
    }
  }
});

// Home has no title: the Now bar leads. Plans and Activity are titled by
// their space, and no root has Back.
test("each space opens to its root", async ({ page }) => {
  const panel = await mountPanel(page);
  const title = panel.locator("#workspace-title");
  await expect(title).toHaveText("Home");
  expect((await title.boundingBox())?.height ?? 0).toBeLessThanOrEqual(1);
  await expect(panel.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await tab(panel, "Plans").click();
  await expect(heading(panel, "Plans")).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Custom areas/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await tab(panel, "Activity").click();
  await expect(heading(panel, "Activity")).toBeVisible();
  const activity = panel.getByRole("region", { name: "Activity timeline" });
  await expect(activity.getByRole("button", { name: "Maps", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
});

test("robot settings open from the robot name and Back returns to the space", async ({ page }) => {
  const panel = await mountPanel(page);
  const name = await page.evaluate(() => window.__spacesPanel.getWorkspaceSnapshot().robots[0].label);
  await tab(panel, "Plans").click();
  const robot = panel.getByRole("banner").getByRole("button", { name: `Settings ${name}`, exact: true });
  await expect(robot).toHaveAttribute("title", "Robot settings");
  await robot.click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "robot" });
  await expect(heading(panel, name)).toBeVisible();
  await expect(tab(panel, "Plans")).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("button", { name: "Back to Plans", exact: true }).click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "plans" });
  await expect(heading(panel, "Plans")).toBeVisible();
  await expect(robot).toBeFocused();
});

test("the settings action and long robot name fit at 320px @mobile", async ({ page }) => {
  const gallery = await stage(page, "steps=ready", { width: 320, height: 720 });
  const robotName = "Main house west wing vacuum unit 4A; living room";
  await gallery.evaluate((element, label) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({
      ...state,
      robots: state.robots.map((robot) => ({ ...robot, label })),
    });
  }, robotName);
  const button = gallery.getByRole("banner").getByRole("button", { name: /^Settings .+/ });
  const caption = button.getByText("Settings", { exact: true });
  await expect(caption).toBeVisible();
  await expect(button).toHaveAccessibleName(`Settings ${robotName}`);
  await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
  const metrics = await caption.evaluate((node) => {
    const label = node.getBoundingClientRect();
    const control = node.parentElement.getBoundingClientRect();
    const controlStyle = getComputedStyle(node.parentElement);
    const robot = node.parentElement.querySelector("bdi");
    const robotBounds = robot.getBoundingClientRect();
    const bar = node.getRootNode().querySelector(".app-bar");
    const adjacent = [...bar.children]
      .filter((candidate) => candidate !== node.parentElement)
      .map((candidate) => {
        const bounds = candidate.getBoundingClientRect();
        return {
          name: candidate.className?.baseVal ?? candidate.className ?? candidate.tagName,
          left: bounds.left,
          right: bounds.right,
          fits: bounds.left >= 0 && bounds.right <= innerWidth,
        };
      });
    return {
      labelWithinControl: label.left >= control.left && label.right <= control.right,
      controlWithinViewport: control.right <= innerWidth,
      robotNameWithinControl: robotBounds.left >= control.left && robotBounds.right <= control.right,
      robotNameEllipsized: robot.scrollWidth > robot.clientWidth,
      adjacentControlsWithinViewport: adjacent.every((control) => control.fits),
      documentDoesNotScrollHorizontally: document.documentElement.scrollWidth <= innerWidth,
      widths: {
        document: [document.documentElement.scrollWidth, innerWidth],
        bar: [bar.scrollWidth, bar.clientWidth],
      },
      label: { left: label.left, right: label.right },
      control: { left: control.left, right: control.right },
      controlStyle: {
        paddingInline: controlStyle.paddingInline,
        minInlineSize: controlStyle.minInlineSize,
        maxInlineSize: controlStyle.maxInlineSize,
        flex: controlStyle.flex,
        display: controlStyle.display,
      },
      robot: { left: robotBounds.left, right: robotBounds.right, scrollWidth: robot.scrollWidth, clientWidth: robot.clientWidth },
      adjacent,
      viewportWidth: innerWidth,
    };
  });
  expect(metrics, JSON.stringify(metrics)).toMatchObject({
    labelWithinControl: true,
    controlWithinViewport: true,
    robotNameWithinControl: true,
    robotNameEllipsized: true,
    adjacentControlsWithinViewport: true,
    documentDoesNotScrollHorizontally: true,
  });
  await button.click();
  await expect(gallery.getByRole("button", { name: "Back to Home", exact: true })).toBeVisible();
});

test("the robot switcher is a row of robot settings when there are two robots", async ({ page }) => {
  const gallery = await stage(page, "steps=multi-robot", { width: 1280, height: 800 });
  await expect(gallery.getByRole("combobox", { name: "Choose robot" })).toHaveCount(0);
  await gallery.getByRole("banner").getByRole("button", { name: "Settings Robot", exact: true }).click();
  await expect(heading(gallery, "Robot")).toBeVisible();
  const choose = gallery.getByRole("combobox", { name: "Robot", exact: true });
  await expect(choose.locator("option")).toHaveText(["Robot", "Second robot"]);
  await choose.selectOption("synthetic-entry-two");
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().selection.entryId)).toBe("synthetic-entry-two");
});

test("map diagnostics has one entry", async ({ page }) => {
  const gallery = await stage(page, "steps=ready", { width: 1280, height: 800 });
  const diagnostics = gallery.getByRole("button", { name: /Map details/ }).or(gallery.getByRole("menuitem", { name: /Map details/ }));
  await expect(diagnostics).toHaveCount(0);
  for (const name of ["View", "Layers"]) {
    const control = gallery.getByRole("button", { name, exact: true });
    await control.click();
    await expect(control).toHaveAttribute("aria-expanded", "true");
    await expect(diagnostics).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await gallery.getByRole("banner").getByRole("button", { name: "Settings Robot", exact: true }).click();
  await expect(diagnostics).toHaveCount(1);
  await expect(diagnostics).toHaveAttribute("aria-expanded", "false");
  await diagnostics.click();
  await expect(diagnostics).toHaveAttribute("aria-expanded", "true");
  await expect(gallery.getByRole("button", { name: "Copy summary", exact: true })).toBeVisible();
});

test("Maps and storage opens from administrator robot settings", async ({ page }) => {
  const panel = await mountPanel(page);
  const name = await page.evaluate(() => window.__spacesPanel.getWorkspaceSnapshot().robots[0].label);
  await panel.getByRole("banner").getByRole("button", { name: `Settings ${name}`, exact: true }).click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "robot" });
  const row = panel.getByRole("button", { name: /^Maps and storage/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(panel.getByRole("heading", { name: "Maps and storage", exact: true })).toBeVisible();
});

test("the Activity timeline reaches Photos after its photo-load error and saved maps", async ({ page }) => {
  const panel = await mountPanel(page);
  await tab(panel, "Activity").click();
  await expect(heading(panel, "Activity")).toBeVisible();
  const timeline = panel.getByRole("region", { name: "Activity timeline" });
  const photos = timeline.getByRole("button", { name: "Photos", exact: true });
  await photos.click();
  await expect(photos).toHaveAttribute("aria-pressed", "true");
  await expect(timeline).toContainText("Home Assistant can't load photos right now. Try again.");
  await expect(timeline.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await timeline.getByRole("button", { name: "Open Photos", exact: true }).click();
  await expect(heading(panel, "Photos")).toBeVisible();
  await panel.getByRole("button", { name: "Back to Activity", exact: true }).click();
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "runs" });
  // The selected filter is the stable focus return after the workflow replaces the timeline.
  await expect(timeline.getByRole("button", { name: "Photos", exact: true })).toBeFocused();
  await openSavedMaps(panel);
  await expect(heading(panel, "Map history")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => snapshot(page)).toMatchObject({ workflow: "runs" });
  await expect(heading(panel, "Activity")).toBeVisible();
  await expect(panel.getByRole("region", { name: "Activity timeline" }).getByRole("button", { name: "Maps", exact: true })).toBeFocused();
});
