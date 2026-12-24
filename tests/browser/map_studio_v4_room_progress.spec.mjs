import { expect, test } from "@playwright/test";
import { loadGallery, patchState, snapshot } from "./map_studio_v4_gallery_fixture.mjs";

test("room reset only mentions a next-clean request for the affected count @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true });
  const { resources } = await snapshot(page);
  const { plans } = resources;
  const catalog = plans.value;
  catalog.plans[0].rooms[0].cadence.doCoverageNext = true;
  const daily = catalog.plans[0];
  catalog.plans.push({ ...daily, id: "weekend", name: "Weekend" },
    { ...daily, id: "private", name: "Private", rooms: daily.rooms.map(room => ({ ...room, cadence: undefined })) });
  await patchState(gallery, { resources });
  await gallery.evaluate(el => {
    el.resetActions = [];
    el.addEventListener("matic-workspace-action", event => el.resetActions.push(event.detail));
  });
  const more = gallery.getByRole("button", { name: "More for Kitchen" });
  for (const kind of ["mop", "vacuum"]) {
    await more.click();
    await gallery.getByRole("menuitem", { name: `Reset ${kind} count for Kitchen` }).click();
    const dialog = gallery.getByRole("dialog", { name: `Reset ${kind} count?` });
    await expect(dialog).toContainText("Kitchen's shared count returns to zero for \"Daily clean\" and \"Weekend\".");
    await expect(dialog).not.toContainText("Private");
    await expect(dialog).toContainText(`The ${kind === "mop" ? "vacuum" : "mop"} count and cleaning history stay the same.`);
    if (kind === "mop") {
      await expect(dialog).not.toContainText("next clean");
      await dialog.screenshot({ path: info.outputPath("room-reset.png"), scale: "css", animations: "disabled" });
    } else await expect(dialog).toContainText("cancels the extra work requested for the next clean");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await gallery.evaluate(el => el.resetActions)).toEqual([]);
  }
  daily.rooms[0].cadence.scope = "plan";
  await patchState(gallery, { resources });
  await more.click();
  await gallery.getByRole("menuitem", { name: "Reset mop count for Kitchen" }).click();
  const privateReset = gallery.getByRole("dialog", { name: "Reset mop count?" });
  await expect(privateReset).toContainText("Kitchen's count returns to zero in this plan only.");
  await expect(privateReset).not.toContainText("Weekend");
  await privateReset.getByRole("button", { name: "Cancel" }).click();
  expect(await gallery.evaluate(el => el.resetActions)).toEqual([]);
});

test("blocked room actions share one explanation @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true });
  const { resources, planDraft } = await snapshot(page);
  resources.plans.value.rooms.find(room => room.roomId === "room-a").sharedDeleteToken = "a".repeat(64);
  await patchState(gallery, { resources, planDraft: { ...planDraft, dirty: true } });
  await gallery.getByRole("button", { name: "More for Kitchen" }).click();
  const items = gallery.getByRole("menuitem");
  await expect(items).toHaveCount(3);
  const reason = "Save or cancel your changes first.";
  await expect(gallery.locator(".room-more__reason")).toHaveText([reason]);
  for (const item of await items.all()) {
    await expect(item).toHaveAccessibleDescription(reason);
    await expect(item).toBeDisabled();
  }
});
