import { expect, test } from "@playwright/test";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas, spaceTab } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio v0.4 foundation", () => {
  test("loads a space's tools on first open and diagnostics only when requested", async ({ page }) => {
    const workflowRequests = [];
    const diagnosticsRequests = [];
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/chunks/activity-space-*.js", async (route) => {
      await held;
      await route.continue();
    });
    page.on("request", (request) => {
      if (request.url().includes("/chunks/activity-space-")) workflowRequests.push(request.url());
      if (request.url().includes("/chunks/diagnostics-panel-")) diagnosticsRequests.push(request.url());
    });
    // Nothing pinned: home shortcuts render from the Home chunk,
    // so a home with shortcuts loads it; a home without them does not.
    const gallery = await loadGallery(page, { scenario: "home-unpinned" });
    await expect(gallery.locator("#workspace-title")).toBeAttached();
    expect(workflowRequests).toHaveLength(0);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "history" });
    }, GALLERY_TAG);
    await expect(gallery.getByRole("complementary", { name: "Cleaning panel" }).getByRole("status")).toContainText("Loading…");
    release();
    await expect(gallery.getByRole("group", { name: "Mapped floors" })).toBeVisible();
    expect(workflowRequests).toHaveLength(1);
    expect(diagnosticsRequests).toHaveLength(0);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "none" });
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "history" });
    }, GALLERY_TAG);
    await expect(gallery.getByRole("group", { name: "Mapped floors" })).toBeVisible();
    expect(workflowRequests).toHaveLength(1);

    await page.evaluate((tag) => {
      const element = document.querySelector(tag);
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "none" });
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "robot" });
    }, GALLERY_TAG);
    // Robot settings load the diagnostics as their row opens.
    const diagnostics = gallery.getByRole("button", { name: /^Map details/ });
    await expect(diagnostics).toHaveAttribute("aria-expanded", "false");
    expect(diagnosticsRequests).toHaveLength(0);
    await diagnostics.click();
    await expect(gallery.locator("matic-map-diagnostics-v4")).toBeVisible();
    expect(diagnosticsRequests).toHaveLength(1);
  });

  for (const narrow of [false, true]) {
    test(`Draw ${narrow ? "on a phone" : "at desktop width"} shows Loading until its tools are ready${narrow ? " @mobile" : ""}`, async ({ page }) => {
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      await page.route("**/chunks/outline-editor-*.js", async (route) => {
        await held;
        await route.continue();
      });
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      const viewsLoaded = page.waitForResponse((response) => /\/chunks\/plans-space-[^/]+\.js/u.test(response.url()) && response.ok());
      await gallery.evaluate((element) => element.setScenario("draw"));
      await viewsLoaded;
      await page.evaluate(() => customElements.whenDefined("matic-plans-space-v4"));
      const toolbar = gallery.getByRole("toolbar", { name: "Draw area tools" });
      const loading = gallery.locator(".loading[role=status]", { hasText: "Loading…" });
      await expect(toolbar).toHaveCount(0);
      await expect(loading).toHaveCount(1);
      // A phone's draw sheet rests at peek: the line sits by the tools it is about.
      await expect(loading).toBeInViewport();
      const map = gallery.locator(".map-root");
      const drawBefore = await gallery.evaluate((element) => JSON.stringify(element.getWorkspaceSnapshot().draw));
      await map.click();
      await map.press("d");
      await map.press("Enter");
      expect(await gallery.evaluate((element) => JSON.stringify(element.getWorkspaceSnapshot().draw))).toBe(drawBefore);
      release();
      await expect(loading).toHaveCount(0);
      await expect(toolbar).toBeVisible();
      await expect(toolbar.getByRole("button", { name: "Points" })).toBeEnabled();
      await map.focus();
      await map.press("d");
      await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().draw.tool)).toBe("paint");
    });
  }

  // A failed import is final for the page in every engine, so Try again
  // reloads; the failure shows where the workflow is looked at, once.
  const views = {
    rooms: (gallery) => gallery.getByRole("list", { name: "Rooms to clean" }),
    draw: (gallery) => gallery.getByRole("toolbar", { name: "Draw area tools" }),
    robot: (gallery) => gallery.getByRole("button", { name: /^Map details/ }),
    history: (gallery) => gallery.getByRole("group", { name: "Mapped floors" }),
  };
  for (const [chunk, workflow, narrow] of [
    ["home-space", "rooms", false],
    ["plans-space", "draw", false],
    ["plans-space", "draw", true],
    ["activity-space", "history", false],
    ["draw-tools", "draw", false],
    ["draw-tools", "draw", true],
    ["outline-editor", "draw", false],
    ["outline-editor", "draw", true],
    ["diagnostics-panel", "robot", false],
    ["robot-settings", "robot", false],
  ]) {
    test(`a ${chunk} chunk that fails in ${workflow}${narrow ? " on a phone" : ""} says so once, and Try again reloads into it${narrow ? " @mobile" : ""}`, async ({ page }) => {
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      const pattern = `**/chunks/${chunk}-*.js`;
      await page.route(pattern, (route) => route.abort());
      await page.goto("/map-studio-v4-audit");
      const gallery = page.locator(GALLERY_TAG);
      await gallery.evaluate((element, [selected, phone]) => {
        element.narrow = phone;
        element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: selected });
      }, [workflow, narrow]);
      // The diagnostics load as robot settings' row opens.
      if (chunk === "diagnostics-panel") await gallery.getByRole("button", { name: /^Map details/ }).click();
      const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
      await expect(failure).toHaveCount(1);
      await expect(failure).toBeInViewport();
      await expect(gallery.locator(".loading[role=status]", { hasText: "Loading…" })).toHaveCount(0);
      if (workflow === "draw") {
        await expect(gallery.getByRole("toolbar", { name: "Draw area tools" })).toHaveCount(0);
        const drawBefore = await gallery.evaluate((element) => JSON.stringify(element.getWorkspaceSnapshot().draw));
        const map = gallery.locator(".map-root");
        await map.click();
        await map.press("d");
        await map.press("Enter");
        expect(await gallery.evaluate((element) => JSON.stringify(element.getWorkspaceSnapshot().draw))).toBe(drawBefore);
      }

      await page.unroute(pattern);
      await Promise.all([
        page.waitForEvent("load"),
        failure.getByRole("button", { name: "Try again" }).click(),
      ]);
      // The reload lands in the workflow Try again was pressed in.
      await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe(workflow);
      // A phone's draw sheet rests at peek, with the workflow body below it.
      await expect(views[workflow](gallery)).toBeAttached();
      if (!narrow) await expect(views[workflow](gallery)).toBeVisible();
      if (chunk === "plans-space" && workflow === "draw") {
        await expect(gallery.getByRole("toolbar", { name: "Draw area tools" }).getByRole("button", { name: "Points" })).toBeEnabled();
      }
      if (chunk === "diagnostics-panel") {
        await views.robot(gallery).click();
        await expect(gallery.getByRole("button", { name: "Copy summary" })).toBeVisible();
      }
      await expect(failure).toHaveCount(0);
      expect(await page.evaluate(() => sessionStorage.length), "the resume marker lasts one reload").toBe(0);
    });
  }

  // The shell loads and builds the outline editor, so a constructor that
  // throws is a failure it says, not a map that ignores taps.
  for (const narrow of [false, true]) {
    test(`an outline editor that cannot be built says so in Draw${narrow ? " on a phone @mobile" : ""}`, async ({ page }) => {
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      await page.route("**/chunks/outline-editor-*.js", (route) => route.fulfill({
        contentType: "text/javascript",
        body: "export class OutlineEditor { constructor() { throw new Error(\"synthetic\"); } }",
      }));
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await gallery.evaluate((element) => element.setScenario("draw"));
      const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
      await expect(failure).toHaveCount(1);
      await expect(failure.getByRole("button", { name: "Try again" })).toBeInViewport();
    });
  }

  test("a run history chunk that fails keeps the problem's own text colour", async ({ page }) => {
    await page.route("**/chunks/run-history-*.js", (route) => route.abort());
    await page.goto("/map-studio-v4-audit");
    const gallery = page.locator(GALLERY_TAG);
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "runs" });
    });
    const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    await expect(failure).toHaveCount(1);
    // The workflow panel keeps the primary colour on its danger tint, so the line inherits it.
    const colours = await failure.evaluate((alert) => [getComputedStyle(alert).color, getComputedStyle(alert.querySelector("p")).color]);
    expect(colours[1]).toBe(colours[0]);
  });

  test("only Draw needs the outline editor", async ({ page }) => {
    const outlineRequests = [];
    page.on("request", (request) => {
      if (request.url().includes("/chunks/outline-editor-")) outlineRequests.push(request.url());
    });
    await page.route("**/chunks/outline-editor-*.js", (route) => route.abort());
    const gallery = await loadGallery(page, { scenario: "ready" });
    const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "plans" });
    });
    await expect(gallery.getByRole("button", { name: "Create a plan" })).toBeVisible();
    await expect(failure).toHaveCount(0);
    expect(outlineRequests).toHaveLength(0);

    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "draw" });
    });
    await expect(failure).toHaveCount(1);
  });

  test("Try again in Draw reloads into Draw, and Back works as after a fresh entry @safety", async ({ page }) => {
    const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
    const panel = page.locator(fixture.panelTag);
    const snapshot = () => page.evaluate((tag) => {
      const state = document.querySelector(tag)?.getWorkspaceSnapshot();
      return { workflow: state?.workflow, ready: state?.map.available === true };
    }, fixture.panelTag);
    const mount = () => page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await mount();
    await expect.poll(snapshot).toEqual({ workflow: "none", ready: true });
    const entryLength = await page.evaluate(() => history.length);

    await page.route("**/chunks/outline-editor-*.js", (route) => route.abort());
    // Clean custom area opens Your areas, whose New area opens Draw.
    await openCustomAreas(panel);
    await panel.getByRole("button", { name: "New area", exact: true }).click();
    const failure = panel.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    await expect(failure).toHaveCount(1);
    expect(await page.evaluate(() => history.length)).toBe(entryLength + 2);

    await page.unroute("**/chunks/outline-editor-*.js");
    await Promise.all([
      page.waitForEvent("load"),
      failure.getByRole("button", { name: "Try again" }).click(),
    ]);
    await fixture.remount();
    await mount();
    await expect.poll(snapshot).toEqual({ workflow: "draw", ready: true });
    await expect(panel.getByRole("toolbar", { name: "Draw area tools" })).toBeVisible();
    await expect(failure).toHaveCount(0);
    expect(await page.evaluate(() => history.length), "no layer entry is left behind").toBe(entryLength + 2);

    await page.evaluate(() => history.back());
    await expect.poll(snapshot).toEqual({ workflow: "areas", ready: true });
    await page.evaluate(() => history.back());
    await expect.poll(snapshot).toEqual({ workflow: "plans", ready: true });
    expect(await page.evaluate(() => history.state?.maticMapLayer?.depth), "the page's own entry is the root").toBe(0);
  });

  // A reload loses the draft, so Try again asks first, as Back does.
  test("Try again with an unsaved area asks before the reload discards it @safety", async ({ page }) => {
    await page.route("**/chunks/outline-editor-*.js", (route) => route.abort());
    await page.goto("/map-studio-v4-audit");
    const gallery = page.locator(GALLERY_TAG);
    const draft = () => gallery.evaluate((element) => {
      const { workflow, draw } = element.getWorkspaceSnapshot();
      return { workflow, dirty: draw.dirty };
    });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state, workflow: "draw", draw: { ...state.draw, dirty: true } });
    });
    const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    const retry = failure.getByRole("button", { name: "Try again" });
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await page.evaluate(() => { window.__samePage = true; });

    await retry.click();
    await expect(dialog).toBeVisible();
    // A Draw draft's primary is Name and save, so the dialog offers no Save.
    await expect(dialog.getByRole("button", { name: "Save" }), "a Draw draft has no Save").toHaveCount(0);
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(retry, "Keep editing hands focus back to Try again").toBeFocused();
    expect(await draft()).toEqual({ workflow: "draw", dirty: true });
    expect(await page.evaluate(() => window.__samePage), "Keep editing must not reload").toBe(true);

    await page.unroute("**/chunks/outline-editor-*.js");
    await retry.click();
    await Promise.all([
      page.waitForEvent("load"),
      dialog.getByRole("button", { name: "Discard" }).click(),
    ]);
    await expect.poll(draft).toEqual({ workflow: "draw", dirty: false });
    await expect(gallery.getByRole("toolbar", { name: "Draw area tools" })).toBeVisible();
    await expect(failure).toHaveCount(0);
  });

  // The draw tools are startup code, so an area draft can be dirty while the
  // views chunk failed; the shell's own discard dialog still guards it.
  test("browser Back asks before discarding an area drawn while the workflow views failed @safety", async ({ page }) => {
    const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
    const panel = page.locator(fixture.panelTag);
    const draft = () => page.evaluate((tag) => {
      const { workflow, draw } = document.querySelector(tag).getWorkspaceSnapshot();
      return { workflow, dirty: draw.dirty };
    }, fixture.panelTag);
    await page.route("**/chunks/plans-space-*.js", (route) => route.abort());
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await spaceTab(panel, "Plans").click();
    await expect(panel.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." })).toHaveCount(1);
    // Plans failed, so its Custom areas row and Your areas' New area are
    // opened as they would open their places.
    for (const detail of [{ type: "open-workflow", workflow: "areas" }, { type: "open-workflow", workflow: "draw" }, { type: "mark-draft", strokeDelta: 1 }]) {
      await page.evaluate(({ tag, detail }) => {
        document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
          detail,
          bubbles: true,
          composed: true,
        }));
      }, { tag: fixture.panelTag, detail });
    }
    await expect.poll(draft).toEqual({ workflow: "draw", dirty: true });

    await page.evaluate(() => history.back());
    const dialog = panel.getByRole("dialog", { name: "Discard changes?" });
    await expect(dialog).toBeVisible();
    // A new area's draft says it is lost for good.
    await expect(dialog).toContainText("This new area hasn't been saved, and discarding it can't be undone.");
    await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeVisible();
    await dialog.getByRole("button", { name: "Discard" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(draft).toEqual({ workflow: "areas", dirty: false });
  });

  // One saved two-room plan, as Home Assistant's plan catalog sends it.
  const dailyPlanCatalog = () => {
    const rooms = ["kitchen", "hall"].map((id, index) => ({
      room_id: id, name: id === "kitchen" ? "Kitchen" : "Hall",
      boundary: [[index * 6, 0], [index * 6 + 6, 0], [index * 6 + 6, 5], [index * 6, 5]],
    }));
    const planRooms = rooms.map((room) => ({ room_id: room.room_id, cleaning_mode: "vacuum", coverage_setting: "standard" }));
    return {
      rooms,
      selected_plan: "daily",
      plans: [{
        id: "daily", name: "Daily", enabled: true, run_behavior: "ordered", rooms: planRooms,
        room_order: planRooms.map((room) => room.room_id), return_to_base: true,
        finish_current_room: false, finish_current_room_threshold: 50,
      }],
    };
  };

  // Plan and area writes load on the first save; a failed load is that
  // write's own failure and leaves nothing pending.
  test("Save shows the plan save failure when the writes fail to load @safety", async ({ page }) => {
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialPlanCatalog: dailyPlanCatalog() });
    const panel = page.locator(fixture.panelTag);
    const state = () => page.evaluate((tag) => {
      const { command, planDraft } = document.querySelector(tag).getWorkspaceSnapshot();
      return { command, dirty: planDraft.dirty };
    }, fixture.panelTag);
    await page.route("**/chunks/catalog-writes-*.js", (route) => route.abort());
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await openPlanPicker(panel);
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await page.evaluate((tag) => {
      document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "set-plan-view", view: "edit" }, bubbles: true, composed: true,
      }));
    }, fixture.panelTag);
    await panel.locator('[data-plan-edit-group="rooms"] summary').click();
    await panel.getByRole("list", { name: "Rooms", exact: true }).getByRole("checkbox").first().uncheck();
    const save = panel.getByRole("button", { name: "Save", exact: true });
    await save.click();

    await expect(panel.getByRole("alert")).toHaveText("Home Assistant can't confirm the plan was saved, so check your plans, then try again.");
    await expect.poll(state).toEqual({ command: "idle", dirty: true });
    await expect(save).toBeEnabled();
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(0);
  });

  // The writes stay out of startup, but opening a workflow that can write
  // starts their load so a save rarely waits for it.
  test("opening the plan workflow, not startup, requests the plan and area writes", async ({ page }) => {
    const fixture = await installPanelFixture(page, { moduleSource: "packaged", initialPlanCatalog: dailyPlanCatalog() });
    const panel = page.locator(fixture.panelTag);
    const requested = [];
    page.on("request", (request) => { if (/\/chunks\/catalog-writes-[^/]+\.js$/u.test(request.url())) requested.push(request.url()); });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().map.available, fixture.panelTag)).toBe(true);
    expect(requested).toEqual([]);
    await openPlanPicker(panel);
    await expect.poll(() => requested.length).toBe(1);
  });

  test("Stop failure is reported while the deferred catalog module is still loading @safety", async ({ page }) => {
    const fixture = await installPanelFixture(page, {
      moduleSource: "packaged",
      initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
    });
    let releaseModule;
    let moduleRequested = false;
    let moduleLoaded = false;
    const heldModule = new Promise((resolve) => { releaseModule = resolve; });
    await page.route("**/chunks/catalog-writes-*.js", async (route) => {
      moduleRequested = true;
      await heldModule;
      await route.continue();
      moduleLoaded = true;
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().activity, fixture.panelTag))
      .toBe("cleaning");
    await page.evaluate((tag) => document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4")
      .dispatchEvent(new CustomEvent("matic-workspace-intent", {
        detail: { type: "open-workflow", workflow: "plans" }, bubbles: true, composed: true,
      })), fixture.panelTag);
    await expect.poll(() => moduleRequested).toBe(true);
    await page.evaluate((tag) => {
      window.__panelFixture.failNextService("stop_intelligent_cleaning", new Error("stop failed"));
      document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4")
        .dispatchEvent(new CustomEvent("matic-workspace-action", {
          detail: { id: "stop" }, bubbles: true, composed: true,
        }));
    }, fixture.panelTag);
    await expect.poll(() => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot().notice?.key, fixture.panelTag))
      .toBe("v4_notice_stop_unconfirmed");
    expect(moduleLoaded).toBe(false);
    releaseModule();
    await expect.poll(() => moduleLoaded).toBe(true);
  });

  // A resumed Try again opens only what the entry screen would: a limited map
  // offers no room choice, so the reload stays on the entry screen.
  test("Try again in Rooms reloads onto the entry screen when the map is then limited", async ({ page }) => {
    await page.route("**/chunks/home-space-*.js", (route) => route.abort());
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "rooms" });
    });
    const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    await Promise.all([
      page.waitForEvent("load"),
      failure.getByRole("button", { name: "Try again" }).click(),
    ]);
    await page.unroute("**/chunks/home-space-*.js");
    const limited = await loadGallery(page, { scenario: "map-limited" });
    await expect(limited.locator("#home-reason")).toContainText("Home Assistant can show this map but can't confirm it well enough to start cleaning.");
    expect(await limited.evaluate((element) => {
      const { workflow, notice } = element.getWorkspaceSnapshot();
      return { workflow, notice };
    })).toEqual({ workflow: "none", notice: null });
    expect(await page.evaluate(() => sessionStorage.length), "the refused marker is dropped").toBe(0);
  });

  // The marker belongs to the reload Try again started: one the map does not
  // open within 30 seconds (an offline error page, another page first) is
  // dropped, and the map opens on the entry screen.
  test("Try again's resume is dropped when the map opens more than 30 seconds later", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-10-12T12:00:00Z") });
    await page.route("**/chunks/home-space-*.js", (route) => route.abort());
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "rooms" });
    });
    const failure = gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." });
    await Promise.all([
      page.waitForEvent("load"),
      failure.getByRole("button", { name: "Try again" }).click(),
    ]);
    await page.unroute("**/chunks/home-space-*.js");
    const markedAt = await page.evaluate(() => JSON.parse(sessionStorage.getItem("matic-map-resume")).at);
    const later = await loadGallery(page, {
      scenario: "ready",
      beforeMount: async () => {
        // Age the marker itself, after navigation. Test setup can take more
        // than a second, so a fixed 12:00:31 does not guarantee a stale marker.
        await page.clock.setSystemTime(new Date(markedAt + 31_000));
        expect(await page.evaluate(() => Date.now()) - markedAt).toBeGreaterThanOrEqual(31_000);
      },
    });
    await expect(later.getByRole("heading", { level: 2 })).toBeAttached();
    expect(await later.evaluate((element) => element.getWorkspaceSnapshot().workflow), "workflow after a stale resume")
      .toBe("none");
    expect(await page.evaluate(() => sessionStorage.length), "stored markers after a stale resume").toBe(0);
  });

  test("a chunk loading while the panel is detached gets its full 20 seconds after it returns", async ({ page }) => {
    await page.clock.install();
    await page.route("**/chunks/home-space-*.js", () => {});
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "rooms" });
    });
    const loading = gallery.locator(".loading[role=status]", { hasText: "Loading…" });
    await expect(loading).toHaveCount(1);
    await gallery.evaluate((element) => { window.__detached = element; element.remove(); });
    await page.clock.runFor(30_000);
    await page.evaluate(() => document.body.append(window.__detached));
    await expect(loading).toHaveCount(1);
    await page.clock.runFor(19_000);
    await expect(loading).toHaveCount(1);
    await page.clock.runFor(1_000);
    await expect(gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." })).toHaveCount(1);
  });

  test("a chunk still loading after 20 seconds counts as failed", async ({ page }) => {
    await page.clock.install();
    await page.route("**/chunks/home-space-*.js", () => {});
    const gallery = await loadGallery(page, { scenario: "ready" });
    await gallery.evaluate((element) => {
      element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), workflow: "rooms" });
    });
    const loading = gallery.locator(".loading[role=status]", { hasText: "Loading…" });
    await expect(loading).toHaveCount(1);
    await page.clock.runFor(19_000);
    await expect(loading).toHaveCount(1);
    await page.clock.runFor(1_000);
    await expect(gallery.getByRole("alert").filter({ hasText: "The cleaning tools didn't load. Reload the page to try again." })).toHaveCount(1);
    await expect(loading).toHaveCount(0);
  });

  // MS-KEY-01: a control that leaves while focused hands focus to the heading,
  // or in Full map, where no heading shows, to the control that leaves it.
  for (const [layout, setup, target] of [
    ["the Now bar", async () => {}, ".panel-heading h2"],
    ["the phone's Now bar", async (page, gallery) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await gallery.evaluate((element) => { element.narrow = true; });
    }, ".panel-heading h2"],
    ["the Full map pill", async (page, gallery) => {
      await gallery.evaluate((element) => {
        element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), fullMap: true });
      });
      // Full map entry focuses its exit control after a frame; let it land first.
      await expect(gallery.locator(".workspace-toggle")).toBeFocused();
    }, ".workspace-toggle"],
  ]) {
    test(`@safety Stop pressed in ${layout} keeps focus in the panel when it leaves`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "cleaning" });
      await setup(page, gallery);
      await gallery.evaluate((element) => {
        element.addEventListener("matic-workspace-action", (event) => {
          if (event.detail.id !== "stop") return;
          element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), activity: "stopping", command: "settling" });
        });
      });
      const stop = gallery.getByRole("button", { name: "Stop cleaning" });
      await stop.focus();
      // The key press must reach Stop; a layout change in between would move it.
      await expect(stop).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(stop).toHaveCount(0);
      const focused = await gallery.evaluate((element, selector) => {
        let active = element.shadowRoot.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (active?.matches(selector)) return selector;
        return active ? active.outerHTML.slice(0, 80) : `document.activeElement ${document.activeElement?.localName}`;
      }, target);
      expect(focused).toBe(target);
    });
  }
});
