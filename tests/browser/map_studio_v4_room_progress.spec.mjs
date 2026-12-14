import { expect, test } from "@playwright/test";
import { loadGallery, patchState, snapshot } from "./map_studio_v4_gallery_fixture.mjs";

test("room reset only mentions a next-clean request for the affected count @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true });
  const { resources } = await snapshot(page);
  const { plans } = resources;
  const catalog = plans.value;
  catalog.plans[0].rooms[0].cadence.doCoverageNext = true;
  await patchState(gallery, { resources });
  await gallery.evaluate(el => {
    el.resetActions = [];
    el.addEventListener("matic-workspace-action", event => el.resetActions.push(event.detail));
  });
  const more = gallery.getByRole("button", { name: "More for Kitchen" });
  for (const kind of ["mopping", "vacuum rotation"]) {
    await more.click();
    await gallery.getByRole("menuitem", { name: `Reset ${kind} progress for Kitchen` }).click();
    const dialog = gallery.getByRole("dialog", { name: `Reset ${kind} progress?` });
    await expect(dialog).toContainText("Kitchen will restart at zero across all plans using room defaults");
    if (kind === "mopping") {
      await expect(dialog).not.toContainText("next clean");
      await dialog.screenshot({ path: info.outputPath("room-reset.png"), scale: "css", animations: "disabled" });
    } else await expect(dialog).toContainText("cancels the request");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await gallery.evaluate(el => el.resetActions)).toEqual([]);
  }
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
