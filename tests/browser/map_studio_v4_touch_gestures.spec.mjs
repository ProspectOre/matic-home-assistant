import { fitMap, selectMapView } from "./map_studio_v4_gallery.mjs";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { pointer, touchDrag, twoFingerPinch } from "./touch.mjs";
import { GALLERY_TAG, loadGallery, settleSheet, sheetSeam, shimPointerCapture, slowDrag, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 on touch @mobile", () => {
  test("the first touch drag navigates while optional annotations are still loading @mobile", async ({ page }) => {
    let requested;
    const chunkRequested = new Promise((resolve) => { requested = resolve; });
    let release;
    const stalled = new Promise((resolve) => { release = resolve; });
    let loaded;
    const chunkLoaded = new Promise((resolve) => { loaded = resolve; });
    await page.route("**/renderer-overlay-view-*.js", async (route) => {
      requested();
      await stalled;
      const response = await route.fetch();
      await route.fulfill({ response });
      loaded();
    });
    const gallery = await loadPhone(page, { scenario: "ready" });
    await requested;
    const canvas = gallery.locator(".scene-window");
    const cameraFitActive = () => gallery.locator("matic-map-canvas-v4")
      .evaluate((element) => element.rendererDiagnostics()?.fitActive);
    const before = await cameraFitActive();
    await touchDrag(page, canvas, slowDrag(48, 100, 100), { stepMs: 30 });
    await expect.poll(cameraFitActive).not.toBe(before);
    release();
    await chunkLoaded;
    await page.unroute("**/renderer-overlay-view-*.js");
  });

  test("keeps offline status above the bottom sheet", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ha-offline", narrow: true });
    const state = await snapshot(page);
    await gallery.evaluate((element, map) => element.replaceWorkspaceState({
      ...element.getWorkspaceSnapshot(), map: { ...map, available: false },
    }), state.map);
    await settleSheet(gallery);
    const message = await gallery.locator(".map-message").boundingBox();
    const sheet = await gallery.locator(".mobile-sheet").boundingBox();
    expect(message.y).toBeGreaterThanOrEqual(0);
    expect(message.y + message.height).toBeLessThan(sheet.y);
  });

  // Runs on the iPhone 15 and Pixel 7 projects only (tag-selected). The
  // gallery's narrow stage is a fixed 390x844 frame for the desktop harness;
  // on a device the shell must fill the real viewport instead.
  async function loadPhone(page, { scenario = "ready", dir = "ltr" } = {}) {
    await shimPointerCapture(page);
    await page.goto("/");
    await page.evaluate((direction) => { document.documentElement.dir = direction; }, dir);
    await page.addScriptTag({
      type: "module",
      content: 'import * as module from "/map_studio_v4-review/review.js"; window.__phoneModule = module;',
    });
    await page.evaluate(async ({ tag, selectedScenario }) => {
      await customElements.whenDefined(tag);
      const gallery = document.createElement(tag);
      gallery.controls = false;
      gallery.scenario = selectedScenario;
      gallery.narrow = true;
      document.body.style.margin = "0";
      document.body.append(gallery);
      await gallery.updateComplete;
      const stage = gallery.shadowRoot.querySelector(".stage");
      stage.style.blockSize = "100vh";
      stage.style.minBlockSize = "0";
      stage.style.maxInlineSize = "none";
    }, { tag: GALLERY_TAG, selectedScenario: scenario });
    const gallery = page.locator(GALLERY_TAG);
    await expect(gallery.locator(".mobile-sheet")).toBeVisible();
    return gallery;
  }

  async function replaceState(page, build) {
    // Retain the module in the page realm instead of creating a short-lived
    // dynamic-import promise for each state change in mobile Chromium.
    await page.evaluate(({ tag, source }) => {
      const module = window.__phoneModule;
      const build = new Function("module", "state", `return (${source})(module, state);`);
      const element = document.querySelector(tag);
      element.replaceWorkspaceState(build(module, element.getWorkspaceSnapshot()));
    }, { tag: GALLERY_TAG, source: build.toString() });
  }

  async function settlePhoneMap(gallery) {
    await gallery.evaluate(async (element) => {
      await element.updateComplete;
      const shell = element.shadowRoot.querySelector(".shell");
      await shell.updateComplete;
      const canvas = shell.shadowRoot.querySelector("matic-map-canvas-v4");
      await canvas.updateComplete;
    });
  }

  // The draw scenario ships with a saved outline; start every stroke test
  // from an empty draft so "nothing was painted" is unambiguous.
  const emptyDraw = (module) => {
    const draw = module.createGalleryState("draw");
    return { ...draw, draw: { ...draw.draw, circles: [], strokeCount: 0, dirty: false, redo: [] } };
  };

  async function sceneCentre(gallery) {
    const box = await gallery.locator(".scene-window").boundingBox();
    expect(box).not.toBeNull();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
  }

  const dispatch = (locator, event) => locator.dispatchEvent(event.type, event.init);

  test("moves the sheet between detents by dragging the grip", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "ready" });
    const sheet = gallery.locator(".mobile-sheet");
    const grip = gallery.locator(".sheet-grip");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await settleSheet(gallery);
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);

    await touchDrag(page, grip, slowDrag(-220), { stepMs: 40 });
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await expect(sheet).not.toHaveClass(/dragging/);
    await settleSheet(gallery);
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);

    await touchDrag(page, grip, slowDrag(220), { stepMs: 40 });
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await settleSheet(gallery);
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);

    await touchDrag(page, grip, slowDrag(220), { stepMs: 40 });
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    await settleSheet(gallery);
    await expect(gallery.locator("#sheet-panel")).toBeHidden();
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);
    expect(await sheet.evaluate((element) => element.style.transform)).toBe("");
  });

  test("lets a fast flick reach the next detent without covering the distance", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "ready" });
    const sheet = gallery.locator(".mobile-sheet");
    const grip = gallery.locator(".sheet-grip");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    const half = await settleSheet(gallery);
    // Give the synthetic input a browser-clock cadence: a Playwright call per event adds WebKit
    // IPC time to event.timeStamp and can turn a flick into a sub-threshold drag on CI.
    const fastFlick = async (points) => {
      const box = await grip.boundingBox();
      expect(box).not.toBeNull();
      await grip.evaluate((element, { points, left, top }) => {
        const pointerId = 11;
        const start = performance.now();
        const fire = (type, [x, y], elapsed) => {
          const event = new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: left + x,
            clientY: top + y,
          });
          Object.defineProperty(event, "timeStamp", { value: start + elapsed });
          element.dispatchEvent(event);
        };
        fire("pointerdown", points[0], 0);
        for (let index = 1; index < points.length; index += 1) {
          fire("pointermove", points[index], index * 16);
        }
        fire("pointerup", points.at(-1), (points.length - 1) * 16);
      }, { points, left: box.x, top: box.y });
    };

    // A third of half to full (about 35 px on an iPhone 15) is nowhere near full, but in 48 ms it is a flick.
    await gallery.getByRole("button", { name: "Expand panel", exact: true }).click();
    const step = Math.round(((await settleSheet(gallery)) - half) / 3);
    const flick = (sign) => [0, 1, 2, 3].map((index) => [160, 20 + (sign * step * index) / 3]);
    await sheet.getByRole("button", { name: "Collapse panel", exact: true }).click();
    await settleSheet(gallery);
    await fastFlick(flick(-1));
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await settleSheet(gallery);
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);

    // A flick down from full is one step, to half, never straight to peek.
    await fastFlick(flick(1));
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await settleSheet(gallery);
    // Dragging the same distance slowly snaps back to where it started.
    await touchDrag(page, grip, slowDrag(-step), { stepMs: 40 });
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });

  test("does not paint when a second finger lands during the arming delay", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    await replaceState(page, emptyDraw);
    await settlePhoneMap(gallery);
    const root = gallery.locator(".map-root");
    const { x, y } = await sceneCentre(gallery);

    await dispatch(root, pointer("pointerdown", 11, x - 20, y));
    await page.waitForTimeout(60);
    await dispatch(root, pointer("pointerdown", 12, x + 20, y));
    for (let step = 1; step <= 6; step += 1) {
      await page.waitForTimeout(16);
      await dispatch(root, pointer("pointermove", 11, x - 20 - step * 12, y));
      await dispatch(root, pointer("pointermove", 12, x + 20 + step * 12, y));
    }
    await dispatch(root, pointer("pointerup", 11, x - 92, y));
    await dispatch(root, pointer("pointerup", 12, x + 92, y));
    await page.waitForTimeout(200);
    const after = await snapshot(page);
    expect(after.draw.circles.length).toBe(0);
    expect(after.draw.strokeCount).toBe(0);
  });

  test("paints once a single finger has rested for the arming delay", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    await replaceState(page, emptyDraw);
    const root = gallery.locator(".map-root");
    const { x, y } = await sceneCentre(gallery);
    await dispatch(root, pointer("pointermove", 99, x, y));
    await page.waitForTimeout(50);
    const overlay = gallery.locator(".overlay-canvas");
    const beforePreview = await overlay.evaluate(canvas => canvas.toDataURL());
    const baseline = (await snapshot(page)).draw;

    await dispatch(root, pointer("pointerdown", 11, x, y));
    await page.waitForTimeout(150);
    await dispatch(root, pointer("pointermove", 11, x + 20, y));
    await page.waitForTimeout(16);
    await dispatch(root, pointer("pointermove", 11, x + 40, y));
    expect((await snapshot(page)).draw).toEqual(baseline);
    await expect.poll(
      async () => overlay.evaluate(canvas => canvas.toDataURL()),
      { timeout: 2_000 },
    ).not.toBe(beforePreview);
    expect((await snapshot(page)).draw).toEqual(baseline);
    await dispatch(root, pointer("pointerup", 11, x + 40, y));
    await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBeGreaterThan(0);
    const committed = (await snapshot(page)).draw;
    expect(committed.strokeCount).toBe(baseline.strokeCount + 1);
    expect(committed.undo).toHaveLength(baseline.undo.length + 1);
  });

  for (const authorityChange of ["generation", "coherence", "permission", "new draft"]) test(`drops an armed brush preview when ${authorityChange} changes`, async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    await replaceState(page, (module) => {
      const ready = module.createGalleryState("draw");
      return { ...ready, draw: { ...ready.draw,
        circles: [{ x: 1, y: 1, radius: .2 }], dirty: true, strokeCount: 3,
        undo: [[{ x: .7, y: .7, radius: .1 }]], redo: [[{ x: .8, y: .8, radius: .1 }]],
      } };
    });
    await settlePhoneMap(gallery);
    const root = gallery.locator(".map-root");
    const { x, y } = await sceneCentre(gallery);
    const baseline = (await snapshot(page)).draw;

    await dispatch(root, pointer("pointerdown", 11, x, y));
    await page.waitForTimeout(150);
    await dispatch(root, pointer("pointermove", 11, x + 24, y + 8));
    await page.waitForTimeout(16);
    await dispatch(root, pointer("pointermove", 11, x + 40, y + 14));
    const beforeAuthorityChange = (await snapshot(page)).draw;
    expect(beforeAuthorityChange).toEqual(baseline);

    // Keep the current draft intact for authority losses. A same-generation
    // draft replacement exercises the reducer's baseline identity fence.
    const mutate = authorityChange === "generation"
      ? (_module, state) => ({ ...state, generation: state.generation + 1 })
      : authorityChange === "coherence"
        ? (_module, state) => ({ ...state, coherence: "verifying" })
        : authorityChange === "permission"
          ? (_module, state) => ({ ...state, host: { ...state.host, robotConnected: false } })
          : (_module, state) => ({ ...state, draw: { ...state.draw, circles: [{ x: 1.2, y: 1, radius: .2 }] } });
    await replaceState(page, mutate);
    const retained = authorityChange === "new draft"
      ? { ...baseline, circles: [{ x: 1.2, y: 1, radius: .2 }] }
      : baseline;
    // Dispatch before Lit forwards the new state to the canvas. The reducer
    // must reject the old capture while the controller can still hold its
    // prior prop. The retained draft is not cleared to make the test pass.
    await dispatch(root, pointer("pointermove", 11, x + 64, y + 14));
    await dispatch(root, pointer("pointerup", 11, x + 64, y + 14));
    expect((await snapshot(page)).draw).toEqual(retained);
    await settlePhoneMap(gallery);
    expect((await snapshot(page)).draw).toEqual(retained);
  });

  for (const dirty of [false, true]) test(`pointer cancellation preserves ${dirty ? "dirty" : "clean"} draft history`, async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    const setBaseline = dirty ? (module) => {
      const ready = module.createGalleryState("draw");
      const state = { ...ready, draw: { ...ready.draw, circles: [], strokeCount: 0, dirty: false, redo: [] } };
      return { ...state, draw: { ...state.draw,
        circles: [{ x: 1, y: 1, radius: .2 }], dirty: true, strokeCount: 3,
        undo: [[{ x: .7, y: .7, radius: .1 }]], redo: [[{ x: .8, y: .8, radius: .1 }]],
      } };
    } : (module) => {
      const ready = module.createGalleryState("draw");
      return { ...ready, draw: { ...ready.draw, circles: [], strokeCount: 0, dirty: false, redo: [] } };
    };
    await replaceState(page, setBaseline);
    await settlePhoneMap(gallery);
    const root = gallery.locator(".map-root");
    const { x, y } = await sceneCentre(gallery);
    const baseline = (await snapshot(page)).draw;
    await dispatch(root, pointer("pointerdown", 11, x, y));
    await page.waitForTimeout(150);
    await dispatch(root, pointer("pointermove", 11, x + 35, y + 8));
    await page.waitForTimeout(30);
    expect((await snapshot(page)).draw).toEqual(baseline);
    await dispatch(root, pointer("pointercancel", 11, x + 35, y + 8));
    await settlePhoneMap(gallery);
    expect((await snapshot(page)).draw).toEqual(baseline);
  });

  // Finds a point over a room by tapping candidate spots and watching the
  // selection; the point is handed back unselected.
  async function findRoomPoint(page, gallery) {
    const root = gallery.locator(".map-root");
    const { box } = await sceneCentre(gallery);
    const candidates = [[0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.4, 0.4], [0.6, 0.6], [0.5, 0.5]];
    for (const [fx, fy] of candidates) {
      const x = box.x + box.width * fx;
      const y = box.y + box.height * fy;
      await dispatch(root, pointer("pointerdown", 11, x, y));
      await dispatch(root, pointer("pointerup", 11, x, y));
      await page.waitForTimeout(50);
      const ids = (await snapshot(page)).selection.roomIds;
      if (ids.length === 1) {
        await dispatch(root, pointer("pointerdown", 11, x, y));
        await dispatch(root, pointer("pointerup", 11, x, y));
        await expect.poll(async () => (await snapshot(page)).selection.roomIds).toEqual([]);
        return { x, y, roomId: ids[0] };
      }
    }
    throw new Error("no candidate point landed on a room");
  }

  test("selects a room on a tap under 7px and ignores a 20px drag", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "rooms" });
    await selectMapView(gallery, "2D photo");
    await fitMap(gallery);
    const root = gallery.locator(".map-root");
    const { x, y, roomId } = await findRoomPoint(page, gallery);

    // A 4px wobble is still a tap.
    await dispatch(root, pointer("pointerdown", 11, x, y));
    await page.waitForTimeout(30);
    await dispatch(root, pointer("pointermove", 11, x + 3, y + 2));
    await dispatch(root, pointer("pointerup", 11, x + 3, y + 2));
    await expect.poll(async () => (await snapshot(page)).selection.roomIds).toEqual([roomId]);

    // A 20px drag from the same spot pans; it must not toggle the room.
    await dispatch(root, pointer("pointerdown", 11, x, y));
    await page.waitForTimeout(30);
    await dispatch(root, pointer("pointermove", 11, x + 10, y + 5));
    await page.waitForTimeout(16);
    await dispatch(root, pointer("pointermove", 11, x + 20, y + 8));
    await dispatch(root, pointer("pointerup", 11, x + 20, y + 8));
    await page.waitForTimeout(150);
    expect((await snapshot(page)).selection.roomIds).toEqual([roomId]);
  });

  test("pinches the camera with two fingers without touching the drawn area", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    const root = gallery.locator(".map-root");
    const before = await snapshot(page);
    expect(before.draw.circles.length).toBeGreaterThan(0);
    const box = await root.boundingBox();
    const cx = box.width / 2;
    const cy = box.height * 0.4;

    await twoFingerPinch(page, root, { a: [cx - 30, cy], b: [cx + 30, cy] }, { a: [cx - 90, cy], b: [cx + 90, cy] });
    await expect.poll(async () => (await snapshot(page)).draw.zoomPercent).toBeGreaterThan(before.draw.zoomPercent);
    const after = await snapshot(page);
    expect(after.draw.circles).toEqual(before.draw.circles);
    expect(after.draw.strokeCount).toBe(before.draw.strokeCount);
  });

  test("does not commit an outline handle drag across an authority generation", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "draw" });
    await replaceState(page, (_module, state) => ({ ...state, draw: {
      ...state.draw,
      tool: "outline",
      outline: { points: [{ x: 1.5, y: 1.4 }, { x: 1.9, y: 1.6 }, { x: 1.8, y: 2 }], closed: true },
    } }));
    await settlePhoneMap(gallery);
    await gallery.getByRole("button", { name: "Points", exact: true }).click();
    const handle = gallery.locator(".zone-point:not(.zone-midpoint)").first();
    await expect(handle).toBeVisible();
    const bounds = await handle.boundingBox();
    const before = (await snapshot(page)).draw.outline;
    const target = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };

    await dispatch(handle, pointer("pointerdown", 11, target.x, target.y));
    await dispatch(handle, pointer("pointermove", 11, target.x + 8, target.y + 6));
    await expect.poll(async () => handle.boundingBox()).not.toEqual(bounds);
    await replaceState(page, (_module, state) => ({ ...state, generation: state.generation + 1 }));
    await dispatch(handle, pointer("pointerup", 11, target.x + 8, target.y + 6));

    expect((await snapshot(page)).draw.outline).toEqual(before);
    await settlePhoneMap(gallery);
    expect((await snapshot(page)).draw.outline).toEqual(before);
  });

  test("keeps the primary action, Stop, and every draw tool within thumb reach", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "rooms" });
    const reach = async (locator, label) => {
      const height = await page.evaluate(() => window.innerHeight);
      const box = await locator.boundingBox();
      expect(box, `${label} has a box`).not.toBeNull();
      const centre = box.y + box.height / 2;
      expect(centre, `${label} centre ${centre} of ${height}`).toBeGreaterThanOrEqual(height * 0.45);
    };
    await replaceState(page, (module) => {
      const rooms = module.createGalleryState("rooms");
      return { ...rooms, selection: { ...rooms.selection, roomIds: ["room-a", "room-b"] } };
    });
    await reach(gallery.locator(".action-bar").getByRole("button", { name: "Clean 2 rooms" }), "Clean rooms");

    await gallery.evaluate((element) => element.setScenario("cleaning"));
    await reach(gallery.locator(".now-bar").getByRole("button", { name: "Stop cleaning" }), "Stop");

    await gallery.evaluate((element) => element.setScenario("draw"));
    const tools = gallery.locator(".sheet-tools .draw-tools button");
    await expect(tools).toHaveCount(8);
    for (let index = 0; index < 8; index += 1) await reach(tools.nth(index), `draw tool ${index}`);
  });

  for (const width of [320, 390]) {
    test(`gives every visible button a 44px target at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      const gallery = await loadPhone(page, { scenario: "ready" });
      const showMore = gallery.getByRole("button", { name: "Expand panel" });
      const allowed = [];
      const undersized = [];
      const sweep = async (label) => {
        // Open the sheet fully so the panel's own buttons are on screen too.
        for (let step = 0; step < 2; step += 1) {
          if (await showMore.isEnabled()) await showMore.click();
        }
        const buttons = gallery.locator("button:visible");
        const count = await buttons.count();
        expect(count, `${label} renders buttons`).toBeGreaterThan(0);
        for (let index = 0; index < count; index += 1) {
          const button = buttons.nth(index);
          const box = await button.boundingBox();
          if (!box) continue;
          if (box.width < 44 || box.height < 44) {
            const name = await button.evaluate((element) => element.getAttribute("aria-label") || element.textContent.trim());
            if (allowed.some((pattern) => pattern.test(name))) continue;
            undersized.push(`${label}: "${name}" ${Math.round(box.width)}x${Math.round(box.height)}`);
          }
        }
      };
      await sweep("ready");
      for (const scenario of ["rooms", "draw", "cleaning", "history"]) {
        await gallery.evaluate((element, next) => element.setScenario(next), scenario);
        await sweep(scenario);
      }
      await replaceState(page, (module) => ({ ...module.createGalleryState("ready"), workflow: "plan" }));
      await sweep("plan");
      expect(undersized, undersized.join("\n")).toEqual([]);
    });
  }

  for (const dir of ["ltr", "rtl"]) {
    test(`never scrolls sideways at 320px in ${dir}`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 740 });
      const gallery = await loadPhone(page, { scenario: "ready", dir });
      const overflow = () => page.evaluate((tag) => {
        const gallery = document.querySelector(tag);
        const shell = gallery.shadowRoot.querySelector("matic-map-shell-v4");
        return {
          document: document.documentElement.scrollWidth,
          gallery: gallery.scrollWidth,
          root: shell.shadowRoot.querySelector(".root").scrollWidth,
        };
      }, GALLERY_TAG);
      const check = async (label) => {
        const widths = await overflow();
        for (const [key, value] of Object.entries(widths)) {
          expect(value, `${label} ${dir} ${key} width`).toBeLessThanOrEqual(320);
        }
      };
      await check("ready");
      for (const scenario of ["rooms", "draw", "history"]) {
        await gallery.evaluate((element, next) => element.setScenario(next), scenario);
        await check(scenario);
      }
      await replaceState(page, (module) => ({ ...module.createGalleryState("ready"), workflow: "plan" }));
      await check("plan");
    });
  }

  test("collapses a full sheet from the scrim without toggling a room", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "rooms" });
    await replaceState(page, (module) => {
      const rooms = module.createGalleryState("rooms");
      return { ...rooms, selection: { ...rooms.selection, roomIds: ["room-a"] } };
    });
    const sheet = gallery.locator(".mobile-sheet");
    const showMore = gallery.getByRole("button", { name: "Expand panel" });
    await expect(gallery.locator("matic-map-canvas-v4").getByRole("button", { name: "Collapse panel", exact: true })).toHaveCount(0);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await showMore.click();
    await expect(sheet).toHaveAttribute("data-detent", "full");
    const scrim = gallery.locator("matic-map-canvas-v4").getByRole("button", { name: "Collapse panel", exact: true });
    await expect(scrim).toBeVisible();
    // The center is occupied by the floor and view controls. Tap an exposed
    // map corner so the scrim, not a control, receives the pointer.
    await scrim.click({ position: { x: 4, y: 90 } });
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    await expect(scrim).toHaveCount(0);
    await page.waitForTimeout(150);
    expect((await snapshot(page)).selection.roomIds).toEqual(["room-a"]);
  });

  test("pads the sheet for the home indicator", async ({ page }) => {
    const gallery = await loadPhone(page, { scenario: "ready" });
    await gallery.evaluate((element) => element.style.setProperty("--safe-area-inset-bottom", "34px"));
    const sheet = gallery.locator(".mobile-sheet");
    await expect(sheet).toHaveCSS("padding-bottom", "34px");
    await gallery.evaluate((element) => element.style.setProperty("--safe-area-inset-bottom", "0px"));
    await expect.poll(async () => Number.parseFloat(await sheet.evaluate((element) => getComputedStyle(element).paddingBottom))).toBeLessThan(34);
  });

  test("settles instantly under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const gallery = await loadPhone(page, { scenario: "ready" });
    const sheet = gallery.locator(".mobile-sheet");
    await expect(sheet).toHaveCSS("transition-duration", "0s");
    await settleSheet(gallery);
    const grip = gallery.locator(".sheet-grip");
    await touchDrag(page, grip, slowDrag(-220), { stepMs: 40 });
    await expect(sheet).toHaveAttribute("data-detent", "full");
    const immediate = await sheet.evaluate((element) => new Promise((resolve) => {
      requestAnimationFrame(() => resolve(element.getBoundingClientRect().height));
    }));
    await page.waitForTimeout(400);
    const settled = await sheet.evaluate((element) => element.getBoundingClientRect().height);
    expect(Math.abs(immediate - settled)).toBeLessThanOrEqual(1);
    await expect.poll(() => sheetSeam(gallery)).toBeLessThanOrEqual(1);
  });
});
