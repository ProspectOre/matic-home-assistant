import { expect, test } from "@playwright/test";
import { openMapView, settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, shimPointerCapture, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {

  test("keeps first-use supporting copy at AA contrast in light and dark themes", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const gallery = await loadGallery(page, { scenario: "ready" });
    await page.addScriptTag({
      type: "module",
      content: `
        import { createGalleryState, withGalleryRoomPreview } from "/map_studio_v4-review/review.js";
        const rooms = createGalleryState("rooms");
        const roomIds = ["room-a", "room-b"];
        window.__contrastGalleryStates = {
          preview: withGalleryRoomPreview({
            ...rooms,
            selection: {
              ...rooms.selection,
              roomIds,
              roomSettings: roomIds.map((roomId) => ({
                roomId,
                cleaningMode: "vacuum",
                coverageSetting: "standard",
              })),
            },
          }),
          empty: { ...rooms, selection: { ...rooms.selection, roomIds: [] } },
        };
      `,
    });

    const asLocator = (target) => (typeof target === "string" ? gallery.locator(target) : target);
    const contrastRatios = async (selector) => asLocator(selector).evaluateAll((elements) => {
      const channel = (value) => {
        const normalized = value / 255;
        return normalized <= 0.04045
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      // Computed transition colours may use oklab, not RGB. Let the browser
      // resolve CSS colours to sRGB before applying the WCAG luminance formula.
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const luminance = (color) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const rgb = context.getImageData(0, 0, 1, 1).data;
        return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
      };
      // Walk up to the first ancestor that actually paints a background, so
      // text that sits directly on a surface (.action-reason, .action-summary,
      // .now-detail) is measured against what it is really drawn over.
      const painted = (element) => {
        let node = element.closest("button, select") ?? element.parentElement;
        while (node && node !== document.body) {
          const color = getComputedStyle(node).backgroundColor;
          if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
          node = node.parentElement ?? node.getRootNode()?.host ?? null;
        }
        return "rgb(255, 255, 255)";
      };
      return elements.map((element) => {
        const foreground = luminance(getComputedStyle(element).color);
        const background = luminance(painted(element));
        return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
      });
    });
    // evaluateAll does not wait, and the Draw list renders in the lazily
    // loaded workflow chunk, so wait for the rows before measuring them.
    const expectContrast = async (selector) => {
      await asLocator(selector).first().waitFor();
      const ratios = await contrastRatios(selector);
      expect(ratios.length, `${selector} rendered`).toBeGreaterThan(0);
      expect(Math.min(...ratios), `${selector} contrast ${JSON.stringify(ratios)}`).toBeGreaterThanOrEqual(4.5);
    };
    const sweep = async () => {
      await gallery.evaluate((element) => element.setScenario("ready"));
      await expectContrast(".quick-actions .ms-row__body small");
      await expectContrast(gallery.getByRole("combobox", { name: "Choose floor" }));
      await gallery.evaluate((element) => {
        element.replaceWorkspaceState(window.__contrastGalleryStates.preview);
      });
      await expectContrast(".action-summary");
      await gallery.evaluate((element) => {
        element.replaceWorkspaceState(window.__contrastGalleryStates.empty);
      });
      await expectContrast(".action-reason");
      // Your areas' rows: the setting line and the warning line.
      await gallery.evaluate((element) => element.setScenario("areas-list"));
      // The row's lines have no role: select them inside the row's data hook.
      await expectContrast("[data-area-row] .ms-row__detail");
      await expectContrast("[data-area-row] .line");
      await gallery.evaluate((element) => element.setScenario("draw"));
      await expectContrast(".draw-hint");
      await gallery.evaluate((element) => { element.narrow = true; element.setScenario("rooms"); });
      await expectContrast(".sheet-grip .now-detail");
      await gallery.evaluate((element) => { element.narrow = false; });
    };

    await sweep();
    await gallery.evaluate((element) => {
      element.style.setProperty("--card-background-color", "#11181c");
      element.style.setProperty("--secondary-background-color", "#192126");
      element.style.setProperty("--primary-text-color", "#f1f5f7");
      element.style.setProperty("--secondary-text-color", "#a8b5bc");
      element.style.setProperty("--primary-color", "#42a5f5");
    });
    await sweep();
  });

  test("honors reduced motion and announces a fail-closed map transition", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await expect(gallery.locator(".mobile-sheet")).toHaveCSS("transition-duration", "0s");
    const mapLive = gallery.locator("matic-map-canvas-v4 [aria-live=polite]");
    await expect(mapLive).toContainText("Live map");

    await gallery.evaluate((element) => element.setScenario("transition"));
    // The canvas chip carries no live role; the shell's polite region announces
    // the status title change.
    await expect(gallery.locator("matic-map-canvas-v4 .map-message")).toContainText("Locating");
    // The shell's polite live region has no role or name, so the class is the only handle.
    await expect(gallery.locator(".root > .ms-sr-only[aria-live=polite]")).toHaveText("Locating");
    // Locating has no footer button; the sheet body gives
    // the reason once, under the heading, and the held cards point at it.
    await expect(gallery.getByRole("button", { name: "Finding the map" })).toHaveCount(0);
    await expect(gallery.locator("#home-reason")).toHaveText("Waiting for the robot to confirm which floor it is on.");
    await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true }))
      .toHaveAccessibleDescription("Waiting for the robot to confirm which floor it is on.");
    await expect(mapLive).toContainText("not available");
  });

  test("gives the map status overlay a readable surface", async ({ page }) => {
    // The overlay sits directly on the map, including the photo view, so it
    // needs its own background. It once inherited one from a shared rule that
    // also styled the toolbars; when that rule was replaced by a class, every
    // toolbar was updated and this was missed, and nothing failed because the
    // other assertions on .map-message only check presence and text.
    const gallery = await loadGallery(page, { scenario: "ha-offline" });
    const state = await snapshot(page);
    await gallery.evaluate((element, map) => element.replaceWorkspaceState({
      ...element.getWorkspaceSnapshot(), map: { ...map, available: false },
    }), state.map);
    const message = gallery.locator("matic-map-canvas-v4 .map-message");
    await expect(message).toBeVisible();
    const surface = await message.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        border: style.borderTopWidth,
        shadow: style.boxShadow,
      };
    });
    expect(surface.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(surface.border).not.toBe("0px");
    expect(surface.shadow).not.toBe("none");
  });

  test("uses a neutral map surface without a decorative glow", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await expect(gallery.locator(".map-root")).toHaveCSS("background-image", "none");
  });

  test("responds within one interaction budget and reads canvas geometry once per frame", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getBoundingClientRect;
      window.__canvasRectReads = 0;
      HTMLCanvasElement.prototype.getBoundingClientRect = function measuredBounds() {
        window.__canvasRectReads += 1;
        return original.call(this);
      };
    });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async (tag) => {
      await customElements.whenDefined(tag);
      const gallery = document.createElement(tag);
      gallery.controls = false;
      gallery.scenario = "ready";
      document.body.style.margin = "0";
      document.body.append(gallery);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.__canvasRectReads = 0;
    }, GALLERY_TAG);
    const gallery = page.locator(GALLERY_TAG);

    const geometryReads = await gallery.evaluate(async (element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const map = shell.shadowRoot.querySelector("matic-map-canvas-v4");
      window.__canvasRectReads = 0;
      map.shadowRoot.querySelector(".map-tools summary").click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return window.__canvasRectReads;
    });
    expect(geometryReads).toBeLessThanOrEqual(2);

    const response = await gallery.evaluate(async (element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const rooms = shell.shadowRoot.querySelector('[data-launcher="rooms"]');
      const started = performance.now();
      rooms.click();
      await shell.updateComplete;
      return {
        duration: performance.now() - started,
        workflow: element.getWorkspaceSnapshot().workflow,
      };
    });
    expect(response.workflow).toBe("rooms");
    expect(response.duration).toBeLessThan(100);
  });

  test("drags the sheet grip without re-reading canvas geometry", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await shimPointerCapture(page);
    await page.goto("/");
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getBoundingClientRect;
      window.__canvasRectReads = 0;
      HTMLCanvasElement.prototype.getBoundingClientRect = function measuredBounds() {
        window.__canvasRectReads += 1;
        return original.call(this);
      };
    });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(async (tag) => {
      await customElements.whenDefined(tag);
      const gallery = document.createElement(tag);
      gallery.controls = false;
      gallery.scenario = "ready";
      gallery.narrow = true;
      document.body.style.margin = "0";
      document.body.append(gallery);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, GALLERY_TAG);
    const gallery = page.locator(GALLERY_TAG);
    await expect(gallery.locator(".sheet-grip")).toBeVisible();

    // Dispatched from inside the page: every Playwright locator action walks
    // the DOM and measures elements (canvases included), which would be
    // counted against the app. A drag translates the sheet; only the
    // committed detent on release may relayout the canvas.
    const reads = await gallery.evaluate(async (element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const grip = shell.shadowRoot.querySelector(".sheet-grip");
      const bounds = grip.getBoundingClientRect();
      const x = bounds.left + 160;
      const y = bounds.top + 20;
      const touch = (type, clientY) => grip.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true, pointerId: 11, pointerType: "touch", isPrimary: true, button: 0, clientX: x, clientY,
      }));
      const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await frames();
      window.__canvasRectReads = 0;
      touch("pointerdown", y);
      for (let index = 1; index <= 20; index += 1) touch("pointermove", y - index * 8);
      await frames();
      const duringDrag = window.__canvasRectReads;
      const transform = shell.shadowRoot.querySelector(".mobile-sheet").style.transform;
      touch("pointerup", y - 160);
      await frames();
      return { duringDrag, transform, afterRelease: window.__canvasRectReads - duringDrag };
    });
    expect(reads.transform).toMatch(/translateY\(-\d+/);
    expect(reads.duringDrag, JSON.stringify(reads)).toBeLessThanOrEqual(2);
    await expect(gallery.locator(".mobile-sheet")).toHaveAttribute("data-detent", "full");
  });

  test("clears a drawn area reversibly and exposes official cleaning-mode wording", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    const before = await snapshot(page);
    expect(before.draw.circles.length).toBeGreaterThan(0);

    // Clear is a tool in the toolbar, undoable, so the
    // action bar carries only Cancel and the primary.
    await expect(gallery.locator(".action-bar").getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
    const clear = gallery.getByRole("toolbar", { name: "Draw area tools" }).getByRole("button", { name: "Clear", exact: true });
    await expect(clear).toBeEnabled();
    await clear.click();
    await expect.poll(async () => (await snapshot(page)).draw.circles.length).toBe(0);
    await expect(clear).toBeDisabled();
    await gallery.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).draw.circles.length)
      .toBe(before.draw.circles.length);

    await gallery.evaluate((element) => element.setScenario("rooms"));
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("rooms");
    const inspector = gallery.locator(".inspector");
    await expect(inspector.getByLabel(/^Cleaning mode for /)).toHaveCount(0);
    await inspector.getByRole("checkbox", { name: /^Kitchen/ }).check();
    // A selected room's own settings open from its row.
    await expect(inspector.getByLabel(/^Cleaning mode for /)).toHaveCount(0);
    await inspector.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    await expect(inspector.getByLabel(/^Cleaning mode for /)).toBeVisible();
    await expect(inspector.getByLabel(/^Cleaning mode for /)).toHaveValue("vacuum");
    const mode = inspector.getByLabel(/^Vacuum coverage for /);
    await expect(mode).toHaveValue("standard");
    await expect(mode.locator("option")).toHaveText(["Quick", "Optimal", "Heavy duty"]);
    await mode.selectOption("heavy_duty");
    const cleaningSystem = inspector.getByLabel(/^Cleaning mode for /);
    await cleaningSystem.selectOption("mop");
    await expect(mode).toHaveCount(0);
    await expect(inspector.getByRole("switch", { name: "Double-pass mopping" })).toBeVisible();
    await cleaningSystem.selectOption("vacuum_and_mop");
    await expect(mode).not.toHaveAttribute("aria-disabled", "true");
    await expect(mode).toHaveValue("heavy_duty");
  });

  test("selects a requested robot deterministically @household", async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const module = await import("/map_studio_v4-review/review.js");
      const adapter = new module.HassAdapter();
      const hass = {
        connected: true,
        language: "en",
        user: { id: "user", is_admin: true },
        states: {
          "vacuum.first": { state: "docked", attributes: { matic_entry_id: "entry-a", friendly_name: "First" } },
          "vacuum.second": { state: "idle", attributes: { matic_entry_id: "entry-b", friendly_name: "Second" } },
          "sensor.stale_entry": { state: "ready", attributes: { matic_entry_id: "not-a-robot" } },
        },
      };
      const first = adapter.project(hass, undefined, "entry-a");
      const second = adapter.project(hass, undefined, "entry-b");
      return {
        first: [first.entryKey, first.robotLabel],
        second: [second.entryKey, second.robotLabel],
        robots: second.robots.map((robot) => robot.label),
        robotCount: second.host.robotCount,
      };
    });
    expect(result).toEqual({
      first: ["entry-a", "First"],
      second: ["entry-b", "Second"],
      robots: ["First", "Second"],
      robotCount: 2,
    });
  });

  test("shows recharge-and-resume as charging with Stop still available", async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(async () => {
      const module = await import("/map_studio_v4-review/review.js");
      const adapter = new module.HassAdapter();
      const projection = adapter.project({
        connected: true,
        language: "en",
        user: { id: "user", is_admin: true },
        states: {
          "vacuum.first": {
            state: "docked",
            attributes: {
              matic_entry_id: "entry-a",
              friendly_name: "First",
              battery_level: 18,
              recharge_and_resume: true,
            },
          },
        },
      });
      const state = {
        ...module.createGalleryState("ready"),
        activity: projection.activity,
        batteryPercent: projection.batteryPercent,
      };
      return {
        activity: projection.activity,
        now: module.selectNowActions(state),
        canStart: module.canStartMotion(state),
      };
    });
    expect(result).toEqual({
      activity: "recharging",
      now: [{ id: "stop", enabled: true }],
      canStart: false,
    });

    const gallery = await loadGallery(page, { scenario: "recharging" });
    await expect(gallery).toContainText("Charging to resume");
    await expect(gallery).toContainText("18% battery");
    const stop = gallery.getByRole("button", { name: "Stop cleaning", exact: true });
    await expect(stop).toBeVisible();
    await expect(stop).toHaveText("Stop");
    await expect(stop).not.toHaveAttribute("aria-disabled", "true");
  });

  test("hides the robot selector when non-vacuum Matic entities have stale entry metadata", async ({ page }) => {
    await page.goto("/");
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate(() => {
      const panel = document.createElement("matic-map-panel-v0-4-0");
      panel.panel = { config: { entry_id: "entry-a" } };
      panel.hass = {
        connected: true,
        language: "en",
        user: { id: "user", is_admin: true },
        states: {
          "vacuum.first": { state: "docked", attributes: { matic_entry_id: "entry-a", friendly_name: "First" } },
          "sensor.stale_entry": { state: "ready", attributes: { matic_entry_id: "not-a-robot" } },
        },
      };
      document.body.append(panel);
    });
    await expect(page.getByLabel("Choose robot")).toHaveCount(0);
  });

  test("routes v0.4 copy through Home Assistant localization", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
      const strings = {
        map_studio_title: "Mapa Matic",
        v4_map_controls_help: "Controles del mapa",
        v4_how_to_move: "Cómo mover el mapa",
        v4_full_map: "Mapa completo",
        v4_trackpad: "Panel táctil",
        v4_trackpad_help: "Desplázate para mover · pellizca para ampliar · gira para rotar",
        v4_choose_rooms: "Elegir habitaciones",
        v4_action_clean_rooms: "Limpiar las habitaciones elegidas",
        v4_reason_clean_rooms_empty: "Elige al menos una habitación.",
        v4_map_workspace: "Espacio de trabajo del mapa",
        v4_robot_status_and_action: "Estado y acción del robot",
      };
      shell.localize = (key) => strings[key.split(".").at(-1)] || key;
      shell.requestUpdate();
    });
    await expect(gallery.getByRole("heading", { name: "Mapa Matic" })).toBeVisible();
    await expect(gallery.getByRole("complementary", { name: "Espacio de trabajo del mapa", exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Mapa completo" })).toBeVisible();
    const help = (await openMapView(gallery)).getByRole("button", { name: "Controles del mapa" });
    await help.click();
    await expect(gallery.getByRole("dialog", { name: "Cómo mover el mapa" }))
      .toContainText("Panel táctil");
    await expect(gallery.getByRole("dialog", { name: "Cómo mover el mapa" }))
      .toContainText("Desplázate para mover");
    await gallery.getByRole("dialog", { name: "Cómo mover el mapa" }).getByRole("button").press("Escape");
    // Action labels and their disabled reasons resolve through the same
    // localize hook, so a translated shell never mixes in English actions.
    await gallery.getByRole("button", { name: /^Elegir habitaciones/ }).click();
    const clean = gallery.getByRole("button", { name: "Limpiar las habitaciones elegidas" });
    await expect(clean).toHaveAttribute("aria-disabled", "true");
    await expect(clean).toHaveAccessibleDescription("Elige al menos una habitación.");
  });

  for (const translated of [false, true]) {
    for (const [scenario, selector, dialog] of [
      ["home-shortcuts", '[data-launcher^="open:plan:"] small'],
      ["plans", "[data-plan-row] .ms-row__detail"],
      ["plan-saved-intelligent", ".summary"],
      ["plan-edit-ordered", '[data-plan-edit-group="rooms"] > summary small'],
      ["plan-dirty", "#dialog-title", "discardDraft"],
    ]) {
      test(`RTL copy isolates ${scenario} with ${translated ? "Arabic translation" : "English fallback"}`, async ({ page }) => {
        const gallery = await loadGallery(page, { scenario });
        await settleWorkspace(gallery);
        await gallery.evaluate((element, { translated, dialog }) => {
          document.documentElement.dir = "rtl";
          const state = element.getWorkspaceSnapshot();
          element.replaceWorkspaceState({ ...state, locale: "ar", ...(dialog ? { dialog } : {}) });
          if (translated) {
            element.localize = (key) => {
              const name = key.split(".").at(-1);
              if (name === "v4_discard_title") return "تجاهل التغييرات؟";
              if (name === "v4_plan_rooms_selected") return "٣ من ١٢ محددة";
              if (name.startsWith("v4_plan_row_") || name.startsWith("v4_plan_summary_rooms")) return "٣ غرف · حوالي ٢٠ دقيقة";
              return key;
            };
          }
        }, { translated, dialog });
        const phrase = gallery.locator(selector).first();
        await expect(phrase).toBeVisible();
        await expect.poll(() => phrase.evaluate((element) =>
          getComputedStyle(element.querySelector("bdi") ?? element).direction,
        )).toBe(translated ? "rtl" : "ltr");
        if (translated) await expect(phrase).toContainText(/[غت٣]/u);
      });
    }
  }

  test("keeps the mobile map usable in RTL", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/");
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await page.addScriptTag({ url: "/map_studio_v4-review/review.js", type: "module" });
    await page.evaluate((tag) => {
      const gallery = document.createElement(tag);
      gallery.controls = false;
      gallery.scenario = "draw";
      gallery.narrow = true;
      document.body.style.margin = "0";
      document.body.append(gallery);
    }, GALLERY_TAG);
    const gallery = page.locator(GALLERY_TAG);
    await expect(gallery.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  });

  test("ignores a saved Classic preference and always starts the modern panel", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("matic-map-studio:preferred-frontend", "v3");
    });
    const fixtureInfo = await installPanelFixture(page, { moduleSource: "packaged" });
    const classicRequests = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/classic-must-not-load.js") classicRequests.push(request.url());
    });
    await page.evaluate(async (panelTag) => {
      await customElements.whenDefined(panelTag);
      const panel = window.__panelFixture.createPanel();
      panel.panel = { config: { classic_module_url: "/classic-must-not-load.js" } };
      window.__modernPanel = panel;
      document.body.append(panel);
      await panel.updateComplete;
    }, fixtureInfo.panelTag);
    await expect.poll(() => page.evaluate(() =>
      window.__modernPanel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");

    const result = await page.evaluate(() => ({
      savedPreference: localStorage.getItem("matic-map-studio:preferred-frontend"),
      modernShell: Boolean(window.__modernPanel.shadowRoot.querySelector("matic-map-shell-v4")),
      classicPanel: Boolean(window.__modernPanel.shadowRoot.querySelector("matic-map-panel-v0-3-1")),
    }));
    expect(result).toEqual({ savedPreference: "v3", modernShell: true, classicPanel: false });
    expect(classicRequests).toEqual([]);
    await page.evaluate(() => window.__modernPanel.remove());
  });
});
