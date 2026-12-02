import { expect, test } from "@playwright/test";
import { setupEffects } from "./manual_preview_harness.mjs";

test("adding a queue room sends the requested room settings", async ({ page }) => {
  await setupEffects(page);
  const result = await page.evaluate(async () => {
    const h = window.manualPreviewHarness;
    h.store.replace({ ...h.store.value, activity: "cleaning" });
    await h.waitQueueController();
    const state = h.store.value;
    await h.effects.executeAction({
      id: "change-queue", change: "clean_room_again", roomId: "room-a", room: "Kitchen",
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

