import { expect, test } from "@playwright/test";
import { installPanelFixture, openPlanPicker, openPlanRooms, openPlanRules } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

const plan = (id, name) => ({
  id, name, enabled: true, run_behavior: "ordered",
  rooms: [{ room_id: "kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
  room_order: ["kitchen"], return_to_base: true,
  finish_current_room: false, finish_current_room_threshold: 50,
});

async function setup(page, plans = [plan("daily", "Daily")]) {
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialPlanCatalog: { rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }], plans, selected_plan: plans[0]?.id ?? null },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await openPlanPicker(panel);
  await panel.getByRole("button", { name: new RegExp(`^${plans[0].name}`) }).click();
  // Exercise the separate preview-to-editor history path.
  await panel.locator("[data-plan-preview]").click();
  await panel.getByRole("button", { name: `Edit ${plans[0].name}`, exact: true }).click();
  // Opening Edit moves focus to its heading a frame later; typing before
  // that would lose the keystrokes to the focus move.
  await expect(panel.getByRole("heading", { level: 2, name: plans[0].name })).toBeFocused();
  await openPlanRules(panel);
  return { panel, fixture };
}

async function back(page) {
  await page.evaluate(() => history.back());
}

// Holds the lazy catalog-writes chunk until the test releases it.
async function holdCatalogWrites(page) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/chunks/catalog-writes-*.js", async (route) => {
    await gate;
    await route.fallback();
  });
  return release;
}

async function sendIntent(page, tag, detail) {
  await page.evaluate(({ tag, detail }) => {
    const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
    shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
  }, { tag, detail });
}

test.describe("UX2 discard dialog navigation", () => {
  test("the discard prompt is a native modal", async ({ page }) => {
    const { panel } = await setup(page);
    const name = panel.getByRole("textbox", { name: "Plan name" });
    await name.fill("Daily, renamed");
    await back(page);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveClass(/ms-modal/);
    expect(await dialog.evaluate((element) => element.matches("dialog:modal"))).toBe(true);
    await expect(dialog.locator("[autofocus]")).toBeFocused();
    // Past its last button, Tab may leave the page for the browser's own
    // controls, but it can never land on the inert page behind the dialog.
    const landed = [];
    for (let tab = 0; tab < 5; tab += 1) {
      await page.keyboard.press("Tab");
      landed.push(await dialog.evaluate((element) => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        return !active || active === document.body || element.contains(active);
      }));
    }
    expect(landed).toEqual([true, true, true, true, true]);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(name).toHaveValue("Daily, renamed");
  });

  async function openDiscard(page, beforeOpen) {
    const { panel, fixture } = await setup(page);
    await beforeOpen?.();
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily, renamed");
    await back(page);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    return { panel, fixture, dialog };
  }

  test("announcements reach a live region that is not inert while the dialog is open", async ({ page }) => {
    const { panel, fixture, dialog } = await openDiscard(page);
    await sendIntent(page, fixture.panelTag, {
      type: "set-notice", notice: { tone: "error", key: "v4_test_notice_status_refreshed", fallback: "Status refreshed" },
    });
    const region = dialog.locator('[role="alert"][aria-atomic]');
    await expect(region).toHaveText("Status refreshed");
    expect(await region.evaluate((element) => element.closest("[inert]") === null)).toBe(true);
    await expect(panel.locator('[role="alert"][aria-atomic]'), "one region, not a copy outside the dialog").toHaveCount(1);
  });

  // Records the text each live region holds the moment it enters the shell's DOM.
  const watchLiveInsertions = (page, tag) => page.evaluate((tag) => {
    const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
    window.__liveInserted = [];
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          for (const region of node.matches?.("[aria-atomic]") ? [node] : node.querySelectorAll?.("[aria-atomic]") ?? []) {
            window.__liveInserted.push({ kind: region.getAttribute("role") ?? "polite", inDialog: Boolean(region.closest("dialog")), text: region.textContent });
          }
        }
      }
    }).observe(shell.shadowRoot, { childList: true, subtree: true });
  }, tag);

  test("a moved live region is inserted empty, so an announced alert is not read again", async ({ page }) => {
    const { panel, fixture } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily, renamed");
    await sendIntent(page, fixture.panelTag, {
      type: "set-notice", notice: { tone: "error", key: "v4_test_notice_status_refreshed", fallback: "Status refreshed" },
    });
    await expect(panel.getByRole("alert")).toHaveText("Status refreshed");
    await watchLiveInsertions(page, fixture.panelTag);
    await back(page);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().dialog)).toBeNull();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const inserted = await page.evaluate(() => window.__liveInserted);
    expect(inserted.filter((region) => region.inDialog).length, "the dialog got its own regions").toBe(2);
    expect(inserted.filter((region) => !region.inDialog).length, "the shell got its regions back").toBe(2);
    expect(inserted.map((region) => region.text)).toEqual(["", "", "", ""]);
    await expect(panel.locator('[role="alert"][aria-atomic]')).toHaveCount(1);
  });

  test("an announcement made in the update that opens the dialog is set after its region is connected", async ({ page }) => {
    const { panel, fixture } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily, renamed");
    await watchLiveInsertions(page, fixture.panelTag);
    await page.evaluate((tag) => {
      const shell = document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4");
      const send = (detail) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
      send({ type: "open-dialog", dialog: "discardDraft" });
      send({ type: "set-notice", notice: { tone: "error", key: "v4_test_notice_status_refreshed", fallback: "Status refreshed" } });
    }, fixture.panelTag);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog.locator('[role="alert"][aria-atomic]')).toHaveText("Status refreshed");
    const inserted = await page.evaluate(() => window.__liveInserted.filter((region) => region.inDialog));
    expect(inserted.map((region) => region.text)).toEqual(["", ""]);
  });

  test("a native close of the discard prompt goes through the reducer and keeps the draft", async ({ page }) => {
    const { panel, dialog } = await openDiscard(page);
    await dialog.evaluate((element) => element.close());
    // A closed native dialog leaves the accessibility tree at once, so read the state.
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().dialog)).toBeNull();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("textbox", { name: "Plan name" })).toHaveValue("Daily, renamed");
  });

  test("the dialog keeps clear of the safe-area insets", async ({ page }) => {
    const { dialog } = await openDiscard(page, () => page.evaluate(() => document.documentElement.style.setProperty("--safe-area-inset-top", "40px")));
    expect(await dialog.evaluate((element) => getComputedStyle(element).insetBlockStart)).toBe("40px");
    expect((await dialog.boundingBox()).y).toBeGreaterThanOrEqual(40);
  });

  test("save after Cancel leaves no stale layer that eats Back", async ({ page }) => {
    const { panel } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily tidy");
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Daily tidy" })).toBeVisible();
    await back(page);
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    // Plans is a space root: Back has no panel layer left to close.
    await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);
  });

  test("Back-opened dialog save on a saved plan continues to Run, then Back reaches the picker", async ({ page }) => {
    const { panel } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Back save");
    await back(page);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Back save" })).toBeVisible();
    await back(page);
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    // Plans is a space root: Back has no panel layer left to close.
    await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);
  });

  test("Back from a dirty new plan holds through real Save and Back while pending", async ({ page }) => {
    const fixture = await installPanelFixture(page, {
      moduleSource: "packaged",
      initialPlanCatalog: {
        rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }],
        plans: [], selected_plan: null,
      },
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    await spaceTab(panel, "Plans").click();
    await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
    await openPlanRooms(panel);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("New plan");
    await panel.getByRole("list", { name: "Rooms", exact: true }).getByRole("checkbox").first().check();
    await back(page);
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => window.__panelFixture.deferNextService());
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);
    const status = dialog.getByRole("status");
    await expect(status).toHaveText("Saving…");
    for (const button of [dialog.getByRole("button", { name: "Keep editing" }), dialog.getByRole("button", { name: "Save" }), dialog.getByRole("button", { name: "Discard" })]) {
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toHaveAttribute("aria-describedby", "dialog-saving");
    }
    await back(page);
    await expect(dialog, "Back cannot dismiss a save that owns the dialog").toBeVisible();
    await page.evaluate(() => window.__panelFixture.releaseService());
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await expect(panel.getByRole("button", { name: /^New plan/ })).toBeVisible();
    // Plans is a space root: Back has no panel layer left to close.
    await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);
  });

  test("Escape on a dirty new plan, then Save in the dialog, lands on the picker", async ({ page }) => {
    const fixture = await installPanelFixture(page, {
      moduleSource: "packaged",
      initialPlanCatalog: {
        rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [5, 0], [5, 5]] }],
        plans: [], selected_plan: null,
      },
    });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    await spaceTab(panel, "Plans").click();
    await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
    await openPlanRooms(panel);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Escaped plan");
    await panel.getByRole("list", { name: "Rooms", exact: true }).getByRole("checkbox").first().check();
    await panel.getByRole("textbox", { name: "Plan name" }).press("Escape");
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await expect(panel.getByRole("button", { name: /^Escaped plan/ })).toBeVisible();
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("plans");
  });

  for (const tone of ["success", "error"]) {
    test(`an unrelated ${tone} notice while the writes load does not settle the dialog save`, async ({ page }) => {
      const release = await holdCatalogWrites(page);
      const { panel, fixture } = await setup(page);
      await panel.getByRole("textbox", { name: "Plan name" }).fill("Held edit");
      await panel.getByRole("button", { name: "Cancel", exact: true }).click();
      const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await sendIntent(page, fixture.panelTag, {
        type: "set-notice", notice: { tone, key: "v4_test_notice_status_refreshed", fallback: "Status refreshed" },
      });
      await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().notice?.tone ?? null)).toBe(tone);
      // Let any settle rule run before checking the dialog held.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(dialog, "an unrelated notice must not close the dialog").toBeVisible();
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { view: state.planView, dirty: state.planDraft.dirty, name: state.planDraft.name };
      })).toEqual({ view: "edit", dirty: true, name: "Held edit" });
      expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(0);
      release();
      await expect(dialog).toHaveCount(0);
      await expect(panel.getByRole("heading", { level: 2, name: "Held edit" })).toBeVisible();
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { view: state.planView, dirty: state.planDraft.dirty, notice: state.notice?.key ?? null };
      })).toEqual({ view: "run", dirty: false, notice: "v4_notice_plan_saved" });
    });
  }

  test("a Save waiting for the writes is not sent after the draft is discarded", async ({ page }) => {
    const release = await holdCatalogWrites(page);
    const { panel } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Discarded edit");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().planDraft.name)).toBe("Daily");
    release();
    // Give the released chunk time to load and any write to reach the backend.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType("resource")
      .some((entry) => /catalog-writes-/.test(entry.name)))).toBe(true);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length), "a discarded draft is never saved").toBe(0);
    await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().planDraft.name)).toBe("Daily");
  });

  test("dialog Save leaves an existing notice alone until the save starts", async ({ page }) => {
    const release = await holdCatalogWrites(page);
    const { panel, fixture } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Notice kept");
    await sendIntent(page, fixture.panelTag, {
      type: "set-notice", notice: { tone: "info", key: "v4_test_notice_status_refreshed", fallback: "Status refreshed" },
    });
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().notice?.key ?? null)).toBe("v4_test_notice_status_refreshed");
    await expect(dialog).toBeVisible();
    release();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Notice kept" })).toBeVisible();
  });

  test("@mobile plan deletion checks the catalog after a lost response", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const weekend = plan("weekend", "Weekend refresh");
    const { panel } = await setup(page, [plan("daily", "Daily clean"), weekend]);
    await panel.getByRole("button", { name: "More actions", exact: true }).click();
    await panel.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const dialog = panel.getByRole("dialog", { name: "Delete plan?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.screenshot({ path: info.outputPath("delete-plan.png"), scale: "css", animations: "disabled" });
    await page.evaluate((remaining) => {
      window.__panelFixture.setPlanCatalog({ plans: [remaining], selected_plan: remaining.id });
      window.__panelFixture.failNextService("delete_plan");
    }, weekend);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    await expect(panel.getByText("Plan deleted", { exact: true }).first()).toBeVisible();
  });

  test("Delete lands on the picker, the Plans root", async ({ page }) => {
    const plans = [plan("daily", "Daily"), plan("weekend", "Weekend")];
    const { panel } = await setup(page, plans);
    await panel.getByRole("button", { name: "More actions", exact: true }).click();
    await panel.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await panel.getByRole("dialog", { name: "Delete plan?" }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeVisible();
    // Deletion updates the picker before the browser finishes removing the
    // Edit and dialog entries; the traversal ends with no panel layer left.
    await expect.poll(() => page.evaluate(() => history.state?.maticMapLayer?.depth ?? 0)).toBe(0);
  });

  test("a rejected dialog save closes and keeps the draft", async ({ page }) => {
    await page.route("**/chunks/catalog-writes-*.js", (route) => route.abort());
    const { panel } = await setup(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Kept draft");
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await page.evaluate(() => {
      const shell = document.querySelector("matic-map-panel-v0-4-0").shadowRoot.querySelector("matic-map-shell-v4");
      window.__spoken = [];
      new MutationObserver(() => { for (const r of shell.shadowRoot.querySelectorAll('[role="alert"][aria-atomic]')) if (r.textContent) window.__spoken.push(r.textContent); }).observe(shell.shadowRoot, { subtree: true, childList: true, characterData: true });
    });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole("region", { name: "Notifications" })).toContainText("can't confirm the plan was saved");
    // The alert region was set once, in whichever region was connected; a region
    // that moves afterwards is inserted empty, so it holds no stale copy.
    expect((await page.evaluate(() => window.__spoken)).some((text) => text.includes("can't confirm the plan was saved"))).toBe(true);
    await expect(panel.getByRole("textbox", { name: "Plan name" })).toHaveValue("Kept draft");
  });

  for (const outcome of ["resolve", "reject"]) {
    test(`disconnect cancels a deferred dialog save and ignores late ${outcome}`, async ({ page }) => {
      const { panel } = await setup(page);
      await panel.getByRole("textbox", { name: "Plan name" }).fill("Kept after disconnect");
      await panel.getByRole("button", { name: "Cancel", exact: true }).click();
      const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
      await page.evaluate(() => window.__panelFixture.deferNextService());
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingServiceCount())).toBe(1);

      await page.evaluate(() => {
        const panel = document.querySelector(window.__panelFixture.panelTag);
        panel.hass = { ...panel.hass, connected: false };
      });
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { command: state.command, dialog: state.dialog, notice: state.notice?.tone ?? null, dirty: state.planDraft.dirty, view: state.planView };
      })).toEqual({ command: "idle", dialog: null, notice: null, dirty: true, view: "edit" });

      await page.evaluate((result) => {
        if (result === "resolve") window.__panelFixture.releaseService();
        else window.__panelFixture.rejectService();
      }, outcome);
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { dialog: state.dialog, notice: state.notice?.tone ?? null, dirty: state.planDraft.dirty, view: state.planView };
      })).toEqual({ dialog: null, notice: null, dirty: true, view: "edit" });
      await expect(panel.getByRole("textbox", { name: "Plan name" })).toHaveValue("Kept after disconnect");
    });

    test(`disconnect cancels a deferred area dialog save and ignores late ${outcome}`, async ({ page }) => {
      const { panel, fixture } = await setup(page);
      await page.evaluate((tag) => {
        const panel = document.querySelector(tag);
        const shell = panel.shadowRoot.querySelector("matic-map-shell-v4");
        const send = (detail) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail, bubbles: true, composed: true }));
        send({ type: "open-workflow", workflow: "draw" });
      }, fixture.panelTag);
      await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("draw");
      await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
      await page.evaluate((tag) => {
        const panel = document.querySelector(tag);
        const shell = panel.shadowRoot.querySelector("matic-map-shell-v4");
        const state = panel.getWorkspaceSnapshot();
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
          detail: { type: "set-draft-circles", circles: [{ x: 1, y: 1, radius: 0.2 }], coordinateEdit: {
            generation: state.generation, tool: state.draw.tool, floorToken: state.resources.areas.value.floorToken,
            baselineCircles: state.draw.circles, baselineOutline: state.draw.outline ?? null,
          } }, bubbles: true, composed: true,
        }));
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
          detail: { type: "patch-area-draft", patch: { name: "Kept area" } }, bubbles: true, composed: true,
        }));
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: "areaReview" }, bubbles: true, composed: true }));
        shell.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: { type: "open-dialog", dialog: "discardDraft" }, bubbles: true, composed: true }));
      }, fixture.panelTag);
      const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
      await expect(dialog).toBeVisible();
      await page.evaluate(() => window.__panelFixture.deferNextAreaWrite());
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingAreaWriteCount())).toBe(1);

      await page.evaluate(() => {
        const element = document.querySelector(window.__panelFixture.panelTag);
        element.hass = { ...element.hass, connected: false };
      });
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { command: state.command, dialog: state.dialog, notice: state.notice?.tone ?? null, dirty: state.areaDraft.dirty, circles: state.draw.circles.length, workflow: state.workflow };
      })).toEqual({ command: "idle", dialog: null, notice: null, dirty: true, circles: 1, workflow: "areaReview" });

      await page.evaluate((result) => {
        if (result === "resolve") window.__panelFixture.releaseAreaWrite();
        else window.__panelFixture.rejectAreaWrite();
      }, outcome);
      await expect.poll(() => panel.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        return { dialog: state.dialog, notice: state.notice?.tone ?? null, dirty: state.areaDraft.dirty, workflow: state.workflow };
      })).toEqual({ dialog: null, notice: null, dirty: true, workflow: "areaReview" });
      await expect(panel.getByRole("textbox", { name: "Area name" })).toHaveValue("Kept area");
    });
  }

});

for (const result of ["success", "reject", "timeout", "lost reply"]) {
  test(`packaged narrow Unicode plan save — ${result}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const fixture = await installPanelFixture(page, { moduleSource: "packaged",
      initialPlanCatalog: { rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0,0],[5,0],[5,5]] }], plans: [], selected_plan: null } });
    await page.clock.install();
    await page.evaluate(result => {
      const panel = window.__panelFixture.createPanel();
      const fetch = panel.hass.fetchWithAuth;
      window.previewReady = result !== "reject";
      panel.hass = { ...panel.hass, fetchWithAuth: async (path, init) => {
        const response = await fetch(path, init);
        if (!window.previewReady || !path.endsWith("/plans/synthetic")) return response;
        const catalog = await response.json();
        for (const plan of catalog.plans) plan.next_run_preview = {
          preview_token: "e".repeat(64), blocker: null, mission_boundaries: [],
          entries: plan.rooms.map(room => ({ ...room, kind: "room", name: "Kitchen", cadence_reasons: [] })),
        };
        return Response.json(catalog);
      }};
      document.body.append(panel);
    }, result);
    const panel = page.locator(fixture.panelTag);
    await spaceTab(panel, "Plans").click();
    await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
    await openPlanRooms(panel);
    const name = "朝の掃除 🌱 Café " + "Überküche".repeat(7);
    const field = panel.getByRole("textbox", { name: "Plan name" });
    await field.fill(name);
    const kitchen = panel.getByRole("list", { name: "Rooms", exact: true }).getByRole("checkbox").first();
    await kitchen.check();
    const save = panel.getByRole("button", { name: "Save", exact: true });
    await page.evaluate(result => {
      const f = window.__panelFixture;
      if (result === "reject") f.failNextService("save_plan");
      if (result === "timeout") f.deferNextService();
      if (result === "lost reply") f.deferNextServiceResponse();
    }, result);
    await save.click();
    const calls = () => page.evaluate(() => window.__panelFixture.serviceCalls.filter(c => c.service === "save_plan").length);
    await expect.poll(calls).toBe(1);
    if (result !== "success") {
      if (result !== "reject") await page.clock.fastForward(21000);
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().notice?.tone)).toBe("error");
      await expect(field).toHaveValue(name);
      await expect(kitchen).toBeChecked();
      expect(await calls()).toBe(1);
      if (result === "lost reply") {
        await page.evaluate(() => window.__panelFixture.releaseService());
        await page.clock.fastForward(1000);
        expect(await calls()).toBe(1);
        return;
      }
      if (result === "timeout") await page.evaluate(() => window.__panelFixture.rejectService());
      await save.click();
      await expect.poll(calls).toBe(2);
    }
    if (result === "reject") {
      await expect(panel.getByText("Home Assistant couldn't check this plan's next run.")).toBeVisible();
      await page.evaluate(() => { window.previewReady = true; });
      await panel.getByRole("button", { name: "Try again", exact: true }).click();
    }
    await expect(panel.getByRole("button", { name: /^Run plan 朝/ })).toBeEnabled();
    await expect(panel.getByRole("list", { name: "Next run" })).toContainText("Kitchen");
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:draft:")))).toEqual([]);
    await panel.getByRole("button", { name: "Back to Plans" }).click();
    const row = panel.getByRole("button", { name: /^朝の掃除/ }).first();
    await expect(row).toBeVisible();
    const fits = () => panel.locator(".sheet-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    expect(await fits()).toBe(true);
    await row.click();
    await openPlanRules(panel);
    await expect(field).toHaveValue(name);
    expect(await fits()).toBe(true);
  });
}

for (const draft of ["plan","area"]) {
  test(`packaged dirty ${draft} guards real reload, close and Back`, async ({page, browserName}) => {
    const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
      scenePoint:{x:50,y:40,color:[185,219,224]},
      sceneRooms:[{id:"kitchen",name:"Kitchen",center:[50,40],boundary:[[0,0],[100,0],[100,80],[0,80]]}],
      initialAreasCatalog:{rooms:[], areas:[], selected_area:null, scene_url:"/api/matic_robot/slam_scene/synthetic",floor_token:"f".repeat(64)},
      initialPlanCatalog:{
      rooms:[{room_id:"kitchen", name:"Kitchen",boundary:[[0,0],[5,0],[5,5]]}],plans:[],selected_plan:null}});
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(panelTag);
    if (draft === "plan") {
      await spaceTab(panel,"Plans").click();
      await panel.getByRole("button",{name:"Create a plan",exact:true}).click();
      await panel.getByRole("textbox",{name:"Plan name"}).fill("Keep me");
    } else {
      await panel.getByRole("button",{name:"Clean an area",exact:true}).click();
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
      await panel.getByRole("button",{name:"Paint",exact:true}).click();
      const map = panel.getByRole("region",{name:"Interactive map"});
      await map.focus();
      await expect(map).toBeFocused();
      await map.press("Enter");
    }
    const dirty = () => panel.evaluate((el,d) => {
      const s = el.getWorkspaceSnapshot();
      return d === "plan" ? s.planDraft.dirty && s.planDraft.name === "Keep me" : s.draw.dirty && s.draw.circles.length>0;
    },draft);
    await expect.poll(dirty).toBe(true);
    await back(page);
    await panel.getByRole("button",{name:"Keep editing",exact:true}).click();
    expect(await dirty()).toBe(true);
    const cancelled = () => panel.evaluate(el => !window.dispatchEvent(new Event("beforeunload",{cancelable:true})));
    expect(await cancelled()).toBe(true);
    if (browserName === "chromium") {
      for (const leave of [() => page.reload({timeout: 2000}), () => page.close({runBeforeUnload:true})]) {
        const dialog = page.waitForEvent("dialog",{timeout:3000});
        const pending = leave().catch(() => {});
        const prompt = await dialog;
        expect(prompt.type()).toBe("beforeunload");
        await prompt.dismiss();
        await pending;
        expect(await page.evaluate(() => document.querySelector(window.__panelFixture.panelTag).getWorkspaceSnapshot().workflow)).toBe(draft === "area" ? "draw" : "plan");
      }
    }
    await back(page);
    await panel.getByRole("button",{name:"Discard",exact:true}).click();
    await expect.poll(cancelled).toBe(false);
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:draft:")))).toEqual([]);
  });
}

test("packaged occupancy toggle explains missing sensors and undo clears only its change",async ({page}) => {
  const {panel} = await setup(page);
  const skip = panel.getByRole("switch",{name:"Skip occupied rooms"});
  const dirty = () => panel.evaluate(el => el.getWorkspaceSnapshot().planDraft.dirty);
  await skip.click();
  await expect(skip).toHaveAccessibleDescription(/Only rooms reporting occupancy/);
  await expect.poll(dirty).toBe(true);
  await skip.click();
  await expect.poll(dirty).toBe(false);
  await panel.getByRole("textbox",{name:"Plan name"}).fill("Another name");
  await skip.click();
  await skip.click();
  await expect.poll(dirty).toBe(true);
  await panel.getByRole("textbox",{name:"Plan name"}).fill("Daily");
  await expect.poll(dirty).toBe(false);
  await spaceTab(panel,"Home").click();
  await expect(panel.getByRole("dialog")).toHaveCount(0);
});

for (const scenario of ["plan", "area", "area with early focus"]) {
  const kind = scenario === "plan" ? "plan" : "area";
  test(`packaged ${scenario} recovers after unprompted close without a service call`, async ({ page, context }) => {
    const mount = async (tab, token = "f") => {
      const { panelTag } = await installPanelFixture(tab, {
        moduleSource: "packaged",
        scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
        sceneRooms: [{ id: "kitchen", name: "Kitchen", center: [50, 40], boundary: [[0,0],[100,0],[100,80],[0,80]] }],
        initialAreasCatalog: { rooms: [], areas: [], selected_area: null,
          scene_url: "/api/matic_robot/slam_scene/synthetic", floor_token: token.repeat(64) },
        initialPlanCatalog: { floor_token: token.repeat(64), rooms: [{room_id:"kitchen", name:"Kitchen"}],
          plans: [], selected_plan: null },
      });
      await tab.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
      const panel = tab.locator(panelTag);
      if (kind === "plan") {
        await spaceTab(panel, "Plans").click();
        await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
        await expect(panel.getByRole("textbox", { name: "Plan name" })).toBeVisible();
      } else {
        await spaceTab(panel, "Plans").click();
        await panel.getByRole("button", { name: "Custom areas", exact: true }).click();
        await panel.getByRole("button", { name: "New area", exact: true }).click();
        await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
        await panel.getByRole("button", { name: "Paint", exact: true }).click();
      }
      return panel;
    };
    const first = await mount(page);
    if (kind === "plan") {
      await first.getByRole("textbox", { name: "Plan name" }).fill("Kitchen 🌙");
    } else {
      await first.getByRole("region", { name: "Interactive map" }).press("Enter");
      const review = first.getByRole("button", { name: "Name and save" });
      const name = first.getByRole("textbox", { name: "Area name" });
      if (scenario === "area") {
        await review.click();
        await name.fill("Hall rug");
      } else {
        // Focus the field in the frame before the heading takes focus.
        // Typing must still reach the field after that frame.
        await review.evaluate(async button => {
          const root = button.getRootNode();
          const frame = new Promise(resolve => requestAnimationFrame(resolve));
          button.click();
          await frame;
          root.querySelector("matic-plans-space-v4").shadowRoot.querySelector('input[autocomplete="off"]').focus();
          await new Promise(resolve => requestAnimationFrame(resolve));
        });
        await expect(name).toBeFocused();
        await page.keyboard.type("Hall rug");
      }
      await first.getByRole("combobox", { name: "Cleaning mode" }).selectOption("mop");
    }
    const stored = tab => tab.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:draft:")).length);
    // A stroke alone creates a checkpoint. Check the last edits too, before
    // closing the tab, so a stale write is distinguishable from a bad restore.
    const expected = kind === "plan" ? { name: "Kitchen 🌙" }
      : { name: "Hall rug", cleaningMode: "mop", circles: [expect.any(Object)] };
    const checkpoint = tab => tab.evaluate(() => Object.keys(localStorage)
      .filter(k => k.startsWith("matic:draft:"))
      .map(k => JSON.parse(JSON.parse(localStorage.getItem(k)).data).draft));
    expect(await checkpoint(page)).toMatchObject([expected]);
    await page.close({ runBeforeUnload: false });
    const elsewhere = await context.newPage();
    const other = await mount(elsewhere, "b");
    await expect(other.getByText("Restore draft")).toHaveCount(0);
    await elsewhere.close();
    const again = await context.newPage();
    await again.setViewportSize({ width: 390, height: 844 });
    const panel = await mount(again);
    const restore = panel.getByRole("button", { name: "Restore draft" });
    expect(await checkpoint(again)).toMatchObject([expected]);
    await restore.click();
    await expect(restore).toHaveCount(0);
    await expect.poll(() => panel.evaluate((el, kind) => {
      const s = el.getWorkspaceSnapshot();
      return kind === "plan" ? { name: s.planDraft.name, dirty: s.planDraft.dirty }
        : { name: s.areaDraft.name, cleaningMode: s.areaDraft.cleaningMode,
          circles: s.draw.circles, dirty: s.draw.dirty };
    }, kind)).toMatchObject({ ...expected, dirty: true });
    expect(await again.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
    await again.close({ runBeforeUnload: false });
    const last = await context.newPage();
    const finalPanel = await mount(last);
    await finalPanel.getByRole("button", { name: "Discard draft" }).click();
    await expect.poll(() => stored(last)).toBe(0);
    // A discarded checkpoint must not prevent new edits in the same editor.
    if (kind === "plan") {
      await finalPanel.getByRole("textbox", { name: "Plan name" }).fill("Replacement plan");
    } else {
      await finalPanel.getByRole("region", { name: "Interactive map" }).press("Enter");
      await finalPanel.getByRole("button", { name: "Name and save" }).click();
      await finalPanel.getByRole("textbox", { name: "Area name" }).fill("Replacement area");
    }
    const replacement = kind === "plan" ? "Replacement plan" : "Replacement area";
    await expect.poll(() => checkpoint(last)).toMatchObject([{ name: replacement }]);
    expect(await last.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
    await last.close({ runBeforeUnload: false });
    const reopened = await context.newPage();
    const editor = await mount(reopened);
    await editor.getByRole("button", { name: "Restore draft" }).click();
    await expect.poll(() => editor.evaluate((el, kind) => {
      const s = el.getWorkspaceSnapshot();
      return (kind === "plan" ? s.planDraft : s.areaDraft).name;
    }, kind)).toBe(replacement);
    expect(await reopened.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("packaged recovery rejects other users, damaged copies and expired edits", async ({ page, context }) => {
  const mount = async (tab, user) => {
    const { panelTag } = await installPanelFixture(tab, {
      moduleSource: "packaged",
      initialPlanCatalog: { rooms: [{ room_id: "kitchen", name: "Kitchen" }], plans: [], selected_plan: null },
    });
    await tab.evaluate(id => {
      const el = window.__panelFixture.createPanel();
      el.hass = { ...el.hass, user: { id, is_admin: true } };
      document.body.append(el);
    }, user);
    const panel = tab.locator(panelTag);
    await spaceTab(panel, "Plans").click();
    await panel.getByRole("button", { name: "Create a plan", exact: true }).click();
    const name = panel.getByRole("textbox", { name: "Plan name" });
    await expect(name).toHaveValue("");
    await expect(panel.getByText("Restore draft")).toHaveCount(0);
    return name;
  };
  const field = await mount(page, "owner-a");
  const stale = await context.newPage();
  const second = await mount(stale, "owner-a");
  await field.fill("Private draft");
  const key = await page.waitForFunction(() => Object.keys(localStorage).find(k => k.startsWith("matic:draft:")));
  const record = await page.evaluate(k => [k, localStorage.getItem(k)], key);
  await second.fill("Later edit from stale tab");
  await expect(second).toHaveValue("Later edit from stale tab");
  expect(await stale.evaluate(([k]) => localStorage.getItem(k), record)).toBe(record[1]);
  await stale.close({ runBeforeUnload: false });
  await page.close({ runBeforeUnload: false });
  const other = await context.newPage();
  await mount(other, "owner-b");
  expect(await other.evaluate(([k]) => localStorage.getItem(k), record)).toBe(record[1]);
  await other.evaluate(([k]) => localStorage.setItem(k, "{broken"), record);
  const damaged = await context.newPage();
  await mount(damaged, "owner-a");
  await damaged.evaluate(([k, raw]) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(raw), expires: Date.now() - 1 })), record);
  const expired = await context.newPage();
  await mount(expired, "owner-a");
  expect(await expired.evaluate(([k]) => localStorage.getItem(k), record)).toBeNull();
});
