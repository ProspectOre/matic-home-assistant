import { expect, test } from "@playwright/test";
import { installPanelFixture, openPlanPicker } from "./map_studio_v4_panel_fixture.mjs";
import { GALLERY_TAG, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

test.describe("plan shell", () => {
  const intent = (page, detail) => page.evaluate(({ tag, detail }) => {
    document.querySelector(tag).shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail, bubbles: true, composed: true,
    }));
  }, { tag: GALLERY_TAG, detail });
  // Replaces the gallery state with `values` over it, object values merged one level deep.
  const patch = (page, values) => page.evaluate(({ tag, values }) => {
    const element = document.querySelector(tag);
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, ...Object.fromEntries(Object.entries(values).map(([key, value]) =>
      [key, value && typeof value === "object" && key !== "notice" ? { ...state[key], ...value } : value])) });
  }, { tag: GALLERY_TAG, values });
  const wide = async (page, scenario) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    return loadGallery(page, { scenario });
  };
  const narrow = async (page, scenario) => {
    await page.setViewportSize({ width: 390, height: 844 });
    return loadGallery(page, { scenario, narrow: true });
  };
  const scenario = (gallery, name) => gallery.evaluate((element, name) => element.setScenario(name), name);
  const catalog = () => ({
    rooms: [{ room_id: "kitchen", name: "Kitchen", boundary: [[0, 0], [6, 0], [6, 5], [0, 5]] }],
    selected_plan: "daily",
    plans: [{ id: "daily", name: "Daily", enabled: true, run_behavior: "ordered",
      rooms: [{ room_id: "kitchen", cleaning_mode: "vacuum", coverage_setting: "standard" }],
      room_order: ["kitchen"], return_to_base: true, finish_current_room: false, finish_current_room_threshold: 50 }],
  });
  const openPanelPlan = async (page) => {
    const fixture = await installPanelFixture(page, { initialPlanCatalog: catalog() });
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(fixture.panelTag);
    await openPlanPicker(panel);
    await panel.getByRole("button", { name: /^Daily/ }).click();
    await panel.getByRole("button", { name: "Edit Daily", exact: true }).click();
    // Edit focuses its heading before its first paint; a fill sooner types into the heading.
    await expect(panel.getByRole("heading", { level: 2, name: "Edit plan" })).toBeFocused();
    return { panel, fixture };
  };

  test("Run is titled with the plan's name, Edit with Edit plan or New plan and an unsaved chip", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    const heading = gallery.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText("Daily clean");
    await expect(heading.locator("bdi")).toHaveText("Daily clean");
    await expect(gallery.locator(".panel-description")).toHaveCount(0);
    await intent(page, { type: "set-plan-view", view: "edit" });
    await expect(heading).toHaveText("Edit plan");
    await patch(page, { planDraft: { dirty: true } });
    await expect(heading.locator(".ms-chip")).toHaveText("Unsaved changes");
    await expect(heading).toHaveAccessibleName("Edit plan Unsaved changes");
    await scenario(gallery, "plan-new");
    await expect(heading).toHaveText("New plan");
    await scenario(gallery, "plans");
    await expect(gallery.locator(".panel-description")).toHaveText("Tap a plan to see its next run.");
  });

  test("Run goes back to the picker; Edit has no back button", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    await intent(page, { type: "set-plan-view", view: "edit" });
    await expect(gallery.getByRole("heading", { level: 2 })).toHaveText("Edit plan");
    await expect(gallery.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
    await intent(page, { type: "set-plan-view", view: "run" });
    await gallery.getByRole("button", { name: "Back to Plans", exact: true }).click();
    expect((await snapshot(page)).workflow).toBe("plans");
    // Plans is a space root: no Back.
    await expect(gallery.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  });

  test("Run's Edit button opens Edit, names the plan, and waits while a save or check is pending", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    const edit = gallery.getByRole("button", { name: "Edit Daily clean", exact: true });
    await expect(edit).toHaveText("Edit");
    await edit.click();
    expect((await snapshot(page)).planView).toBe("edit");
    await expect(gallery.getByRole("heading", { level: 2 })).toBeFocused();
    await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(edit).toBeFocused();
    for (const [pendingAction, reason] of [
      ["save-plan", "Waiting for Home Assistant to save the plan."],
      ["run-plan", "Waiting for Home Assistant to check the next run."],
    ]) {
      await patch(page, { command: "pending", pendingAction });
      await expect(edit).toHaveAttribute("aria-disabled", "true");
      await expect(edit).toHaveAccessibleDescription(reason);
      await edit.click({ force: true });
      expect((await snapshot(page)).planView).toBe("run");
    }
  });

  test("Edit's More actions menu holds Delete, which waits for unsaved changes", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    await intent(page, { type: "set-plan-view", view: "edit" });
    const more = gallery.getByRole("button", { name: "More actions", exact: true });
    const remove = gallery.getByRole("menu").getByRole("menuitem", { name: "Delete", exact: true });
    await expect(more).toHaveAttribute("aria-haspopup", "menu");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(remove).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(gallery.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();
    expect((await snapshot(page)).planView).toBe("edit");
    await more.click();
    await remove.click();
    const dialog = gallery.getByRole("dialog", { name: "Delete plan?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(more).toBeFocused();
    await patch(page, { planDraft: { dirty: true } });
    await more.click();
    await expect(remove).toHaveAttribute("aria-disabled", "true");
    await expect(remove).toHaveAccessibleDescription("Can't delete this plan until you save or cancel your changes.");
    await remove.click({ force: true });
    await expect(gallery.getByRole("dialog")).toHaveCount(0);
    // A delete asked for while a command is pending would be refused after
    // its dialog closed, so Delete waits and says why.
    for (const [held, reason] of [
      [{ command: "pending", pendingAction: "save-plan" }, "Waiting for Home Assistant to save the plan."],
      [{ command: "pending", pendingAction: null }, "Waiting for the robot to finish what it's doing."],
    ]) {
      await patch(page, { planDraft: { dirty: false }, ...held });
      await expect(remove, reason).toHaveAccessibleDescription(reason);
      await expect(remove).toHaveAttribute("aria-disabled", "true");
      await remove.click({ force: true });
      await expect(gallery.getByRole("dialog")).toHaveCount(0);
    }
    await scenario(gallery, "plan-new");
    await expect(gallery.getByRole("heading", { level: 2 })).toHaveText("New plan");
    await expect(more).toHaveCount(0);
  });

  test("Edit's bar puts Cancel before the primary; Cancel leaves for Run or the picker and asks first when edited", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    await intent(page, { type: "set-plan-view", view: "edit" });
    const bar = gallery.locator(".workflow > .action-bar");
    const cancel = bar.getByRole("button", { name: "Cancel", exact: true });
    await expect(bar.getByRole("button")).toHaveText(["Cancel", "Done"]);
    await cancel.click();
    expect((await snapshot(page)).planView).toBe("run");
    await scenario(gallery, "plan-new");
    await cancel.click();
    expect((await snapshot(page)).workflow).toBe("plans");
    await scenario(gallery, "plan-dirty");
    await expect(bar.getByRole("button")).toHaveText(["Cancel", "Save"]);
    await cancel.click();
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(cancel).toBeFocused();
    await patch(page, { command: "pending", pendingAction: "save-plan" });
    await expect(cancel).toHaveAttribute("aria-disabled", "true");
    await expect(cancel).toHaveAccessibleDescription("Waiting for Home Assistant to save the plan.");
    await cancel.click({ force: true });
    await expect(dialog).toHaveCount(0);
    expect((await snapshot(page)).planView).toBe("edit");
  });

  // Saving a plan moves no robot, so the robot's work does not hold it.
  test("while the robot works, Edit keeps Cancel and Save, and Stop stays in the Now bar", async ({ page }) => {
    for (const [open, selector] of [[narrow, ".mobile-sheet > .action-bar"], [wide, ".workflow > .action-bar"]]) {
      const gallery = await open(page, "plan-dirty");
      await patch(page, { activity: "cleaning" });
      const bar = gallery.locator(selector);
      await expect(bar.getByRole("button")).toHaveText(["Cancel", "Save"]);
      await expect(bar.getByRole("button", { name: "Save", exact: true })).not.toHaveAttribute("aria-disabled", "true");
      await expect(gallery.locator(".now-bar").getByRole("button", { name: "Stop cleaning" })).toBeVisible();
    }
  });

  test("Run plan is named for its plan", async ({ page }) => {
    const gallery = await wide(page, "plan-saved-intelligent");
    await expect(gallery.locator(".workflow > .action-bar").getByRole("button", { name: "Run plan Daily clean", exact: true }))
      .toHaveText("Run plan");
  });

  test("a blocked run links to the room its reason names", async ({ page }) => {
    const gallery = await wide(page, "plan-cadence-blocked");
    await intent(page, { type: "set-plan-view", view: "run" });
    const reason = gallery.locator(".workflow > .action-bar .action-reason");
    await expect(reason).toContainText("Can't run this plan until you reset Kitchen's schedule progress, which Home Assistant can't confirm.");
    await expect(reason.locator("bdi").first()).toHaveText("Kitchen");
    const review = reason.getByRole("button", { name: "Review Kitchen", exact: true });
    await expect(review.locator("bdi")).toHaveText("Kitchen");
    expect(await review.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await review.click();
    expect(await snapshot(page)).toMatchObject({ planView: "edit", expandedRoom: "room-a" });
    const rooms = gallery.locator('[data-plan-edit-group="rooms"]');
    await expect(rooms).toHaveAttribute("open", "");
    await expect(rooms.getByRole("button", { name: "Settings for Kitchen", exact: true })).toBeVisible();
    await rooms.locator(" > summary").click();
    await expect(rooms).not.toHaveAttribute("open", "");
    await intent(page, { type: "patch-plan-draft", patch: { name: "Daily clean updated" } });
    await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue("Daily clean updated");
    await expect(rooms).not.toHaveAttribute("open", "");
  });

  test("the picker and Run open at half height and Edit at full, again on each view change", async ({ page }) => {
    const gallery = await narrow(page, "plans");
    const sheet = gallery.locator(".mobile-sheet");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await intent(page, { type: "select-plan", planId: (await snapshot(page)).resources.plans.value.plans[0].id });
    await expect(gallery.getByRole("heading", { level: 2 })).toHaveText("Daily clean");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await intent(page, { type: "set-plan-view", view: "edit" });
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await intent(page, { type: "set-plan-view", view: "run" });
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });

  test("Discard changes? names the saved plan or area, or says the new one is lost", async ({ page }) => {
    const gallery = await wide(page, "plan-dirty");
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveAccessibleDescription("Your changes to \"Daily clean\" haven't been saved, and discarding them can't be undone.");
    await expect(dialog.getByRole("button")).toHaveText(["Keep editing", "Save", "Discard"]);
    await expect(dialog.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
    await scenario(gallery, "plan-new");
    await patch(page, { planDraft: { name: "Evening", dirty: true } });
    await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveAccessibleDescription("This new plan hasn't been saved, and discarding it can't be undone.");
    await expect(dialog.getByRole("button"), "a plan with no rooms can't be saved").toHaveText(["Keep editing", "Discard"]);
    await scenario(gallery, "area-review-new");
    await gallery.getByRole("button", { name: "Back to Your areas", exact: true }).click();
    await expect(dialog).toHaveAccessibleDescription("This new area hasn't been saved, and discarding it can't be undone.");
    await scenario(gallery, "area-review-rebind");
    await patch(page, { areaDraft: { dirty: true } });
    await gallery.getByRole("button", { name: "Back to Your areas", exact: true }).click();
    await expect(dialog).toHaveAccessibleDescription("Your changes to \"Entryway\" haven't been saved, and discarding them can't be undone.");
  });

  test("Save in Discard changes? waits while saving, then goes on, or keeps the draft after a failure", async ({ page }) => {
    const gallery = await wide(page, "plan-dirty");
    // The gallery has no writes: the test plays the write, which answers the
    // dialog through the action's `settled` callback, as effects.ts does.
    await page.evaluate((tag) => {
      window.__actions = [];
      window.__settled = [];
      document.querySelector(tag).addEventListener("matic-workspace-action", (event) => {
        window.__actions.push(event.detail.id);
        window.__settled.push(event.detail.settled);
      });
    }, GALLERY_TAG);
    const settle = (saved) => page.evaluate((value) => window.__settled.shift()(value), saved);
    const cancel = gallery.getByRole("button", { name: "Cancel", exact: true });
    const dialog = gallery.getByRole("dialog", { name: "Discard changes?" });
    const pending = { command: "pending", pendingAction: "save-plan" };
    await cancel.click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(await page.evaluate(() => window.__actions)).toEqual(["save-plan"]);
    await patch(page, pending);
    for (const name of ["Keep editing", "Save", "Discard"]) {
      await expect(dialog.getByRole("button", { name, exact: true })).toHaveAttribute("aria-disabled", "true");
    }
    await expect(dialog.locator("#dialog-detail")).toContainText("Saving…");
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Discard", exact: true }).click({ force: true });
    await expect(dialog).toBeVisible();
    await patch(page, { command: "idle", notice: {
      tone: "error", key: "v4_notice_plan_save_failed",
      fallback: "Home Assistant can't confirm the plan was saved, so check your plans, then try again.",
    } });
    await expect(dialog, "the notice alone does not answer the dialog's save").toBeVisible();
    await settle(false);
    await expect(dialog).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ workflow: "plan", planView: "edit", planDraft: { dirty: true } });
    await expect(cancel).toBeFocused();

    await cancel.click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await patch(page, pending);
    await patch(page, {
      command: "idle", notice: { tone: "success", key: "v4_notice_plan_saved", fallback: "Plan saved" },
      planDraft: { dirty: false, name: "Saved name" },
    });
    await settle(true);
    await expect(dialog).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ planView: "run", planDraft: { dirty: false, name: "Saved name" } });
    expect(await page.evaluate(() => window.__actions)).toEqual(["save-plan", "save-plan"]);
  });

  test("Save in Discard changes? saves the plan and goes on to Run", async ({ page }) => {
    const { panel } = await openPanelPlan(page);
    await panel.getByRole("textbox", { name: "Plan name" }).fill("Daily tidy");
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    await panel.getByRole("dialog", { name: "Discard changes?" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect(panel.getByRole("dialog")).toHaveCount(0);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Daily tidy");
    await expect(panel.locator("[data-notice-slot]")).toHaveText("Plan saved");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service, data }) => [service, data.name])))
      .toEqual([["save_plan", "Daily tidy"]]);
  });

  test("Delete from Edit lands on the picker with Plan deleted and focus on its heading", async ({ page }) => {
    const { panel } = await openPanelPlan(page);
    await panel.getByRole("button", { name: "More actions", exact: true }).click();
    await panel.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await panel.getByRole("dialog", { name: "Delete plan?" }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel.getByRole("heading", { level: 2, name: "Plans" })).toBeFocused();
    await expect(panel.locator("[data-notice-slot]")).toHaveText("Plan deleted");
    await expect(panel.locator("[data-notice-toast]")).toHaveText("Plan deleted");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(({ service, data }) => [service, data])))
      .toEqual([["delete_plan", { plan: "daily" }]]);
  });
});
