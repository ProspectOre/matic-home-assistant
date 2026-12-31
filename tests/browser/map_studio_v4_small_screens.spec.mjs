// A phone on its side keeps the map beside the panel, and 200% text keeps
// whole words in the buttons, the tabs and the map's own controls.
import { expect, test } from "@playwright/test";

const GALLERY = "matic-map-studio-gallery-v0-4-0";
const LARGE_TEXT = "28px"; // Twice Home Assistant's 14px root.

// The walkthrough stage frame fills the viewport, as the panel does in HA.
async function stage(page, steps, [width, height], rootFont = "") {
  await page.setViewportSize({ width, height });
  // A hash-only change is not a navigation, so leave first: each call mounts afresh.
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#steps=${steps}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  if (rootFont) await page.evaluate((size) => document.documentElement.style.setProperty("font-size", size, "important"), rootFont);
  return page.locator(GALLERY);
}

// The words of `controls` that wrap inside themselves.
const brokenWords = (controls) => controls.evaluateAll((buttons) => buttons.flatMap((button) => {
  const words = [];
  const walk = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!node.parentElement.checkVisibility() || node.parentElement.closest(".ms-sr-only")) continue;
    for (const match of node.data.matchAll(/\S+/gu)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      if (lines.size > 1) words.push(match[0]);
    }
  }
  return words;
}));

test.describe("a phone on its side", () => {
  for (const [width, height] of [[844, 390], [932, 430], [640, 360]]) {
    test(`${width}×${height} keeps the full height of the map beside the panel`, async ({ page }) => {
      for (const [steps, action] of [
        ["ready", "Clean everything"],
        ["rooms-ready", /^Clean \d+ rooms$/u],
        ["plan-saved-intelligent", /^Run plan /u],
        ["cleaning", /^Stop cleaning$/u],
      ]) {
        const gallery = await stage(page, steps, [width, height]);
        await expect(gallery.locator(".mobile-sheet"), steps).toHaveCount(0);
        const panel = await gallery.locator(".inspector").boundingBox();
        const map = await gallery.locator("matic-map-canvas-v4").boundingBox();
        const bar = await gallery.locator(".app-bar").boundingBox();
        expect(map.height, steps).toBeGreaterThanOrEqual(height - bar.height - 1);
        expect(map.x + map.width, steps).toBeLessThanOrEqual(panel.x + 1);
        expect(map.width, steps).toBeGreaterThanOrEqual(width - 321);
        await expect(gallery.getByRole("button", { name: action }).first(), steps).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.scrollingElement.scrollHeight), steps).toBeLessThanOrEqual(height);
      }
    });
  }

  test("the panel, not the map, keeps clear of the notch and the home indicator beside it", async ({ page }) => {
    const gallery = await stage(page, "rooms-ready", [844, 390]);
    await gallery.evaluate((element) => {
      element.style.setProperty("--safe-area-inset-left", "62px");
      element.style.setProperty("--safe-area-inset-right", "62px");
      element.style.setProperty("--safe-area-inset-bottom", "21px");
    });
    const clean = gallery.getByRole("button", { name: /^Clean \d+ rooms$/u });
    await expect.poll(async () => {
      const box = await clean.boundingBox();
      return box.x + box.width <= 844 - 62 && box.y + box.height <= 390 - 21;
    }).toBe(true);
    const panel = await gallery.locator(".inspector").boundingBox();
    const options = await gallery.getByRole("button", { name: "Map options", exact: true }).boundingBox();
    expect(panel.x - options.x - options.width).toBeLessThan(20);
  });

  test("the drawing tools and the point editor keep clear of the notch and the home indicator", async ({ page }) => {
    for (const [size, notch] of [[[852, 393], 59], [[844, 390], 62], [[667, 375], 47]]) {
      const gallery = await stage(page, "draw-points", size);
      await gallery.evaluate((element, side) => {
        element.style.setProperty("--safe-area-inset-left", `${side}px`);
        element.style.setProperty("--safe-area-inset-right", `${side}px`);
        element.style.setProperty("--safe-area-inset-bottom", "21px");
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({ ...state, draw: { ...state.draw, tool: "outline", circles: [{ x: 2.25, y: 1.75, radius: 0.7 }],
          outline: { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] } } });
      }, notch);
      const panel = await gallery.locator(".inspector").boundingBox();
      const clear = async (part, at) => {
        const box = await part.boundingBox();
        expect(box.x, at).toBeGreaterThanOrEqual(notch - 1);
        expect(box.x + box.width, at).toBeLessThanOrEqual(panel.x + panel.width + 1);
        expect(box.y + box.height, at).toBeLessThanOrEqual(size[1] - 21 + 1);
        return box;
      };
      const dock = gallery.locator(".sheet-tools");
      await clear(dock.locator("[data-tool=pan]"), `${size} outline`);
      await gallery.getByRole("button", { name: "Point 4", exact: true }).click();
      await clear(gallery.locator(".zone-help"), `${size} editor`);
      await gallery.locator("[data-tool=paint]").click();
      await expect(dock.locator(".draw-tools button")).toHaveCount(7);
      const paint = await clear(dock.locator("[data-tool=pan]"), `${size} paint`);
      await dock.locator(".draw-tools button").last().scrollIntoViewIfNeeded();
      const last = await dock.locator(".draw-tools button").last().boundingBox();
      expect(last.x + last.width, String(size)).toBeLessThanOrEqual(paint.x + paint.width + 1);
    }
  });

  test("right to left, the panel keeps clear of a notch on its own side", async ({ page }) => {
    const gallery = await stage(page, "rooms-ready", [844, 390]);
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    const clean = gallery.getByRole("button", { name: /^Clean \d+ rooms$/u });
    const options = gallery.getByRole("button", { name: "Map options", exact: true });
    await gallery.evaluate((element) => element.style.setProperty("--safe-area-inset-left", "62px"));
    await expect.poll(async () => (await clean.boundingBox()).x).toBeGreaterThanOrEqual(62);
    const panel = await gallery.locator(".inspector").boundingBox();
    expect((await options.boundingBox()).x - panel.x - panel.width).toBeLessThan(20);
    await gallery.evaluate((element) => {
      element.style.setProperty("--safe-area-inset-left", "0px");
      element.style.setProperty("--safe-area-inset-right", "62px");
    });
    await expect.poll(async () => (await clean.boundingBox()).x).toBeLessThan(62);
    const floor = await gallery.getByRole("combobox", { name: "Choose floor" }).boundingBox();
    expect(floor.x + floor.width).toBeLessThanOrEqual(844 - 62);
  });

  test("the drawing tools stay in the panel, within reach", async ({ page }) => {
    for (const size of [[640, 360], [667, 375], [844, 390]]) {
      const gallery = await stage(page, "draw-points", size);
      const panel = await gallery.locator(".inspector").boundingBox();
      const dock = gallery.locator(".sheet-tools");
      const buttons = dock.locator(".draw-tools button");
      const inside = async (button, tool) => {
        const box = await button.boundingBox();
        const at = JSON.stringify([size, tool, await button.textContent(), box]);
        expect(Math.min(box.width, box.height), at).toBeGreaterThanOrEqual(44);
        expect(box.x, at).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width, at).toBeLessThanOrEqual(panel.x + panel.width);
      };
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({ ...state, draw: { ...state.draw, tool: "outline", circles: [{ x: 2.25, y: 1.75, radius: 0.7 }],
          outline: { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] } } });
      });
      await expect(buttons).toHaveCount(7);
      for (const button of await buttons.all()) await inside(button, "outline");
      await gallery.getByRole("button", { name: "Point 1", exact: true }).click();
      await expect(gallery.locator(".zone-help")).toBeVisible();
      for (const tool of ["paint", "erase"]) {
        await gallery.locator(`[data-tool=${tool}]`).click();
        await expect(buttons).toHaveCount(7);
        await buttons.first().scrollIntoViewIfNeeded();
        for (const button of (await buttons.all()).slice(0, 6)) await inside(button, tool);
        await buttons.last().scrollIntoViewIfNeeded();
        await inside(buttons.last(), tool);
      }
    }
  });

  test("at 200% text every drawing tool can be scrolled to, with a point chosen", async ({ page }) => {
    for (const [size, notch] of [[[844, 390], 0], [[932, 430], 59], [[640, 360], 0]]) {
      const gallery = await stage(page, "draw-points", size, LARGE_TEXT);
      await gallery.evaluate((element, side) => {
        element.style.setProperty("--safe-area-inset-left", `${side}px`);
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState({ ...state, draw: { ...state.draw, tool: "outline", circles: [{ x: 2.25, y: 1.75, radius: 0.7 }],
          outline: { closed: true, points: [{ x: 1, y: 1 }, { x: 3.5, y: 1 }, { x: 3.5, y: 2.5 }, { x: 1, y: 2.5 }] } } });
      }, notch);
      const panel = await gallery.locator(".inspector").boundingBox();
      const dock = gallery.locator(".sheet-tools");
      await gallery.getByRole("button", { name: "Point 4", exact: true }).evaluate((element) => element.click());
      await gallery.locator("[data-tool=paint]").click();
      const buttons = dock.locator(".draw-tools button");
      await expect(buttons).toHaveCount(7);
      for (const button of await buttons.all()) {
        await button.scrollIntoViewIfNeeded();
        const box = await button.boundingBox();
        expect(box.x, String(size)).toBeGreaterThanOrEqual(panel.x - 1);
        expect(box.x + box.width, String(size)).toBeLessThanOrEqual(panel.x + panel.width + 1);
      }
    }
  });

  test("comparing maps keeps clear of a notch at the start edge", async ({ page }) => {
    const gallery = await stage(page, "history-comparison", [844, 390]);
    await gallery.evaluate((element) => {
      element.style.setProperty("--safe-area-inset-left", "62px");
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), comparisonActive: true });
    });
    await expect(gallery.locator(".workspace.comparison")).toHaveCount(1);
    await expect.poll(async () => (await gallery.locator(".inspector > .now-bar").boundingBox()).x).toBeGreaterThanOrEqual(62);
  });

  test("comparing maps on an upright phone keeps the same space at both edges", async ({ page }) => {
    const gallery = await stage(page, "history-comparison", [390, 844]);
    await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), comparisonActive: true }));
    await expect(gallery.locator(".workspace.comparison")).toHaveCount(1);
    await expect(gallery.locator(".workspace.comparison > .mobile-sheet")).toHaveCount(1);
    await expect.poll(() => gallery.locator(".workspace.comparison > .inspector").evaluate((element) => {
      const { paddingInlineStart, paddingInlineEnd } = getComputedStyle(element);
      return parseFloat(paddingInlineStart) > 0 && paddingInlineStart === paddingInlineEnd;
    })).toBe(true);
  });

  test("the panel scrolls to the whole main button and its reason when they outgrow it", async ({ page }) => {
    for (const [width, height] of [[640, 360], [667, 375], [844, 390]]) {
      for (const [steps, font] of [["rooms-ready", ""], ["rooms-ready", LARGE_TEXT], ["plan-saved-intelligent", LARGE_TEXT], ["area-review-new", LARGE_TEXT]]) {
        const at = `${steps} ${width}×${height} ${font}`;
        const gallery = await stage(page, steps, [width, height], font);
        await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(),
          notice: { tone: "error", key: "v4_synthetic_notice", fallback: "The robot didn't answer. Check that it is on and connected, then try again." } }));
        await expect(gallery.getByText("The robot didn't answer.").first(), at).toBeVisible();
        const bar = gallery.locator(".inspector .action-bar");
        await expect(bar, at).toHaveCount(1);
        const panel = gallery.locator(".inspector");
        await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        const [box, frame, body] = [await bar.boundingBox(), await panel.boundingBox(), await gallery.locator(".inspector .workflow-body").boundingBox()];
        expect(box.y + box.height, at).toBeLessThanOrEqual(frame.y + frame.height + 1);
        expect(await bar.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const clip = element.closest(".workflow").getBoundingClientRect();
          return box.bottom - clip.bottom;
        }), at).toBeLessThanOrEqual(0);
        expect(body.height, at).toBeGreaterThanOrEqual(56);
      }
    }
  });

  test("Stop stays in view while the panel scrolls at 200% text", async ({ page }) => {
    const gallery = await stage(page, "cleaning", [844, 390], LARGE_TEXT);
    const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeInViewport({ ratio: 1 });
    const panel = gallery.locator(".inspector");
    await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(stop).toBeInViewport({ ratio: 1 });
  });
});

test.describe("200% text", () => {
  for (const [width, height] of [[390, 844], [320, 640], [844, 390], [1280, 800]]) {
    test(`Home at ${width}×${height} breaks no word and overlaps no tab`, async ({ page }) => {
      const gallery = await stage(page, "ready", [width, height], LARGE_TEXT);
      const ways = gallery.getByRole("group", { name: "Ways to clean", exact: true }).getByRole("button");
      await expect(ways).toHaveCount(4);
      expect(await brokenWords(ways)).toEqual([]);
      const tabs = gallery.locator(".space-tabs > .ms-btn, .ms-tabbar > .ms-btn");
      await expect(tabs).toHaveCount(4);
      expect(await brokenWords(tabs)).toEqual([]);
      const boxes = await tabs.evaluateAll((all) => all.map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { left, right, top, bottom };
      }));
      for (const [index, box] of boxes.entries()) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        for (const other of boxes.slice(index + 1)) {
          const apart = box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top;
          expect(apart, JSON.stringify([box, other])).toBe(true);
        }
      }
    });
  }

  test("Ride along keeps clear of the floor picker", async ({ page }) => {
    for (const size of [[390, 844], [844, 390]]) {
      const gallery = await stage(page, "cleaning", size, LARGE_TEXT);
      const ride = await gallery.getByRole("button", { name: /^Ride along/u }).boundingBox();
      const floor = await gallery.getByRole("combobox", { name: "Choose floor" }).boundingBox();
      const apart = ride.x >= floor.x + floor.width || ride.y >= floor.y + floor.height;
      expect(apart, JSON.stringify([size, ride, floor])).toBe(true);
      expect(ride.x + ride.width).toBeLessThanOrEqual(size[0]);
    }
  });

  test("the open Map options panel ends above the sheet", async ({ page }) => {
    const gallery = await stage(page, "cleaning", [390, 844], LARGE_TEXT);
    const ride = gallery.getByRole("button", { name: /^Ride along/u });
    const options = gallery.getByRole("button", { name: "Map options", exact: true });
    await expect(ride).toBeVisible();
    await options.click();
    const panel = gallery.locator("[data-map-panel]");
    await expect(panel).toBeVisible();
    await expect(ride).toBeHidden();
    const [box, sheet] = [await panel.boundingBox(), await gallery.locator(".mobile-sheet").boundingBox()];
    expect(box.y + box.height).toBeLessThanOrEqual(sheet.y);
    await options.click();
    await expect(ride).toBeVisible();
  });
});

// Text can wrap correctly and still push a control underneath another one.
// Check the actual hit target, including the fixed edges of a scrolling panel.
async function reachable(control) {
  await expect(control).toBeInViewport({ ratio: 0.98 });
  await expect.poll(() => control.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const top = element.getRootNode().elementFromPoint(x + width / 2, y + height / 2);
    return element.contains(top);
  })).toBe(true);
}

test.describe("large text keeps actions reachable", () => {
  for (const size of [[390, 844], [1024, 600]]) {
    test(`Back keeps the focused shortcut in view at double text size ${size.join("×")}${size[0] < 768 ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await stage(page, "ready", size, LARGE_TEXT);
      const shortcut = gallery.getByRole("button", { name: /^Daily clean 3 rooms/ });
      await shortcut.scrollIntoViewIfNeeded();
      await shortcut.focus();
      await page.keyboard.press("Enter");
      await expect(gallery.getByRole("button", { name: "Done", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(shortcut).toBeFocused();
      await reachable(shortcut);
    });
  }

  for (const [height, inset] of [[568, 0], [714, 0], [714, 21]]) {
    test(`Map history returns focus above the tabs at double text size 320×${height}, inset ${inset} @mobile`, async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-10-30T12:00:00Z"));
      const gallery = await stage(page, "runs", [320, height], LARGE_TEXT);
      await gallery.evaluate((el, px) => el.style.setProperty("--safe-area-inset-bottom", `${px}px`), inset);
      await expect(gallery.locator(".week")).toContainText("3 cleans");
      const history = gallery.getByRole("button", { name: "Map history", exact: true });
      await history.press("Enter");
      await gallery.getByRole("button", { name: "Back to Activity" }).press("Enter");
      await expect(history).toBeFocused();
      await reachable(history);
      await expect.poll(async () => {
        const button = await history.boundingBox();
        const tabs = await gallery.locator(".ms-tabbar").boundingBox();
        return tabs.y - button.y - button.height;
      }).toBeGreaterThanOrEqual(-1);
    });
  }

  test("Skip to the panel shows its heading after a long scroll @mobile", async ({ page }) => {
    const gallery = await stage(page, "rooms-ready", [320, 568], LARGE_TEXT);
    const panel = gallery.locator(".inspector");
    const heading = panel.locator(".panel-heading h2");
    await expect(heading).toBeVisible();
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(heading).not.toBeInViewport();
    await gallery.getByRole("button", { name: "Skip to the panel" }).press("Enter");
    await expect(heading).toBeFocused();
    await reachable(heading);
  });

  test("a wrapped action bar leaves focused queue controls in view @mobile", async ({ page }) => {
    const gallery = await stage(page, "cleaning-live-queue", [320, 720]);
    const panel = gallery.locator(".inspector");
    const actions = panel.locator(".now-actions");
    await expect(actions.getByRole("button", { name: "Finish after this room" })).toBeVisible();
    const change = panel.getByRole("button", { name: /^Change / }).first();
    // Focus before the resized bar's first ResizeObserver notification.
    await change.evaluate((button, size) => {
      document.documentElement.style.setProperty("font-size", size, "important");
      button.focus();
      button.scrollIntoView({ block: "start" });
    }, LARGE_TEXT);
    await expect(change).toBeFocused();
    await expect.poll(async () => {
      const bar = await actions.boundingBox();
      return (await change.boundingBox()).y - (bar.y + bar.height);
    }).toBeGreaterThanOrEqual(-1);
    await reachable(change);
  });

  test("Home leaves the first action above the tabs at double text size", async ({ page }) => {
    const gallery = await stage(page, "ready", [320, 480], LARGE_TEXT);
    const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
    await reachable(clean);
    const action = await clean.boundingBox();
    expect(action.y + action.height).toBeLessThanOrEqual((await gallery.locator(".ms-tabbar").boundingBox()).y);
    await expect(gallery.getByRole("button", { name: /^Last clean/ })).toContainText("Finished");
  });

  for (const size of [[390, 844], [1024, 600]]) {
    test(`an idle robot away from its dock leaves Home actions tappable at ${size.join("×")}${size[0] < 768 ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await stage(page, "home-daily-summary", size, LARGE_TEXT);
      await gallery.evaluate(element => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: "idle" }));
      const panel = gallery.locator(".inspector");
      const dock = panel.getByRole("button", { name: "Send to dock", exact: true });
      await reachable(dock);
      await reachable(panel.locator("button.last-clean"));
      for (const name of ["Clean everything", "Choose rooms"]) {
        const action = panel.getByRole("button", { name, exact: true });
        await action.evaluate(element => element.scrollIntoView({ block: "center" }));
        await reachable(action);
        await reachable(dock);
      }
      await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
      await expect(panel.getByRole("heading", { name: "Choose rooms", exact: true })).toBeVisible();
    });
  }

  test("dragging the large-text panel down keeps the active controls on screen @mobile", async ({ page }) => {
    const gallery = await stage(page, "cleaning-progress", [320, 568], LARGE_TEXT);
    const panel = gallery.locator(".mobile-sheet");
    const grip = await panel.locator(".sheet-handle").boundingBox();
    const x = grip.x + grip.width / 2;
    expect(grip.height).toBeGreaterThanOrEqual(24);
    // Drag from the padding above the visible line.
    await page.mouse.move(x, grip.y + 2);
    await page.mouse.down();
    try {
      await page.mouse.move(x, 565, { steps: 6 });
      await expect(panel).toHaveClass(/dragging/u);
      for (const name of ["Pause", "Stop cleaning"]) {
        await reachable(panel.getByRole("button", { name, exact: true }));
      }
    } finally {
      await page.mouse.up();
    }
    await expect(panel).toHaveAttribute("data-detent", "peek");
    await reachable(panel.getByRole("button", { name: "Stop cleaning", exact: true }));
  });

  for (const size of [[320, 568], [390, 844], [1024, 600]]) {
    test(`Pause and Stop stay available throughout a clean at ${size.join("×")}`, async ({ page }) => {
      const gallery = await stage(page, "cleaning-progress", size, LARGE_TEXT);
      const panel = gallery.locator(".inspector");
      const stop = panel.getByRole("button", { name: "Stop cleaning", exact: true });
      const pause = panel.getByRole("button", { name: "Pause", exact: true });
      await reachable(stop);
      await reachable(pause);
      await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await reachable(stop);
      await reachable(pause);
      if (size[0] < 768) {
        await reachable(panel.getByRole("button", { name: "Activity", exact: true }));
        const floor = gallery.getByRole("combobox", { name: "Choose floor" });
        const options = gallery.getByRole("button", { name: "Map options", exact: true });
        const ride = gallery.getByRole("button", { name: "Ride along", exact: true });
        const [picker, menu] = await Promise.all([floor.boundingBox(), options.boundingBox()]);
        expect(picker.x + picker.width).toBeLessThanOrEqual(menu.x);
        for (const control of [options, ride, ...await gallery.locator(".camera-tools-float button:visible").all()]) {
          await reachable(control);
          const box = await control.boundingBox();
          expect(box.y + box.height).toBeLessThanOrEqual((await panel.boundingBox()).y);
        }
      }
    });
  }

  test("choose a room, reach the last room and the clean action, then change spaces", async ({ page }) => {
    for (const [width, height, font] of [
      [320, 480, "14px"], [390, 480, "16px"], [320, 480, LARGE_TEXT],
      [320, 568, LARGE_TEXT], [320, 640, "21px"], [375, 667, LARGE_TEXT], [390, 844, LARGE_TEXT],
    ]) {
      const gallery = await stage(page, "ready", [width, height], font);
      const panel = gallery.locator(".inspector");
      await reachable(panel.getByRole("button", { name: "Plans", exact: true }));
      await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
      if (height === 480 && font !== LARGE_TEXT) {
        // The first room must be discoverable above the tabs before scrolling.
        await reachable(panel.getByRole("checkbox", { name: "Kitchen", exact: true }));
      }
      const room = panel.getByRole("checkbox", { name: "Bedroom", exact: true });
      await room.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await reachable(room);
      await room.click();
      await expect(room).toBeChecked();
      const clean = panel.getByRole("button", { name: "Clean 1 room", exact: true });
      await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await reachable(clean);
      await panel.getByRole("button", { name: "Plans", exact: true }).click();
      await expect(panel.getByRole("heading", { name: "Plans", exact: true })).toBeInViewport();
      await panel.getByRole("button", { name: "Photos", exact: true }).click();
      await expect(panel.getByRole("heading", { name: "Photos", exact: true })).toBeInViewport();
    }
  });

  test("expanding a phone panel never makes it smaller", async ({ page }) => {
    const gallery = await stage(page, "rooms-ready", [320, 568], LARGE_TEXT);
    const panel = gallery.locator(".inspector");
    const half = (await panel.boundingBox()).height;
    const expand = panel.getByRole("button", { name: "Expand panel" });
    await expand.focus();
    await expand.press("Enter");
    await expect(panel).toHaveAttribute("data-detent", "full");
    await expect.poll(async () => (await panel.boundingBox()).height).toBeGreaterThan(half);
  });
});
