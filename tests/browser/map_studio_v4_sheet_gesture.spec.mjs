import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

async function loadNarrowGallery(page, scenario = "ready", { compact = false, delayResize = false, initiallyHidden = false, portraitHeight = 844, fillStage = false } = {}) {
  const bundle = await build({
    stdin: {
      contents: 'export * from "./frontend/map-studio-v4-review/review";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  await page.route("**/sheet-gesture-review.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.setViewportSize(compact ? { width: 600, height: 390 } : { width: 390, height: portraitHeight });
  await page.addInitScript(({ delayResize }) => {
    if (delayResize) {
      const NativeResizeObserver = window.ResizeObserver;
      const pending = new Map();
      let held = true;
      window.releaseResizeObservers = () => {
        held = false;
        for (const [observer, entries] of pending) observer(entries);
        pending.clear();
      };
      window.ResizeObserver = class extends NativeResizeObserver {
        constructor(callback) {
          super((entries, observer) => {
            if (held) pending.set(() => callback(entries, observer), entries);
            else callback(entries, observer);
          });
        }
      };
    }
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }, { delayResize });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    await import("/sheet-gesture-review.js");
  });
  await page.evaluate(async ({ tag, scenario, compact, initiallyHidden, fillStage }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = scenario;
    gallery.narrow = true;
    document.body.style.margin = "0";
    if (initiallyHidden) gallery.style.display = "none";
    document.body.append(gallery);
    if (compact || fillStage) {
      const fill = new CSSStyleSheet();
      fill.replaceSync(".stage{block-size:100dvh!important;min-block-size:0!important;max-inline-size:none!important}");
      gallery.shadowRoot.adoptedStyleSheets = [...gallery.shadowRoot.adoptedStyleSheets, fill];
    }
  }, { tag: GALLERY_TAG, scenario, compact, initiallyHidden, fillStage });
  return page.locator(`${GALLERY_TAG} .mobile-sheet`);
}

async function dispatchTouchDrag(target, startY, endY) {
  await target.evaluate((element, { from, to }) => {
    const pointer = (type, clientY) => new PointerEvent(type, {
      bubbles: true,
      composed: true,
      pointerId: 7,
      pointerType: "touch",
      clientY,
      button: 0,
      timeStamp: performance.now(),
    });
    element.dispatchEvent(pointer("pointerdown", from));
    element.dispatchEvent(pointer("pointermove", to));
    element.dispatchEvent(pointer("pointerup", to));
  }, { from: startY, to: endY });
}

test.describe("Map Studio mobile sheet gesture ownership", () => {
  test("does not collapse the sheet when a downward drag starts on an interactive control", async ({ page }) => {
    const sheet = await loadNarrowGallery(page);
    await expect(sheet).toHaveAttribute("data-detent", "half");

    await page.locator(`${GALLERY_TAG} .sheet-body`).evaluate((body) => {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = "Synthetic interactive control";
      body.append(control);
    });
    await dispatchTouchDrag(
      page.locator(`${GALLERY_TAG} .sheet-body`).getByRole("button", { name: "Synthetic interactive control" }),
      100,
      170,
    );

    await expect(sheet).toHaveAttribute("data-detent", "half");
  });

  test("allows an intentional downward drag that starts on the sheet body", async ({ page }) => {
    const sheet = await loadNarrowGallery(page);
    await expect(sheet).toHaveAttribute("data-detent", "half");

    await dispatchTouchDrag(page.locator(`${GALLERY_TAG} .sheet-body`), 100, 170);

    await expect(sheet).toHaveAttribute("data-detent", "peek");
  });

  // A slow drag snaps to the nearest detent by the heights the sheet
  // controller computes. They must be the heights the CSS gives each detent,
  // or a release lands on a detent the finger was not nearest to.
  test("a slow drag released beside the midpoint of two detents rests on the nearer one, at its CSS height", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const sheet = await loadNarrowGallery(page);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    const { heights, releases } = await page.locator(`${GALLERY_TAG} .sheet-grip`).evaluate(async (grip) => {
      const sheetOf = () => grip.closest(".mobile-sheet");
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      let pointerId = 20;
      const pointer = (type, clientY) => new PointerEvent(type, {
        bubbles: true, composed: true, pointerId, pointerType: "touch", clientY, button: 0,
      });
      // A tap on the grip steps half, full, peek and back to half.
      const tap = async () => {
        pointerId += 1;
        const y = sheetOf().getBoundingClientRect().top + 10;
        grip.dispatchEvent(pointer("pointerdown", y));
        grip.dispatchEvent(pointer("pointerup", y));
        await frame();
      };
      const rest = () => ({ detent: sheetOf().dataset.detent, height: sheetOf().offsetHeight });
      const heights = { [rest().detent]: rest().height };
      for (let step = 0; step < 3; step += 1) {
        await tap();
        heights[rest().detent] = rest().height;
      }
      // The last two moves are one flick window (100 ms) apart at one point,
      // so the release has no velocity and snaps by distance alone.
      const release = async (target) => {
        while (sheetOf().dataset.detent !== "half") await tap();
        pointerId += 1;
        const startY = sheetOf().getBoundingClientRect().top + 10;
        const endY = startY + sheetOf().offsetHeight - target;
        grip.dispatchEvent(pointer("pointerdown", startY));
        await wait(150);
        grip.dispatchEvent(pointer("pointermove", endY));
        await wait(150);
        grip.dispatchEvent(pointer("pointermove", endY));
        grip.dispatchEvent(pointer("pointerup", endY));
        await frame();
        return rest();
      };
      const toFull = (heights.half + heights.full) / 2;
      const toPeek = (heights.peek + heights.half) / 2;
      const releases = [];
      for (const target of [toFull - 6, toFull + 6, toPeek + 6, toPeek - 6]) releases.push(await release(target));
      return { heights, releases };
    });
    expect(Object.keys(heights).sort()).toEqual(["full", "half", "peek"]);
    expect(heights.peek).toBeLessThan(heights.half);
    expect(heights.half).toBeLessThan(heights.full);
    expect(releases).toEqual([
      { detent: "half", height: heights.half },
      { detent: "full", height: heights.full },
      { detent: "half", height: heights.half },
      { detent: "peek", height: heights.peek },
    ]);
  });

  test("a downward swipe that starts on the pinned heading or notice steps the sheet down", async ({ page }) => {
    const sheet = await loadNarrowGallery(page);
    await page.evaluate((tag) => {
      const shell = document.querySelector(tag).shadowRoot.querySelector(".stage").firstElementChild;
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-notice", notice: { tone: "warning", key: "v4_notice_sample", fallback: "Swipe sample" } },
        bubbles: true,
        composed: true,
      }));
    }, GALLERY_TAG);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await dispatchTouchDrag(page.locator(`${GALLERY_TAG} .panel-heading h2`), 100, 170);
    await expect(sheet).toHaveAttribute("data-detent", "peek");

    await sheet.getByRole("button", { name: "Expand panel" }).press("Enter");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await dispatchTouchDrag(page.locator(`${GALLERY_TAG} [data-notice-slot] .notice-text`), 100, 170);
    await expect(sheet).toHaveAttribute("data-detent", "peek");
  });

  for (const [portraitHeight, textSize, owner] of [[640, 16, ".panel-top"], [480, 16, ".mobile-sheet"], [480, 28, ".mobile-sheet"]]) {
    test(`a swipe on the heading scrolls ${owner} back before it steps the sheet down at ${portraitHeight}px with ${textSize}px text @mobile`, async ({ page }) => {
      const sheet = await loadNarrowGallery(page, "rooms", { portraitHeight, fillStage: true });
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "px"; }, textSize);
      await page.evaluate((tag) => {
        const shell = document.querySelector(tag).shadowRoot.querySelector(".stage").firstElementChild;
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
          detail: { type: "set-notice", notice: { tone: "warning", key: "v4_notice_sample", fallback: "A tall notice. ".repeat(26) } },
          bubbles: true,
          composed: true,
        }));
      }, GALLERY_TAG);
      await expect(page.locator(`${GALLERY_TAG} [data-notice-slot]`)).toBeVisible();
      // Short screens and enlarged text need one scroller so the notice cannot
      // squeeze out the room list. With more space the heading scrolls separately.
      const top = page.locator(`${GALLERY_TAG} ${owner}`);
      const scrolled = await top.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return { scrollTop: element.scrollTop, overflow: element.scrollHeight - element.clientHeight };
      });
      expect(scrolled.overflow, `the tall notice makes ${owner} overflow`).toBeGreaterThan(0);
      expect(scrolled.scrollTop, `${owner} must scroll (overflow ${scrolled.overflow} px)`).toBeGreaterThan(0);
      await expect(page.locator(`${GALLERY_TAG} .sheet-body`)).toHaveJSProperty("scrollTop", 0);

      await dispatchTouchDrag(page.locator(`${GALLERY_TAG} .panel-heading h2`), 100, 170);
      await expect(sheet, `a swipe within a scrolled ${owner} must leave the sheet open`).toHaveAttribute("data-detent", "half");

      await top.evaluate((element) => { element.scrollTop = 0; });
      await dispatchTouchDrag(page.locator(`${GALLERY_TAG} .panel-heading h2`), 100, 170);
      await expect(sheet).toHaveAttribute("data-detent", "peek");
    });
  }

  // A scroller is a tab stop only for the keyboard (MS-AXE-02); it is not a
  // control, so a swipe that starts inside one still steps the sheet.
  test("a swipe that starts inside a pinned top that is a tab stop steps the sheet down @mobile", async ({ page }) => {
    // A space root has no Back, so a title that outgrows half a small
    // phone's sheet is a pinned top with nothing to Tab to.
    const sheet = await loadNarrowGallery(page, "plans");
    await page.locator(GALLERY_TAG).evaluate((element, long) => {
      element.localize = (key) => (key.endsWith(".v4_space_plans") ? long : key);
    }, "Plans for every room, custom area and floor of this home, ".repeat(5).trim());
    // A small phone: the regular sheet at half clips this pinned top. (A
    // landscape phone gets the compact sheet, which has no half.)
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator(`${GALLERY_TAG} .stage`).evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    await expect(page.locator(`${GALLERY_TAG} .panel-top`)).toHaveAttribute("tabindex", "0");
    const detent = await sheet.getAttribute("data-detent");
    await dispatchTouchDrag(page.locator(`${GALLERY_TAG} .panel-heading h2`), 100, 170);
    const lower = { full: "half", half: "peek" }[detent];
    expect(lower, `the sheet starts above peek (${detent})`).toBeDefined();
    await expect(sheet, "a downward swipe steps the sheet down").toHaveAttribute("data-detent", lower);
  });

  test("keeps the toast on the sheet's top edge while the handle is dragged", async ({ page }) => {
    const sheet = await loadNarrowGallery(page);
    await page.evaluate((tag) => {
      const shell = document.querySelector(tag).shadowRoot.querySelector(".stage").firstElementChild;
      shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-notice", notice: { tone: "success", key: "v4_notice_sample", fallback: "Drag sample" } },
        bubbles: true,
        composed: true,
      }));
    }, GALLERY_TAG);
    const toast = page.locator(`${GALLERY_TAG} [data-notice-toast]`);
    await expect(toast).toBeVisible();

    // Visibility can precede the sheet ResizeObserver updating the toast offset.
    // Wait for the resting geometry before measuring the drag frame by frame.
    await expect.poll(() => toast.evaluate(element => {
      const sheet = element.getRootNode().querySelector(".mobile-sheet");
      return Math.floor(sheet.getBoundingClientRect().top - element.getBoundingClientRect().bottom);
    })).toBe(7);
    const gaps = await page.locator(`${GALLERY_TAG} .sheet-grip`).evaluate(async (grip) => {
      const root = grip.getRootNode();
      const sheetBox = () => root.querySelector(".mobile-sheet").getBoundingClientRect();
      const toastBox = () => root.querySelector("[data-notice-toast]").getBoundingClientRect();
      const pointer = (type, clientY) => new PointerEvent(type, {
        bubbles: true, composed: true, pointerId: 9, pointerType: "touch", clientY, button: 0,
      });
      const gap = () => sheetBox().top - toastBox().bottom;
      const startY = sheetBox().top + 10;
      const measured = { rest: gap(), during: [] };
      grip.dispatchEvent(pointer("pointerdown", startY));
      for (const dy of [-80, 60, 160]) {
        grip.dispatchEvent(pointer("pointermove", startY + dy));
        await new Promise(requestAnimationFrame);
        measured.during.push(gap());
      }
      grip.dispatchEvent(pointer("pointercancel", startY + 160));
      return measured;
    });
    // At rest the toast sits half a rem, 7 px on Home Assistant's 14px root (plus the sheet height's sub-pixel ceil)
    // above the sheet, and it keeps that gap at every drag position.
    expect(gaps.rest).toBeGreaterThanOrEqual(7);
    expect(gaps.rest).toBeLessThan(8);
    expect(gaps.during.map((during) => Math.round(during - gaps.rest))).toEqual([0, 0, 0]);
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });

  test("the first compact action survives a delayed resize observation", async ({ page }) => {
    const sheet = await loadNarrowGallery(page, "rooms", { compact: true, delayResize: true });
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    const expand = sheet.getByRole("button", { name: "Expand panel", exact: true });
    await expand.focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await page.evaluate(() => window.releaseResizeObservers());
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await expect(sheet.getByRole("button", { name: "Collapse panel", exact: true })).toBeFocused();
  });

  test("a hidden first measurement waits for the visible size", async ({ page }) => {
    const sheet = await loadNarrowGallery(page, "rooms", { compact: true, delayResize: true, initiallyHidden: true });
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await page.locator(GALLERY_TAG).evaluate(async (gallery) => {
      gallery.style.display = "";
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      window.releaseResizeObservers();
    });
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    await sheet.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });

  test("detaching during a drag clears the gesture and restores sheet observation", async ({ page }) => {
    const sheet = await loadNarrowGallery(page);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    const result = await page.locator(GALLERY_TAG).locator(".sheet-grip").evaluate(async (grip) => {
      const shell = grip.getRootNode().host;
      const parent = shell.parentElement;
      const sheet = grip.closest(".mobile-sheet");
      const pointer = (type, clientY) => new PointerEvent(type, {
        bubbles: true, composed: true, pointerId: 9, pointerType: "touch", clientY, button: 0,
      });
      grip.dispatchEvent(pointer("pointerdown", 100));
      grip.dispatchEvent(pointer("pointermove", 150));
      const dragged = sheet.style.transform;
      shell.remove();
      const cleared = sheet.style.transform;
      shell.requestUpdate();
      await shell.updateComplete;
      parent.append(shell);
      await shell.updateComplete;
      grip.dispatchEvent(pointer("pointerdown", 100));
      grip.dispatchEvent(pointer("pointerup", 100));
      await shell.updateComplete;
      return { dragged, cleared, detent: sheet.dataset.detent };
    });
    expect(result.dragged).not.toBe("");
    expect(result.cleared).toBe("");
    expect(result.detent).toBe("full");
    await expect.poll(() => sheet.evaluate((element) => {
      const canvas = element.getRootNode().querySelector("matic-map-canvas-v4");
      return Number.parseInt(canvas.style.getPropertyValue("--map-sheet-offset"), 10) === Math.ceil(element.getBoundingClientRect().height);
    })).toBe(true);
  });

  test("a view change sets the sheet height without a transition; a detent step still animates", async ({ page }) => {
    const sheet = await loadNarrowGallery(page, "plan-saved-intelligent");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    // Each change is made and read in one task, once the shell has rendered
    // it, so a 180 ms transition cannot finish before it is counted.
    const heightTransitions = (change) => page.evaluate(async ({ tag, change }) => {
      const gallery = document.querySelector(tag);
      const shell = gallery.shadowRoot.querySelector(".stage").firstElementChild;
      const sheet = shell.shadowRoot.querySelector(".mobile-sheet");
      if (change === "settings") {
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
          detail: { type: "open-workflow", workflow: "robot" },
          bubbles: true,
          composed: true,
        }));
      } else {
        sheet.querySelector('.sheet-grip > button:last-child').click();
      }
      await gallery.updateComplete;
      await shell.updateComplete;
      return {
        detent: sheet.dataset.detent,
        // Engines report the logical block-size as the physical height.
        running: sheet.getAnimations()
          .filter((animation) => ["block-size", "height"].includes(animation.transitionProperty)).length,
      };
    }, { tag: GALLERY_TAG, change });

    // Robot settings opens the sheet to full: the view, not the user, moved it,
    // so it lands at once and leaves nothing running under the next click.
    expect(await heightTransitions("settings")).toEqual({ detent: "full", running: 0 });
    // A step the user asks for still eases between detents.
    expect(await heightTransitions("step")).toEqual({ detent: "half", running: 1 });
  });

  test("More actions, which takes Edit's place under the pointer, changes colour without a fade", async ({ page }) => {
    await loadNarrowGallery(page, "plan-saved-intelligent");
    const edit = page.locator(GALLERY_TAG).getByRole("button", { name: "Edit Daily clean", exact: true });
    await edit.hover();
    await edit.click();
    const more = page.locator(GALLERY_TAG).getByRole("button", { name: "More actions", exact: true });
    await expect(more).toBeVisible();
    // A colour fade started by the button appearing under a still pointer
    // would still be running under the next click.
    expect(await more.evaluate((button) => getComputedStyle(button).transitionDuration.split(", ")
      .every((duration) => duration === "0s"))).toBe(true);
  });
});

test("the draw sheet keeps its task and controls visible at tablet width @mobile", async ({ page }) => {
  const sheet = await loadNarrowGallery(page, "draw", { portraitHeight: 1200, fillStage: true });
  await page.setViewportSize({ width: 800, height: 1200 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "14px"; });

  const title = sheet.getByRole("heading", { name: "Draw an area", exact: true });
  const tools = sheet.getByRole("toolbar", { name: "Draw area tools" });
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(title).toBeVisible();
  await expect(tools).toBeVisible();
  const hint = sheet.locator(".draw-hint");
  await expect(hint).toBeVisible();
  const heading = await title.boundingBox();
  expect((await hint.boundingBox()).y).toBeGreaterThanOrEqual(heading.y + heading.height);
  const buttons = await tools.getByRole("button").evaluateAll((controls) =>
    controls.map((control) => control.getBoundingClientRect().toJSON()));
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.every(({ width, height }) => width >= 44 && height >= 44)).toBe(true);

  await sheet.getByRole("button", { name: "Expand panel" }).press("Enter");
  await expect(title).toHaveCount(1);
  await expect(title).toBeVisible();
  await expect(tools).toBeVisible();
});

test("@mobile Draw at peek shows info and warning once beside the tools", async ({ page }) => {
  const sheet = await loadNarrowGallery(page, "draw");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  const slot = sheet.locator("[data-notice-slot]");
  const toast = page.locator(`${GALLERY_TAG} [data-notice-toast]`);
  for (const tone of ["info", "warning"]) {
    await sheet.evaluate((element, noticeTone) => {
      element.getRootNode().host.dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-notice", notice: { tone: noticeTone, key: "v4_notice_sample", fallback: `Draw ${noticeTone}` } },
        bubbles: true,
        composed: true,
      }));
    }, tone);
    await expect(slot).toBeVisible();
    await expect(slot).toContainText(`Draw ${tone}`);
    await expect(toast).toBeHidden();
  }
});

test("800px stacked map handle drag leaves no native selection", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/map-studio-v4-stage-frame#steps=ready");
  await page.locator("html[data-stage-ready]").waitFor({state:"attached"});
  const sheet = page.locator(".mobile-sheet");
  const handle = sheet.locator(".sheet-handle");
  await expect(handle).toBeVisible();
  const before = await sheet.getAttribute("data-detent");
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 2);
  await page.mouse.down();
  await page.mouse.move(x + 8, Math.max(5, box.y - 330), { steps: 18 });
  await page.mouse.up();
  await expect(sheet).not.toHaveAttribute("data-detent", before);
  expect(await page.evaluate(() => document.getSelection().isCollapsed)).toBe(true);
  await page.screenshot({path:test.info().outputPath("after-drag.png")});
});
