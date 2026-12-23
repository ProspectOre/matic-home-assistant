// Duplicate in a plan's menu, the room count Edit shares with the plan list,
// and Save staying in view with what it waits for.
import { expect, test } from "@playwright/test";
import { loadGallery, snapshot } from "./map_studio_v4_gallery.mjs";

const patch = (gallery, change) => gallery.evaluate((element, next) => {
  const state = element.getWorkspaceSnapshot();
  const plans = { ...state.resources.plans, ...next.plans };
  element.replaceWorkspaceState({
    ...state, ...next.state,
    host: { ...state.host, ...next.host },
    planDraft: { ...state.planDraft, ...next.draft },
    resources: { ...state.resources, plans: next.catalog ? { ...plans, value: { ...plans.value, ...next.catalog } } : plans },
  });
}, change);

const duplicate = async (gallery) => {
  await gallery.getByRole("button", { name: "More actions", exact: true }).click();
  await gallery.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
};

const saveReason = (gallery) => gallery.locator("#primary-reason");

test("Duplicate opens an unsaved copy with the plan's rooms, custom areas and rules", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
  const saved = (await snapshot(page)).planDraft;
  await duplicate(gallery);
  await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue(`Copy of ${saved.name}`);
  const copy = (await snapshot(page)).planDraft;
  expect(copy).toMatchObject({ id: null, dirty: true, enabled: saved.enabled, runBehavior: saved.runBehavior });
  expect(copy.rooms.map((room) => room.roomId)).toEqual(saved.rooms.map((room) => room.roomId));
  expect(copy.areas).toEqual(saved.areas);
  for (const room of copy.rooms) {
    for (const key of ["cadenceProgress", "cadenceReasons", "dailyLimit"]) expect(room).not.toHaveProperty(key);
  }
  await expect(gallery.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("a second copy gets the next free name, and a room off the map stays out", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-run-room-missing" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const name = state.planDraft.name;
    const other = plans.value.plans.find((plan) => plan.id !== state.planDraft.id);
    element.replaceWorkspaceState({ ...state, planView: "edit", directPlanEdit: true, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value,
      plans: [...plans.value.plans, { ...other, id: "copy", name: `COPY of ${name}` }] } } } });
  });
  const saved = (await snapshot(page)).planDraft;
  await duplicate(gallery);
  const copy = (await snapshot(page)).planDraft;
  expect(copy.name).toBe(`Copy of ${saved.name} (2)`);
  expect(saved.rooms.map((room) => room.roomId)).toContain("room-gone");
  expect(copy.rooms.map((room) => room.roomId)).toEqual(saved.rooms.map((room) => room.roomId).filter((id) => id !== "room-gone"));
});

test("Duplicate waits for an unsaved change", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
  await patch(gallery, { draft: { name: "Changed", dirty: true } });
  await gallery.getByRole("button", { name: "More actions", exact: true }).click();
  const item = gallery.getByRole("menuitem", { name: "Duplicate", exact: true });
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toHaveAccessibleDescription("Save or discard your changes first.");
  await item.dispatchEvent("click");
  expect((await snapshot(page)).planDraft).toMatchObject({ name: "Changed", dirty: true });
});

test("a plan over the room limit can be deleted but not duplicated", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-areas" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const extra = Array.from({ length: 101 }, (_, index) => ({ ...plans.value.rooms[0], roomId: `extra-${index}`, name: `Room ${index}` }));
    const rooms = extra.map(({ roomId }) => ({ ...state.planDraft.rooms[0], roomId }));
    element.replaceWorkspaceState({ ...state, planDraft: { ...state.planDraft, rooms },
      resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms: [...plans.value.rooms, ...extra] } } } });
  });
  await gallery.getByRole("button", { name: "More actions", exact: true }).click();
  const item = gallery.getByRole("menuitem", { name: "Duplicate", exact: true });
  await expect(item).toHaveAccessibleDescription("Can't duplicate this plan until it has 100 rooms or fewer.");
  await expect(gallery.getByRole("menuitem", { name: "Delete", exact: true })).not.toHaveAttribute("aria-disabled", "true");
  await item.dispatchEvent("click");
  expect((await snapshot(page)).planDraft.id).not.toBeNull();
});

test("Edit counts a plan's rooms as the plan list does", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-run-room-missing" });
  await patch(gallery, { state: { planView: "edit", directPlanEdit: true } });
  const summary = gallery.locator("[data-rooms-summary]");
  await expect(summary).toContainText("3 rooms · 1 skipped");
  // An edit no longer matches the next run, so it counts the rooms on the map.
  await patch(gallery, { draft: { dirty: true } });
  await expect(summary).toContainText("3 rooms · 1 skipped");
  await patch(gallery, { state: { workflow: "plans" }, draft: { dirty: false } });
  await expect(gallery.getByRole("list").getByText("3 rooms · 1 skipped")).toBeVisible();
});

test("Save stays in view and says what it waits for", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-edit-loading" });
  const save = gallery.getByRole("button", { name: "Save", exact: true });
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await expect(saveReason(gallery)).toHaveText("Can't save until your plans finish loading.");
  await patch(gallery, { plans: { status: "error" } });
  await expect(saveReason(gallery)).toHaveText("Can't save because your plans didn't load. Choose Try again.");
  await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await patch(gallery, { plans: { status: "ready" }, host: { connected: false } });
  await expect(saveReason(gallery)).toHaveText("Can't save until Home Assistant reconnects.");
  await patch(gallery, { host: { connected: true } });
  await expect(save).toBeEnabled();
  await patch(gallery, { state: { activity: "stopping" } });
  await expect(save).toBeVisible();
});
