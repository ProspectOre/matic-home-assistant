// The home plan card's due lines show in full; custom areas have Your areas; saved plans and areas can be pinned to
// home as one-tap shortcuts, kept in Home Assistant's per-user frontend data.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas, spaceTab } from "./map_studio_v4_space_nav.mjs";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

async function loadGallery(page, { scenario = "ready", viewport = { width: 1024, height: 768 }, dir = null } = {}) {
  await page.setViewportSize(viewport);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => { await import("/map_studio_v4-review/review.js"); });
  await page.evaluate(async ({ tag, scenario, narrow, dir }) => {
    await customElements.whenDefined(tag);
    if (dir) document.documentElement.dir = dir;
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = scenario;
    gallery.narrow = narrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, scenario, narrow: viewport.width < 768, dir });
  return page.locator(GALLERY_TAG);
}

const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);
const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);
const recordActions = (page) => page.evaluate((tag) => {
  const element = document.querySelector(tag);
  element.__actions = [];
  element.addEventListener("matic-workspace-action", (event) => element.__actions.push(event.detail.id));
}, GALLERY_TAG);
const actions = (page) => page.evaluate((tag) => document.querySelector(tag).__actions, GALLERY_TAG);
const focusedText = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active ? `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.textContent.replace(/\s+/g, " ").trim()}` : null;
});

// Each control's visible text, one space between its lines.
const texts = (locator) => locator.evaluateAll((elements) => elements.map((element) => element.innerText.replace(/\s+/g, " ").trim()));
// Home's Shortcuts section, under the Clean bar.
const choices = (gallery) => gallery.locator(".quick-actions");
const cleanBar = (gallery) => gallery.getByRole("group", { name: "Ways to clean" });
const shortcutTile = (root, name) => root.locator(".shortcut").filter({ hasText: name });
const runButton = (gallery, name) => shortcutTile(choices(gallery), name).locator('button[data-launcher^="run:"]');
const openPlan = async (root, name) => {
  await spaceTab(root, "Plans").click();
  await root.getByRole("button", { name: new RegExp(`^${name}`) }).click();
};
const heading = (gallery, name) => gallery.getByRole("heading", { level: 2, name, exact: true });
const areaRows = (gallery) => gallery.locator("[data-area-row]");

// ---- Due lines in full -----------------------------------------------------

const ALL_DUE = [
  "Mop due in Kitchen, Living room, and Bedroom",
  "Quick vacuum due in Kitchen",
  "Optimal vacuum due in Living room",
  "Heavy duty vacuum due in Office and Bedroom",
];

test.describe("the plan shortcut opens the full due list", () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 844 }]) {
    test(`four due kinds, none cut, at ${viewport.width}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "home-plan-due-full", viewport });
      const card = shortcutTile(gallery, "Daily clean");
      await expect(card.locator("small")).toHaveText("4 rooms · Vacuum and mop");
      await expect(card.locator(".line")).toHaveCount(0);
      await card.locator(".shortcut-open").click();
      await gallery.locator("[data-plan-preview]").click();
      const lines = gallery.locator("matic-map-plan-views-v4 .lines .line");
      await expect(lines).toHaveText(ALL_DUE);
      for (const line of await lines.all()) {
        expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
    });
  }

  test("a blocked plan's reason shows whole too", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-plan-blocked", viewport: { width: 1440, height: 900 } });
    const card = shortcutTile(gallery, "Daily clean");
    await expect(card.locator(".shortcut-open")).toHaveAccessibleDescription("Reset Kitchen’s schedule progress to run this plan.");
    await expect(card.getByRole("button", { name: "Review" })).toBeVisible();
    await expect(runButton(gallery, "Daily clean")).toHaveCount(0);
    expect(await card.evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(false);
  });
});

// ---- Home shortcuts ------------------------------------------------------

test.describe("home shortcuts", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("a single shortcut offers Open and Run without an empty reorder mode", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await expect(choices(gallery).locator("article.shortcut")).toHaveCount(1);
    await expect(gallery.getByRole("button", { name: "Reorder shortcuts" })).toHaveCount(0);
    await expect(runButton(gallery, "Daily clean")).toBeEnabled();
    await gallery.getByRole("button", { name: "Settings for Daily clean", exact: true }).click();
    await expect(heading(gallery, "Edit plan")).toBeVisible();
  });

  test("home lists the shortcuts in pin order under Shortcuts, below the Clean bar", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    const shortcutTiles = choices(gallery).locator(".shortcut");
    await expect.poll(() => texts(shortcutTiles.locator(".shortcut-run .ms-row__body"))).toEqual([
      expect.stringMatching(/^Daily clean 3 rooms · /),
      "Entryway Vacuum · Optimal",
      expect.stringMatching(/^Weekend refresh /),
    ]);
    await expect.poll(() => texts(shortcutTiles.locator(".run-label"))).toEqual(["Run", "Run", "Run"]);
    await expect.poll(() => texts(cleanBar(gallery).getByRole("button"))).toEqual([
      "Clean everything", "Choose rooms", "Clean an area", expect.stringMatching(/^Repeat Bedroom · Oct 27, 2026$/),
    ]);
    // Each shortcut has a Run action and a separate settings button.
    const shortcuts = shortcutTiles;
    await expect(shortcuts).toHaveCount(3);
    for (const shortcut of await shortcuts.all()) {
      expect(await shortcut.evaluate((element) => element.parentElement.closest("button") === null && element.querySelectorAll("button, a, [role=button]").length === 2)).toBe(true);
    }
    await expect(choices(gallery).locator(".shortcut-open")).toHaveCount(3);
    const [group, bar] = [await gallery.getByRole("group", { name: "Shortcuts" }).boundingBox(), await cleanBar(gallery).boundingBox()];
    expect(Math.abs(group.width - bar.width)).toBeLessThanOrEqual(1);
    expect(group.y).toBeGreaterThan(bar.y + bar.height);
    await expect(gallery.getByRole("button", { name: "Custom areas" })).toHaveCount(0);
  });

  test("with nothing pinned there is no plan card, only the Clean bar", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-unpinned" });
    await expect.poll(() => texts(cleanBar(gallery).getByRole("button"))).toEqual([
      "Clean everything", "Choose rooms", "Clean an area", expect.stringMatching(/^Repeat Bedroom · Oct 27, 2026$/),
    ]);
    await expect(choices(gallery)).toHaveCount(0);
    // No shortcut, no Shortcuts section and no second heading.
    await expect(gallery.getByRole("group", { name: "Shortcuts" })).toHaveCount(0);
    await expect(gallery.getByRole("heading", { name: "More ways to clean" })).toHaveCount(0);
  });

  test("a plan shortcut runs through Run plan's own action and an area through Clean this area's", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await recordActions(page);
    await runButton(gallery, "Entryway").click();
    expect(await actions(page)).toEqual(["run-area"]);
    let state = await snapshot(page);
    expect({ workflow: state.workflow, areaId: state.selection.areaId }).toEqual({ workflow: "none", areaId: "entryway" });
    await runButton(gallery, "Daily clean").click();
    expect(await actions(page)).toEqual(["run-area", "run-plan"]);
    state = await snapshot(page);
    expect({ workflow: state.workflow, planView: state.planView, planOrigin: state.planOrigin, planId: state.selection.planId })
      .toEqual({ workflow: "plan", planView: "run", planOrigin: "home", planId: "daily" });
    // Run plan here is the very button the shortcut pressed: enabled, same plan.
    await expect(gallery.getByRole("button", { name: "Run plan Daily clean" })).toBeEnabled();
  });

  test("the area name control opens area review without running it", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await recordActions(page);
    const openArea = shortcutTile(gallery, "Entryway").locator(".shortcut-open");
    await expect(openArea).toHaveAccessibleName("Settings for Entryway");
    await openArea.click();
    expect((await snapshot(page)).workflow).toBe("areaReview");
    await expect(gallery.getByRole("textbox", { name: "Area name" })).toBeEditable();
    await gallery.getByRole("button", { name: "Back to Home" }).click();
    await expect(openArea).toBeFocused();
    await openArea.click();
    await page.keyboard.press("Escape");
    await expect(openArea).toBeFocused();
    expect(await actions(page)).toEqual([]);
  });

  test("reorder exits on Escape or switching tabs", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await recordActions(page);
    const reorder = gallery.getByRole("button", { name: "Reorder shortcuts" });
    await reorder.click();
    await expect(gallery.getByRole("button", { name: "Done reordering shortcuts" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(reorder).toBeFocused();
    await reorder.click();
    await gallery.getByRole("tab", { name: "Activity" }).click();
    await gallery.getByRole("tab", { name: "Home" }).click();
    await expect(reorder).toBeVisible();
    expect(await actions(page)).toEqual([]);
  });

  // Owner, 2026-10-14: a tap starts the clean and home never gives way to the
  // plan's Run view, which Run plan needs behind it while the start is checked.
  test("a tap keeps home on screen while the run starts, then Stop shows", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await gallery.evaluate((element) => { element.simulateMotion = true; });
    const headings = [];
    await page.exposeFunction("__heading", (text) => headings.push(text));
    await gallery.evaluate((element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      new MutationObserver(() => window.__heading(shell.shadowRoot.querySelector("#workspace-title")?.textContent.trim()))
        .observe(shell.shadowRoot, { subtree: true, childList: true, characterData: true });
    });
    await runButton(gallery, "Daily clean").click();
    expect((await snapshot(page)).workflow).toBe("plan");
    await expect(heading(gallery, "Home")).toBeAttached();
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true }).first()).toBeVisible();
    await expect(runButton(gallery, "Daily clean")).toHaveAttribute("aria-disabled", "true");
    expect(headings).not.toContain("Daily clean");
    await expect.poll(() => focusedText(page)).toMatch(/^button Run Daily clean/);
  });

  test("on the walkthrough stage, Stop during a start cancels it for good", async ({ page }) => {
    const now = Date.now();
    await page.clock.install({ time: now });
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await gallery.evaluate((element) => { element.simulateMotion = true; });
    await expect(runButton(gallery, "Daily clean")).toBeVisible();
    // Hold the simulated start window open even on a busy browser worker.
    await page.clock.pauseAt(now + 60_000);
    await runButton(gallery, "Daily clean").click();
    await page.clock.runFor(500);
    expect((await snapshot(page)).command).toBe("starting");
    await gallery.getByRole("button", { name: /^Stop/ }).first().click();
    expect((await snapshot(page)).command).toBe("settling");
    await page.clock.runFor(900);
    expect((await snapshot(page)).activity).toBe("returning");
    // Cross the cancelled start deadline before the return completes.
    await page.clock.runFor(200);
    expect((await snapshot(page)).activity).toBe("returning");
    await page.clock.runFor(2900);
    expect((await snapshot(page)).activity).toBe("docked");
  });

  test("a run refused before it starts shows its Run view with the heading focused", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await runButton(gallery, "Daily clean").click();
    await expect(heading(gallery, "Daily clean")).toBeFocused();
    expect((await snapshot(page)).workflow).toBe("plan");
  });

  test("a shortcut that can't run is held, says why, and a tap does nothing", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcut-blocked" });
    await recordActions(page);
    const expected = [

      ["Hallway rug", "Can't clean this area until you check it."],
      ["Porch mat", "Can't clean this area until you redraw it."],
    ];
    for (const [name, reason] of expected) {
      const button = runButton(gallery, name);
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(shortcutTile(gallery, name).locator(".line[data-tone=warning]")).toHaveText(reason);
      await expect(button).toHaveAccessibleDescription(reason);
      await button.click({ force: true });
    }
    expect(await actions(page)).toEqual([]);
    expect((await snapshot(page)).workflow).toBe("none");
    // A paused plan says so and its chip shows.
    const paused = await loadGallery(page, { scenario: "home-plan-paused" });
    await expect(shortcutTile(paused, "Daily clean").locator(".ms-chip")).toHaveText("Paused");
    await expect(shortcutTile(paused, "Daily clean").locator(".line[data-tone=warning]")).toHaveCount(0);
    await expect(runButton(paused, "Daily clean")).toHaveCount(0);
  });

  test("while a run goes on, every shortcut waits with the home reason and Stop holds the bar", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcut-running" });
    const reason = await gallery.locator("#home-reason").textContent();
    for (const name of ["Daily clean", "Entryway", "Weekend refresh"]) {
      await expect(runButton(gallery, name)).toHaveAttribute("aria-disabled", "true");
      await expect(runButton(gallery, name)).toHaveAccessibleDescription(reason);
    }
    await expect(gallery.getByRole("button", { name: "Stop cleaning", exact: true }).first()).toBeVisible();
  });

  test("a shortcut refused at Run returns home to the shortcut by Back and by Escape", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await runButton(gallery, "Daily clean").click();
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "run", planOrigin: "home" });
    await gallery.getByRole("button", { name: "Back to Home" }).click();
    await expect.poll(() => focusedText(page)).toMatch(/^button Run Daily clean/);
  });

  test("a pinned plan and area change through Plans and Custom areas", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await openPlan(gallery, "Daily clean");
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit", planOrigin: "plans" });
    await expect(gallery.getByRole("switch", { name: "Show on Home" })).toHaveAttribute("aria-checked", "true");
    await gallery.getByRole("button", { name: "Done", exact: true }).click();
    await openCustomAreas(gallery);
    await gallery.getByRole("button", { name: /^Entryway/ }).click();
    await expect(heading(gallery, "Entryway")).toBeVisible();
    await expect(gallery.getByRole("switch", { name: "Show on Home" })).toHaveAttribute("aria-checked", "true");
  });

  test("a failed read shows nothing pinned and one quiet line with Try again; home still works", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-pins-error" });
    await expect(gallery.getByRole("button", { name: "Reorder shortcuts" })).toHaveCount(0);
    await expect(choices(gallery).locator(".pins-error")).toHaveText(/^Home Assistant couldn't load your home shortcuts\. Try again$/);
    await expect(choices(gallery).locator(".shortcut")).toHaveCount(0);
    await expect(choices(gallery).locator("[role=alert], [role=status]")).toHaveCount(0);
    await cleanBar(gallery).getByRole("button", { name: "Choose rooms", exact: true }).click();
    await expect(heading(gallery, "Choose rooms")).toBeVisible();
  });

  test("Show on Home in Edit pins and unpins a plan in the order pinned", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await openPlan(gallery, "Daily clean");
    const pin = gallery.getByRole("switch", { name: "Show on Home" });
    await expect(pin).toHaveAttribute("aria-checked", "true");
    await expect(pin).toHaveAccessibleDescription("");
    await pin.click();
    await expect(pin).toHaveAttribute("aria-checked", "false");
    expect((await snapshot(page)).homePins.pins).toEqual([{ kind: "area", id: "entryway" }, { kind: "plan", id: "weekend" }]);
    await pin.click();
    expect((await snapshot(page)).homePins.pins).toEqual([{ kind: "area", id: "entryway" }, { kind: "plan", id: "weekend" }, { kind: "plan", id: "daily" }]);
  });

  test("Show on Home on an area's screen pins it to home", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved" });
    const pin = gallery.getByRole("switch", { name: "Show on Home" });
    await expect(pin).toHaveAttribute("aria-checked", "false");
    await expect(pin).toHaveAccessibleDescription("");
    await pin.click();
    await expect(pin).toHaveAttribute("aria-checked", "true");
    await patchState(gallery, { workflow: "none" });
    await expect(shortcutTile(gallery, "Entryway").locator(".shortcut-open")).toHaveAccessibleName("Settings for Entryway");
  });

  test("Show on Home switches move their thumb toward the inline end in either direction", async ({ page }) => {
    for (const dir of ["ltr", "rtl"]) {
      const gallery = await loadGallery(page, { scenario: "area-review-saved", dir });
      const pin = gallery.getByRole("switch", { name: "Show on Home" });
      await expect(pin).toHaveAttribute("aria-checked", "false");
      const inlineStart = () => pin.evaluate((element) => Number.parseFloat(getComputedStyle(element, "::after").insetInlineStart));
      const uncheckedStart = await inlineStart();
      await pin.click();
      await expect(pin).toHaveAttribute("aria-checked", "true");
      await expect.poll(inlineStart).toBeGreaterThan(uncheckedStart);
    }
  });

  test("the switch waits while shortcuts load, says why after a failed read, and is absent without user data", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    const pin = gallery.getByRole("switch", { name: "Show on Home" });
    for (const [status, reason] of [
      ["loading", "Loading shortcuts…"],
      ["error", "Couldn’t load shortcuts."],
    ]) {
      await patchState(gallery, { homePins: { status, pins: [] } });
      await expect(pin).toHaveAttribute("aria-disabled", "true");
      await expect(gallery.locator('.plan-home').getByRole("button", { name: "Try again" })).toHaveCount(status === "error" ? 1 : 0);
      await expect(pin).toHaveAccessibleDescription(new RegExp(`${reason.replace(/\./g, "\\.")}$`));
      await pin.click({ force: true });
      expect((await snapshot(page)).homePins).toEqual({ status, pins: [] });
    }
    await patchState(gallery, { homePins: { status: "unavailable", pins: [] } });
    await expect(pin).toHaveCount(0);
  });
});

test.describe("home shortcuts: review fixes", () => {
  for (const scheme of ["light", "dark", "forced"]) {
    test(`shortcuts stay distinct and comfortably sized in ${scheme}`, async ({ page, browserName }) => {
      test.skip(scheme === "forced" && browserName !== "chromium", "Forced colours require Chromium.");
      await page.emulateMedia({ colorScheme: scheme === "dark" ? "dark" : "light", forcedColors: scheme === "forced" ? "active" : "none" });
      const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
      await gallery.evaluate((element, mode) => { element.style.colorScheme = mode; }, scheme === "dark" ? "dark" : "light");
      const tile = shortcutTile(gallery, "Daily clean");
      const run = runButton(gallery, "Daily clean");
      expect((await tile.boundingBox()).height).toBeGreaterThanOrEqual(52);
      expect((await tile.boundingBox()).width).toBeGreaterThanOrEqual(44);
      expect((await run.boundingBox()).width).toBeGreaterThanOrEqual(44);
      await expect(tile.locator(".shortcut-open .ms-row__lead")).toHaveCount(0);
      await page.keyboard.press("Tab");
      await run.focus();
      await expect(run).toBeFocused();
    });
  }

  for (const width of [320, 390]) {
    test(`a blocked shortcut keeps its action beside the explanation at ${width}px @mobile`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "home-shortcut-blocked", viewport: { width, height: 844 } });
      const cards = choices(gallery).locator("article.shortcut");
      await expect(cards).toHaveCount(3);
      let bottom = 0;
      for (const card of await cards.all()) {
        const bounds = await card.boundingBox();
        expect(bounds.y).toBeGreaterThanOrEqual(bottom);
        bottom = bounds.y + bounds.height;
        if (await card.locator(".shortcut-run").count()) {
          const run = card.locator(".shortcut-run");
          await expect(run).toHaveAttribute("aria-disabled", "true");
          const box = await run.boundingBox();
          const gear = await card.locator(".shortcut-open").boundingBox();
          expect(box.x + box.width).toBeLessThanOrEqual(gear.x);
          expect(gear.x + gear.width).toBeLessThanOrEqual(width);
          expect(Math.min(gear.width, gear.height, box.height)).toBeGreaterThanOrEqual(44);
          continue;
        }
        const title = await card.locator(".shortcut-open").boundingBox();
        const action = card.locator(":scope > button.ms-btn");
        if (await card.getByRole("button", { name: "Review" }).count()) {
          await expect(action).toHaveAccessibleName("Review");
          await expect(action).toBeEnabled();
        } else {
          await expect(action).toHaveAttribute("aria-disabled", "true");
        }
        const box = await action.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(title.x + title.width);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test("home shortcuts separate settings from their Run actions", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    const planTile = shortcutTile(gallery, "Daily clean");
    const areaTile = shortcutTile(gallery, "Entryway");
    await expect(planTile.locator(".shortcut-open")).toHaveAccessibleName("Settings for Daily clean");
    await expect(areaTile.locator(".shortcut-open")).toHaveAccessibleName("Settings for Entryway");
    await expect(runButton(gallery, "Daily clean")).toHaveAccessibleName("Run Daily clean");
    await expect(runButton(gallery, "Entryway")).toHaveAccessibleName("Run Entryway");
    expect(await planTile.evaluate((tile) => tile.querySelectorAll(".shortcut-open, button[data-launcher^='run:']").length)).toBe(2);
  });

  test("a held shortcut's reason stays readable beside disabled Run", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcut-blocked" });
    const colors = await shortcutTile(gallery, "Porch mat").evaluate((tile) => ({
      reason: getComputedStyle(tile.querySelector(".line[data-tone=warning]")).color,
      title: getComputedStyle(tile.querySelector("strong")).color,
    }));
    expect(colors.reason).toBe(colors.title);
  });

  test("a shortcut distinguishes a pending check from a failed check", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    const plans = (await snapshot(page)).resources.plans;
    const card = shortcutTile(gallery, "Daily clean");
    for (const status of ["loading", "error"]) {
      await patchState(gallery, { resources: { ...(await snapshot(page)).resources, plans: { ...plans, status } } });
      await expect(runButton(gallery, "Daily clean")).toHaveCount(0);
      await expect(card.getByRole("status")).toHaveText(status === "loading" ? "Loading plan…" : "Couldn’t load plan details");
      await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(status === "loading" ? 0 : 1);
    }
  });

  test("a refused shortcut run stays on Run, and a later Run plan there does not jump home", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "home-shortcuts" });
    await runButton(gallery, "Daily clean").click();
    await patchState(gallery, { command: "pending", pendingAction: "run-plan" });
    await patchState(gallery, { command: "idle", pendingAction: null });
    await patchState(gallery, { command: "starting" });
    await page.waitForTimeout(100);
    expect((await snapshot(page)).workflow).toBe("plan");
  });

  test("New area after viewing an area starts a blank drawing", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await areaRows(gallery).nth(0).click();
    await gallery.getByRole("button", { name: "Back to Custom areas" }).click();
    await gallery.getByRole("button", { name: "New area", exact: true }).click();
    await expect(gallery.locator(".draw-hint")).toHaveCount(1);
    await expect(gallery.locator(".panel-description")).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: "Name and save" })).toBeDisabled();
    await expect(gallery.getByRole("button", { name: "More actions" })).toHaveCount(0);
    const state = await snapshot(page);
    expect({ id: state.areaDraft.id, areaId: state.selection.areaId, circles: state.draw.circles.length }).toEqual({ id: null, areaId: null, circles: 0 });
    await expect(gallery.getByRole("button", { name: "Back to Custom areas" }).first()).toBeAttached();
  });

  test("Show on Home is directly accessible in Edit", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    await expect(gallery.getByRole("switch", { name: "Show on Home" })).toHaveCount(0);
    await gallery.getByRole("button", { name: "Edit Daily clean", exact: true }).click();
    const group = gallery.locator('.plan-home');
    await expect(group).toHaveCount(1);
    await expect(group.locator("summary")).toHaveCount(0);
    await expect(group.getByRole("switch", { name: "Show on Home" })).toBeVisible();
  });
});

// ---- Your areas ------------------------------------------------------------

test.describe("Custom areas", () => {
  test("the Plans root's Custom areas row opens Custom areas; Back and Escape both step up to Plans and its row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await openCustomAreas(gallery);
    expect((await snapshot(page)).workflow).toBe("areas");
    await expect(heading(gallery, "Custom areas")).toBeFocused();
    await gallery.getByRole("button", { name: "Back to Plans" }).click();
    expect((await snapshot(page)).workflow).toBe("plans");
    const customAreas = gallery.getByRole("button", { name: /^Custom areas/ });
    await expect(customAreas).toBeFocused();
    await customAreas.click();
    await expect(heading(gallery, "Custom areas")).toBeFocused();
    await page.keyboard.press("Escape");
    expect((await snapshot(page)).workflow).toBe("plans");
    await expect(customAreas).toBeFocused();
  });

  test("rows show each area's name, its setting and what a changed map needs; New area is last", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await expect(gallery.getByText("Open an area to clean it or edit its boundaries and settings.")).toBeVisible();
    const list = gallery.getByRole("list");
    await expect.poll(() => texts(list.getByRole("button"))).toEqual([
      "Entryway Vacuum · Optimal",
      "Under the dining table Mop",
      "Hallway rug Vacuum · Heavy duty Map changed · Check it before cleaning",
      "Porch mat Vacuum · Optimal Redraw it before cleaning",
      "New area",
    ]);
    await expect(areaRows(gallery).locator("bdi")).toHaveText(["Entryway", "Under the dining table", "Hallway rug", "Porch mat"]);
    await expect(areaRows(gallery).nth(2).locator(".line[data-tone=warning] svg")).toHaveCount(1);
    // Draw no longer lists saved areas: Your areas is their one place.
    await list.getByRole("button", { name: "New area" }).click();
    await expect(heading(gallery, "Draw an area")).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "Custom areas" })).toHaveCount(0);
    await expect(gallery.getByRole("button", { name: /^Entryway/ })).toHaveCount(0);
  });

  test("the stale scenario reads plainly", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-stale" });
    await expect(areaRows(gallery).nth(0)).toHaveAccessibleName(/^Entryway Vacuum · Optimal Map changed · Check it before cleaning$/);
    await expect(areaRows(gallery).nth(3)).toHaveAccessibleName(/^Porch mat Vacuum · Optimal Redraw it before cleaning$/);
  });

  test("an area opens its screen with Clean this area, Redraw, its settings and Delete; Back and Escape return to its row", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await areaRows(gallery).nth(0).click();
    await expect(heading(gallery, "Entryway")).toBeFocused();
    await expect(gallery.getByRole("button", { name: "Clean this area" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Redraw" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    const more = gallery.getByRole("button", { name: "More actions" });
    await more.click();
    await gallery.getByRole("menuitem", { name: "Delete area" }).click();
    await gallery.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(more).toBeFocused();
    await expect(gallery.getByRole("combobox", { name: "Cleaning mode" })).toBeVisible();
    await gallery.getByRole("button", { name: "Back to Custom areas" }).click();
    expect((await snapshot(page)).workflow).toBe("areas");
    await expect.poll(() => focusedText(page)).toMatch(/^button Entryway/);
    await areaRows(gallery).nth(1).click();
    await expect(heading(gallery, "Under the dining table")).toBeFocused();
    await page.keyboard.press("Escape");
    expect((await snapshot(page)).workflow).toBe("areas");
    await expect.poll(() => focusedText(page)).toMatch(/^button Under the dining table/);
  });

  test("Redraw, then Cancel, returns to the area; Back from the area to Custom areas", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await areaRows(gallery).nth(0).click();
    await gallery.getByRole("button", { name: "Redraw" }).click();
    await expect(heading(gallery, "Draw an area")).toBeVisible();
    await gallery.locator(".action-bar").getByRole("button", { name: "Cancel" }).click();
    await expect(heading(gallery, "Entryway")).toBeVisible();
    // Cancel hands focus to Redraw a frame later (WebKit does not focus a
    // clicked button), and Escape is the shell's key, so wait for it.
    await expect(gallery.getByRole("button", { name: "Redraw" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("areas");
  });

  test("New area's Cancel and Escape return to Custom areas with focus on New area", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    const newArea = gallery.getByRole("button", { name: "New area" });
    await newArea.click();
    expect(await snapshot(page)).toMatchObject({ workflow: "draw", areaDraft: { id: null } });
    await gallery.locator(".action-bar").getByRole("button", { name: "Cancel" }).click();
    expect((await snapshot(page)).workflow).toBe("areas");
    await expect.poll(() => focusedText(page)).toBe("button New area");
    await page.keyboard.press("Enter");
    await expect(heading(gallery, "Draw an area")).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Back to Custom areas" }).first()).toBeAttached();
    await page.keyboard.press("Escape");
    expect((await snapshot(page)).workflow).toBe("areas");
    await expect.poll(() => focusedText(page)).toBe("button New area");
  });

  test("a dirty new drawing asks before leaving and lands on Custom areas", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    await gallery.locator(".action-bar").getByRole("button", { name: "Cancel" }).click();
    const dialog = gallery.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Discard" }).click();
    expect((await snapshot(page)).workflow).toBe("areas");
  });

  test("an empty floor shows one card whose New area opens Draw", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-empty" });
    await expect(gallery.getByText("Draw an area on the map to clean just that spot.", { exact: true })).toBeVisible();
    await expect(gallery.getByRole("heading", { name: "No custom areas yet" })).toHaveCount(0);
    await expect(gallery.getByText("Open an area to clean it or edit its boundaries and settings.")).toHaveCount(0);
    await gallery.getByRole("button", { name: "New area" }).click();
    await expect(heading(gallery, "Draw an area")).toBeVisible();
  });

  test("loading says so; a failed read says so with Try again", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    const areas = (await snapshot(page)).resources.areas;
    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, areas: { status: "loading", value: null, problem: null } } });
    await expect(gallery.getByRole("status").filter({ hasText: "Loading saved areas…" })).toBeVisible();
    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, areas: { status: "error", value: null, problem: "areas-unavailable" } } });
    await expect(gallery.getByRole("alert").filter({ hasText: "Home Assistant couldn't load your saved areas." })).toBeVisible();
    await gallery.getByRole("button", { name: "Try again" }).click();
    expect((await snapshot(page)).workflow).toBe("areas");
    // A failed reload keeps the last list on show, below the problem.
    await patchState(gallery, { resources: { ...(await snapshot(page)).resources, areas: { ...areas, status: "error" } } });
    await expect(areaRows(gallery)).toHaveCount(4);
  });

  test("rows are held while a command runs and say why", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list" });
    await patchState(gallery, { command: "pending" });
    const row = areaRows(gallery).nth(0);
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toHaveAccessibleDescription("Waiting for the current change to finish.");
    await row.click({ force: true });
    expect((await snapshot(page)).workflow).toBe("areas");
  });

  test("right to left mirrors the rows' chevrons", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "areas-list", viewport: { width: 390, height: 844 }, dir: "rtl" });
    const scale = await areaRows(gallery).first().locator(".ms-row__trail .ms-icon").evaluate((element) => getComputedStyle(element).scale);
    expect(scale).toBe("-1 1");
  });
});

// ---- Persistence in Home Assistant's user data (the installed panel) --------

const PLAN_CATALOG = {
  rooms: [{ room_id: "room-a", name: "Kitchen" }],
  selected_plan: "daily",
  plans: [{
    id: "daily",
    name: "Daily clean",
    enabled: true,
    run_behavior: "intelligent",
    rooms: [{ room_id: "room-a", cleaning_mode: "vacuum", coverage_setting: "standard" }],
    room_order: ["room-a"],
    return_to_base: true,
    finish_current_room: false,
    finish_current_room_threshold: 50,
    next_run_preview: {
      preview_token: "e".repeat(64),
      entries: [{ kind: "room", room_id: "room-a", name: "Kitchen", cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] }],
      mission_boundaries: [],
      blocker: null,
    },
  }],
};
// One user-data key per robot (Codex PRRT_kwDOTau7uM6sPDWX).
const KEY = "matic_robot_home_shortcuts.synthetic-entry";
const OTHER = "matic_robot_home_shortcuts.other-entry";
const AREA_CATALOG = {
  scene_url: "/api/matic_robot/slam_scene/synthetic",
  rooms: [],
  areas: [{ id: "entryway", name: "Entryway", circles: [{ x: 0, y: 0, radius: 0.2 }], cleaning_mode: "vacuum", coverage_setting: "standard", status: "current", can_rebind: false }],
  selected_area: null,
};

async function mountPanel(page, options) {
  const fixture = await installPanelFixture(page, { initialPlanCatalog: PLAN_CATALOG, ...options });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => {
    window.__pinPanel = window.__panelFixture.createPanel();
    document.body.append(window.__pinPanel);
  });
  const panel = page.locator(fixture.panelTag);
  // The robot's position arrives over the websocket.
  await expect.poll(() => page.evaluate((connected) => {
    const state = window.__pinPanel.getWorkspaceSnapshot();
    return state.resources.scene.status === "ready" && state.map.exactPose === connected;
  }, options.userData !== null)).toBe(true);
  return panel;
}
const pins = (page) => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().homePins);
const stored = (page) => page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, window.__panelFixture.userData()[key]]).filter(([, value]) => value !== undefined)), [KEY, OTHER]);

test.describe("home shortcuts in Home Assistant's user data", () => {
  test("retry checks the schedule without starting the robot and restores Run after verification", async ({ page }) => {
    const initialPlanCatalog = { ...PLAN_CATALOG, plans: [{ ...PLAN_CATALOG.plans[0], next_run_preview: null }] };
    const panel = await mountPanel(page, { initialPlanCatalog, userData: { [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }], excluded: [] } } });
    const card = panel.locator(".shortcut");
    const retry = card.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await page.evaluate(() => window.__panelFixture.failNextPlansRead());
    await retry.click();
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.plans.status)).toBe("error");
    await page.evaluate(catalog => {
      window.__panelFixture.setPlanCatalog(catalog);
      window.__panelFixture.deferNextPlansRead();
    }, PLAN_CATALOG);
    await retry.click();
    await expect(card.getByRole("status")).toHaveText("Loading plan…");
    await expect(retry).toHaveCount(0);
    await page.evaluate(() => window.__panelFixture.releasePlansRead());
    await expect(card.getByRole("button", { name: "Run Daily clean" })).toBeEnabled();
    expect(await panel.evaluate(el => el.getWorkspaceSnapshot().workflow)).toBe("none");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });

  test("a new record shows all saved plans and areas; a cleared list stays cleared", async ({ page }) => {
    const panel = await mountPanel(page, { initialAreasCatalog: AREA_CATALOG, userData: {} });
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }] });
    expect(await stored(page)).toEqual({ [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }], excluded: [] } });
    await expect(panel.locator(".shortcut")).toHaveCount(2);

    const cleared = await mountPanel(page, { userData: { [KEY]: { version: 2, pins: [], excluded: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }] }, [OTHER]: { version: 2, pins: [{ kind: "area", id: "x" }], excluded: [] } } });
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [] });
    await expect(cleared.locator(".shortcut")).toHaveCount(0);
    await expect(cleared.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
  });

  test("legacy records preserve visible order and conservatively keep other saved items hidden", async ({ page }) => {
    const panel = await mountPanel(page, { userData: { [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }], excluded: [] } } });
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [{ kind: "plan", id: "daily" }] });
    await expect.poll(() => stored(page)).toEqual({ [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }], excluded: [{ kind: "area", id: "entryway" }] } });
    await expect(panel.locator('.shortcut button[data-launcher="run:plan:daily"]')).toHaveAccessibleName("Run Daily clean");
  });

  test("shortcuts can be reordered with keyboard reachable controls without launching", async ({ page }) => {
    const [daily] = PLAN_CATALOG.plans;
    const initialPlanCatalog = { ...PLAN_CATALOG, plans: [daily, { ...daily, id: "x", name: "Plan X" }] };
    const panel = await mountPanel(page, { initialPlanCatalog, userData: { [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "plan", id: "x" }], excluded: [] } } });
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [{ kind: "plan", id: "daily" }, { kind: "plan", id: "x" }] });
    const shortcutsHeading = panel.locator("#shortcuts-heading");
    const editButton = panel.getByRole("button", { name: "Reorder shortcuts" });
    // The heading names the group independently of its reorder control.
    await expect(shortcutsHeading).toHaveText("Shortcuts");
    await expect(panel.getByRole("group", { name: "Shortcuts", exact: true })).toBeVisible();
    await expect(editButton.locator("svg")).toBeVisible();
    await expect(editButton).toHaveAttribute("title", "Reorder");
    const [headingBox, editBox] = await Promise.all([panel.locator(".home-shortcuts-heading").boundingBox(), editButton.boundingBox()]);
    expect(headingBox).not.toBeNull();
    expect(editBox).not.toBeNull();
    expect(editBox.x + editBox.width).toBeCloseTo(headingBox.x + headingBox.width, 0);
    expect(editBox.y).toBeGreaterThanOrEqual(headingBox.y);
    expect(editBox.y + editBox.height).toBeLessThanOrEqual(headingBox.y + headingBox.height);
    await panel.getByRole("button", { name: "Reorder shortcuts" }).click();
    await expect(panel.getByRole("button", { name: "Done reordering shortcuts" })).toHaveText("Done");
    await expect(panel.locator(".home-shortcuts .shortcut:not(.shortcut-edit)")).toHaveCount(0);
    await panel.getByRole("button", { name: "Move Plan X up" }).click();
    await expect.poll(() => panel.locator(".home-shortcuts .card-name bdi").allTextContents()).toEqual(["Plan X", "Daily clean"]);
    await expect.poll(() => page.evaluate((key) => window.__panelFixture.userData()[key], KEY)).toEqual({ version: 2, pins: [{ kind: "plan", id: "x" }, { kind: "plan", id: "daily" }], excluded: [] });
    await panel.getByRole("button", { name: "Done reordering shortcuts" }).click();
    await expect(panel.locator(".home-shortcuts .shortcut:not(.shortcut-edit)")).toHaveCount(2);
  });

  test("dragging a shortcut saves on release, cancels with Escape and restores failed moves", async ({ page }) => {
    const [daily] = PLAN_CATALOG.plans;
    const initialPlanCatalog = { ...PLAN_CATALOG, plans: [daily, { ...daily, id: "x", name: "Plan X" }, { ...daily, id: "y", name: "Plan Y" }] };
    const order = ["daily", "x", "y"].map(id => ({ kind: "plan", id }));
    const panel = await mountPanel(page, { initialPlanCatalog, userData: { [KEY]: { version: 2, pins: order, excluded: [] } } });
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: "Reorder shortcuts" }).click();
    const grips = panel.locator(".shortcut-grip");
    await expect(grips).toHaveCount(3);
    const drag = async (from, to) => {
      const source = await grips.nth(from).boundingBox();
      const target = await grips.nth(to).boundingBox();
      await page.mouse.move(source.x + 20, source.y + 20);
      await page.mouse.down();
      await page.mouse.move(target.x + 20, target.y + 20, { steps: 6 });
    };
    await drag(0, 2);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect((await pins(page)).pins).toEqual(order);
    await drag(0, 2);
    expect((await stored(page))[KEY].pins).toEqual(order);
    await page.mouse.up();
    const moved = [order[1], order[2], order[0]];
    await expect.poll(async () => (await stored(page))[KEY].pins).toEqual(moved);
    await page.evaluate(() => window.__panelFixture.failNextUserData("frontend/set_user_data"));
    await drag(2, 0);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().notice?.key)).toBe("v4_notice_shortcuts_save_failed");
    await expect.poll(async () => (await pins(page)).pins).toEqual(moved);
    expect((await stored(page))[KEY].pins).toEqual(moved);
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });

  test("keyboard focus follows one shortcut through repeated reorder moves", async ({ page }) => {
    const [daily] = PLAN_CATALOG.plans;
    const initialPlanCatalog = { ...PLAN_CATALOG, plans: [daily, { ...daily, id: "x", name: "Plan X" }, { ...daily, id: "y", name: "Plan Y" }, { ...daily, id: "z", name: "Plan Z" }, { ...daily, id: "w", name: "Plan W" }] };
    const pinOrder = [{ kind: "plan", id: "daily" }, { kind: "plan", id: "x" }, { kind: "plan", id: "y" }, { kind: "plan", id: "z" }, { kind: "plan", id: "w" }];
    const panel = await mountPanel(page, { initialPlanCatalog, userData: { [KEY]: { version: 2, pins: pinOrder, excluded: [] } } });
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: pinOrder });
    await panel.getByRole("button", { name: "Reorder shortcuts" }).click();
    const movePlanXDown = panel.getByRole("button", { name: "Move Plan X down" });
    await movePlanXDown.focus();
    await movePlanXDown.press("Enter");
    await expect.poll(() => panel.locator(".home-shortcuts .card-name bdi").allTextContents()).toEqual(["Daily clean", "Plan Y", "Plan X", "Plan Z", "Plan W"]);
    await expect(movePlanXDown).toBeFocused();
    await movePlanXDown.press("Enter");
    await expect.poll(() => panel.locator(".home-shortcuts .card-name bdi").allTextContents()).toEqual(["Daily clean", "Plan Y", "Plan Z", "Plan X", "Plan W"]);
    await expect(movePlanXDown).toBeFocused();
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });

  test("pin and unpin are written for this robot only, keeping other robots' lists", async ({ page }) => {
    const panel = await mountPanel(page, { userData: { [KEY]: { version: 2, pins: [], excluded: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }] }, [OTHER]: { version: 2, pins: [{ kind: "plan", id: "x" }], excluded: [] } } });
    await expect.poll(() => pins(page)).toMatchObject({ status: "ready" });
    await openPlan(panel, "Daily clean");
    const pin = panel.getByRole("switch", { name: "Show on Home" });
    await pin.click();
    await expect.poll(() => stored(page)).toEqual({ [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }], excluded: [{ kind: "area", id: "entryway" }] }, [OTHER]: { version: 2, pins: [{ kind: "plan", id: "x" }], excluded: [] } });
    await pin.click();
    await expect.poll(() => stored(page)).toEqual({ [KEY]: { version: 2, pins: [], excluded: [{ kind: "area", id: "entryway" }, { kind: "plan", id: "daily" }] }, [OTHER]: { version: 2, pins: [{ kind: "plan", id: "x" }], excluded: [] } });
  });

  test("a failed read leaves home working with nothing pinned and a quiet Try again", async ({ page }) => {
    await installPanelFixture(page, { initialPlanCatalog: PLAN_CATALOG, userData: { [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }], excluded: [] } } });
    await page.evaluate(() => window.__panelFixture.failNextUserData("frontend/get_user_data"));
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => {
      window.__pinPanel = window.__panelFixture.createPanel();
      document.body.append(window.__pinPanel);
    });
    const panel = page.locator(await page.evaluate(() => window.__panelFixture.panelTag));
    await expect.poll(() => pins(page)).toEqual({ status: "error", pins: [] });
    await expect(panel.getByText("Home Assistant couldn't load your home shortcuts.")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Choose rooms", exact: true })).toBeVisible();
    await panel.locator(".pins-error").getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [{ kind: "plan", id: "daily" }] });
  });

  test("a failed write puts the switch back and says so", async ({ page }) => {
    const panel = await mountPanel(page, { userData: { [KEY]: { version: 2, pins: [], excluded: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }] } } });
    await expect.poll(() => pins(page)).toMatchObject({ status: "ready" });
    await page.evaluate(() => window.__panelFixture.failNextUserData("frontend/set_user_data"));
    await openPlan(panel, "Daily clean");
    const pin = panel.getByRole("switch", { name: "Show on Home" });
    await pin.click();
    await expect.poll(() => pins(page)).toEqual({ status: "ready", pins: [] });
    await expect(pin).toHaveAttribute("aria-checked", "false");
    expect(await page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().notice)).toMatchObject({ tone: "error", key: "v4_notice_shortcuts_save_failed" });
    expect(await stored(page)).toEqual({ [KEY]: { version: 2, pins: [], excluded: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }] } });
  });

  test("one tap runs the plan through run_selected_plan with its preview, then home shows Stop", async ({ page }) => {
    const panel = await mountPanel(page, { userData: { [KEY]: { version: 2, pins: [{ kind: "plan", id: "daily" }, { kind: "area", id: "entryway" }], excluded: [] } } });
    const run = panel.locator('.shortcut button[data-launcher="run:plan:daily"]');
    await expect(run).toHaveAccessibleName(/^Run Daily clean/);
    await expect(run).not.toHaveAttribute("aria-disabled", "true");
    await page.evaluate(() => window.__panelFixture.deferNextService());
    await run.click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.map((call) => call.service))).toEqual(["run_selected_plan"]);
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls[0].data)).toEqual({ plan: "daily", preview_token: "e".repeat(64) });
    await expect.poll(() => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().workflow)).toBe("none");
    await expect(panel.getByRole("button", { name: "Stop cleaning" }).first()).toBeVisible();
    await page.evaluate(() => window.__panelFixture.releaseService());
  });


  test("a failed write puts an unpinned shortcut back in its place", async ({ page }) => {
    const pins = [{ kind: "plan", id: "x" }, { kind: "plan", id: "daily" }, { kind: "plan", id: "y" }];
    // Every pinned plan exists: a pin whose plan is gone is cleaned up (followPins).
    const [daily] = PLAN_CATALOG.plans;
    const initialPlanCatalog = { ...PLAN_CATALOG, plans: [daily, { ...daily, id: "x", name: "Plan X" }, { ...daily, id: "y", name: "Plan Y" }] };
    const panel = await mountPanel(page, { initialPlanCatalog, userData: { [KEY]: { version: 2, pins, excluded: [{ kind: "area", id: "entryway" }] } } });
    await expect.poll(() => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().homePins.status)).toBe("ready");
    await page.evaluate(() => window.__panelFixture.failNextUserData("frontend/set_user_data"));
    await openPlan(panel, "Daily clean");
    await panel.getByRole("switch", { name: "Show on Home" }).click();
    await expect.poll(() => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().notice?.key)).toBe("v4_notice_shortcuts_save_failed");
    expect(await page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().homePins.pins)).toEqual(pins);
  });

  test("browser Back steps New area → Custom areas → Plans", async ({ page }) => {
    const panel = await mountPanel(page, {});
    await openCustomAreas(panel);
    await expect(panel.getByText("Draw an area on the map to clean just that spot.", { exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "No custom areas yet" })).toHaveCount(0);
    await panel.getByRole("button", { name: "New area" }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "Draw an area" })).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(panel.getByRole("heading", { level: 2, name: "Custom areas" })).toBeVisible();
    await page.evaluate(() => history.back());
    await expect.poll(() => page.evaluate(() => window.__pinPanel.getWorkspaceSnapshot().workflow)).toBe("plans");
  });

  test("without a websocket there is no switch and no shortcut, and nothing to report", async ({ page }) => {
    const panel = await mountPanel(page, { userData: null });
    await expect.poll(() => pins(page)).toEqual({ status: "unavailable", pins: [] });
    await expect(panel.locator(".pins-error")).toHaveCount(0);
    await spaceTab(panel, "Plans").click();
    await panel.getByRole("button", { name: /^Daily clean/ }).click();
    await expect(panel.getByRole("switch", { name: "Plan enabled" })).toBeVisible();
    await expect(panel.getByRole("switch", { name: "Show on Home" })).toHaveCount(0);
  });
});

// ---- Seeding, on the module itself -----------------------------------------

test.describe("home-pins loading", () => {
  test("loading a new record leaves catalog reconciliation to the owner-bound follower", async ({ page }) => {
    const bundle = await build({
      stdin: { contents: 'export { loadPins } from "./frontend/map-studio-v4/home-pins"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() },
      bundle: true, format: "esm", write: false,
    });
    await page.route("**/home-pins-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async () => {
      const { loadPins, WorkspaceStore, createGalleryState } = await import("/home-pins-test.js");
      const run = async () => {
        const writes = [];
        const connection = { sendMessagePromise: async (message) => {
          if (message.type === "frontend/get_user_data") return { value: null };
          if (message.type !== "frontend/get_user_data") throw new Error("unexpected write during read");
          writes.push(message.value);
          return null;
        } };
        const initial = createGalleryState("ready");
        const store = new WorkspaceStore(initial);
        const pins = await loadPins(connection, store, initial.selection.entryId);
        return { pins, writes };
      };
      return run();
    });
    expect(result.pins).toEqual({ pins: [], excluded: [], mode: "new" });
    expect(result.writes).toEqual([]);
  });
});

test("personal shortcut in a saved plan @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", viewport: { width: 390, height: 844 } });
  await openPlan(gallery, "Daily clean");
  const pin = gallery.getByRole("switch", { name: "Show on Home" });
  await expect(pin).toBeChecked();
  await pin.scrollIntoViewIfNeeded();
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("plan-home.png"), scale: "css", animations: "disabled" });
  await pin.click();
  await expect(pin).not.toBeChecked();
  expect((await snapshot(page)).planDraft.dirty).toBe(false);
  await pin.click();
  await expect(pin).toBeChecked();
});

test("Next run opens a saved plan preview without starting it @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", viewport: { width: 390, height: 844 } });
  await openPlan(gallery, "Daily clean");
  await recordActions(page);
  await gallery.getByRole("button", { name: "Next run", exact: true }).click();
  await expect(gallery.getByRole("heading", { name: "Daily clean", exact: true })).toBeVisible();
  await expect(gallery.getByRole("list", { name: "Next run" }).getByRole("listitem")).toHaveCount(3);
  await expect(gallery.getByRole("switch", { name: "Plan enabled" })).toHaveCount(0);
  await expect(gallery.getByText("Vacuum · Optimal", { exact: true })).toHaveCount(1);
  expect(await gallery.evaluate(el => el.__actions)).not.toContain("run-plan");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("next-run.png"), scale: "css", animations: "disabled" });
});

test("@mobile daily limits open from Plans without choosing a clean", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", viewport: { width: 390, height: 844 } });
  await spaceTab(gallery, "Plans").click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const rooms = plans.value.rooms.map((room, i) => i ? room : {
      ...room, dailyLimit: { limit: 3, completedToday: 2, reached: false,
        cleans: [{ source: "app", minute: 855 }, { source: "schedule", minute: 495 }] },
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } } });
    el.shadowRoot.querySelector("matic-map-shell-v4").addEventListener("matic-workspace-intent", event => {
      if (event.detail.type === "set-room-daily-limit") window.__dailyLimitIntent = event.detail;
    }, { capture: true });
  });
  await gallery.getByText("Daily clean limits", { exact: true }).click();
  const row = gallery.locator("[data-limit-room]").first();
  await expect(row).toContainText("2 of 3 completed today");
  await row.locator("summary").click();
  const history = row.getByRole("list", { name: "Cleans counted today" });
  await expect(history.locator("li span")).toHaveText(["Matic app", "Robot schedule"]);
  await expect(history.locator("time")).toHaveText(["2:15 PM", "8:15 AM"]);
  await expect(row).not.toContainText("enforces");
  await expect(row.getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(row.getByText("Custom", { exact: true })).toBeInViewport();
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("daily-limits.png"), scale: "css", animations: "disabled" });
  await row.getByText("Custom", { exact: true }).click();
  await expect(row.locator("input")).toBeFocused();
  await row.locator("input").press("Escape");
  await row.getByRole("button", { name: "2", exact: true }).click();
  expect(await page.evaluate(() => window.__dailyLimitIntent)).toEqual({
    type: "set-room-daily-limit", roomId: await row.getAttribute("data-limit-room"), limit: 2,
  });
});

test("daily limit details use the catalog and ignore incomplete lists", async ({ page }) => {
  const rooms = [
    [{ minute: 840, source: "home_assistant" }, { minute: 520, source: "button" }],
    [{ minute: 840, source: "app" }],
    [{ minute: 1440, source: "schedule" }, { minute: 540, source: "button" }],
  ].map((daily_cleans, i) => ({
    room_id: ["room-a", "room-b", "room-c"][i], name: ["Kitchen", "Office", "Bedroom"][i],
    daily_limit: { limit: 3, completed_today: 2, reached: false }, daily_cleans,
  }));
  const panel = await mountPanel(page, { initialPlanCatalog: { ...PLAN_CATALOG, rooms } });
  await spaceTab(panel, "Plans").click();
  await panel.getByText("Daily clean limits", { exact: true }).click();
  for (const { room_id } of rooms) {
    const row = panel.locator(`[data-limit-room="${room_id}"]`);
    await row.locator("summary").click();
    await expect(row).toContainText("2 of 3 completed today");
    await expect(row.locator(".limit-options")).toBeVisible();
    if (room_id === "room-a") await expect(row.locator(".limit-history li span")).toHaveText(["Home Assistant", "Robot button"]);
    else await expect(row.locator(".limit-history")).toHaveCount(0);
  }
});
