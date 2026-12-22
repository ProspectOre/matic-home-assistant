import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";
import { setupEffects } from "./manual_preview_harness.mjs";

test("adding a queue room sends the requested room settings", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const state = h.store.value;
    await h.effects.executeAction({
      id: "change-queue", change: "clean_room_again", kind: "room", targetId: "room-a", name: "Kitchen",
      cleaningMode: "mop", coverageSetting: "quick",
      scope: {
        ownerUserKey: state.owner?.userKey ?? null,
        ownerEntryKey: state.owner?.entryKey ?? null,
        entryId: state.selection.entryId,
        floorId: state.selection.floorId,
        generation: state.generation,
        catalog: state.resources.plans.value,
        revision: state.queueScopeRevision,
      },
    });
    const call = h.calls.at(-1);
    h.effects.dispose();
    return call;
  });

  expect(result).toEqual(["matic_robot", "clean_room_again", {
    room: "room-a", cleaning_mode: "mop", coverage_setting: "quick",
  }, "vacuum.synthetic"]);
});

test("the current list leads the phone panel and opening a row's menu changes nothing @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "cleaning-live-queue", narrow: true });
  const list = gallery.getByRole("list", { name: "This clean", exact: true });
  await expect(list).toBeVisible();
  const target = list.getByRole("listitem").last();
  const name = await target.locator("strong").innerText();
  await expect(list.getByRole("combobox")).toHaveCount(0);
  await page.evaluate(() => {
    window.queueActions = [];
    document.addEventListener("matic-workspace-action", event => window.queueActions.push(event.detail.id));
  });
  await target.getByRole("button", { name: `Change ${name}`, exact: true }).click();
  await expect(target.getByRole("group", { name: `Change ${name}` })).toBeVisible();
  for (const control of await target.locator("button:visible, select:visible").all()) {
    expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => window.queueActions)).toEqual([]);
});

test("queue mutations respect the motion guard even from a stale editor @safety", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const request = { id: "change-queue", kind: "room", targetId: "room-a", name: "Kitchen",
      cleaningMode: "mop", coverageSetting: "quick" };
    for (const command of ["starting", "settling", "failed", "idle"]) {
      h.store.replace({ ...h.store.value, command, unconfirmedStart: command === "failed" || command === "idle" });
      for (const change of ["skip_room", "clean_room_next", "clean_room_again"])
        await h.effects.executeAction({ ...request, change, scope: h.queueScope() });
    }
    const guarded = h.calls.length;
    h.store.replace({ ...h.store.value, unconfirmedStart: false });
    await h.effects.executeAction({ ...request, change: "clean_room_again", scope: h.queueScope() });
    h.effects.dispose();
    return { guarded, calls: h.calls.map(call => call[1]) };
  });
  expect(result).toEqual({ guarded: 0, calls: ["clean_room_again"] });
});
