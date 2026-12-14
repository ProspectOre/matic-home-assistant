import { expect, test } from "@playwright/test";

// A saved plan room that a map edit in the Matic app re-created with a new
// ID: Run cleans the rest and names the skipped room, and Edit moves it to
// the room now on the map with its name, keeping its settings. Unticking it
// in Edit removes it instead, as delete_plan_room did before 0.6.

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

async function loadGallery(page, scenario) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ tag, selectedScenario }) => {
    await import("/map_studio_v4-review/review.js");
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario });
  const gallery = page.locator(GALLERY_TAG);
  await expect(gallery.getByRole("heading", { level: 2 })).toBeAttached();
  await expect(gallery.getByRole("status").filter({ hasText: /^Loading…$/u })).toHaveCount(0);
  return gallery;
}

test("a re-created plan room is skipped in Run and moved in Edit", async ({ page }) => {
  const gallery = await loadGallery(page, "plan-run-room-missing");
  await expect(gallery.getByRole("list", { name: /^(Next run|In this plan|After this run)$/ }).getByRole("listitem")).toHaveCount(3);
  await expect(gallery.locator("[data-missing-rooms]")).toHaveText("Bedroom Reconnect");
  await gallery.getByRole("button", { name: "Bedroom Reconnect" }).click();
  const list = gallery.getByRole("list", { name: "Rooms", exact: true });
  const stale = list.locator("li", { has: page.locator("[data-room-missing]") });
  await expect(stale).toContainText("Bedroom");
  await expect(stale).toContainText("Reconnect to the current map. Settings stay the same, but the schedule count restarts.");
  // Its saved settings show, but stay as they are until it moves.
  await expect(stale.locator("[data-room-disclosure]")).toHaveCount(0);
  await stale.getByRole("button", { name: "Reconnect Bedroom", exact: true }).click();

  await expect(list.locator("[data-room-missing]")).toHaveCount(0);
  await expect(list.locator("[data-room-relink]")).toHaveCount(0);
  await expect(list.getByRole("button", { name: "Settings for Bedroom" })).toBeFocused();
  const draft = await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft);
  expect(draft.dirty).toBe(true);
  const moved = draft.rooms.at(-1);
  expect(moved.roomId).not.toBe("room-gone");
  expect(moved).toMatchObject({ cleaningMode: "vacuum", coverageSetting: "quick", cadence: { coverageEveryN: 3 } });
  expect(draft.rooms.filter((room) => room.roomId === moved.roomId)).toHaveLength(1);
});

test("a plan room no longer on the map can be removed in Edit", async ({ page }) => {
  const gallery = await loadGallery(page, "plan-run-room-missing");
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const plans = state.resources.plans;
    const updated = plans.value.plans.map(plan => plan.id !== state.planDraft.id ? plan : {
      ...plan, nextRunPreview: { ...plan.nextRunPreview,
        missingRooms: plan.nextRunPreview.missingRooms.map(room => ({ ...room, matchRoomId: null })),
      },
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...plans, value: { ...plans.value, plans: updated } },
    } });
  });
  await gallery.getByRole("button", { name: "Bedroom Review room" }).click();
  await expect(gallery.locator("[data-room-relink]")).toHaveCount(0);
  await expect(gallery.getByText(/Uncheck it to remove it/)).toBeVisible();
  const list = gallery.getByRole("list", { name: "Rooms", exact: true });
  const stale = list.locator("li", { has: page.locator("[data-room-missing]") });
  const draftIds = async () => (await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft.rooms)).map((room) => room.roomId);
  const before = await draftIds();
  expect(before).toContain("room-gone");
  // click, not uncheck: the unticked row leaves the list, so its state can't be read back.
  await stale.getByRole("checkbox", { name: "Include Bedroom", exact: true }).click();

  await expect(list.locator("[data-room-missing]")).toHaveCount(0);
  const draft = await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft);
  expect(draft.dirty).toBe(true);
  // Only the missing room leaves; the others keep their place.
  expect(draft.rooms.map((room) => room.roomId)).toEqual(before.filter((id) => id !== "room-gone"));
});

test("Reconnect a room from a skipped plan on a phone @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "plan-run-room-missing");
  await gallery.evaluate(el => { el.narrow = true; });
  await gallery.locator("[data-missing-rooms] button").click();
  const reconnect = gallery.locator("[data-room-relink]");
  await expect(reconnect).toBeVisible();
  await expect(reconnect).toBeInViewport({ ratio: 1 });
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("reconnect-room.png"), scale: "css", animations: "disabled" });
});

test("daily limit with unconfirmed app history skips only the affected room @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "plan-saved-intelligent");
  await gallery.evaluate(el => {
    el.narrow = true;
    const state = el.getWorkspaceSnapshot();
    const resource = state.resources.plans;
    const plans = resource.value.plans.map(plan => {
      if (plan.id !== state.planDraft.id) return plan;
      const preview = plan.nextRunPreview;
      return { ...plan, nextRunEstimateSeconds: null, nextRunPreview: { ...preview,
        steps: preview.steps.filter(step => step.roomId !== "room-a"),
        dailyLimitHeldRooms: [{ roomId: "room-a", name: "Kitchen", limit: 2, completedToday: 0,
          reached: true, reason: "completion_history_unverified" }],
      } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...resource, value: { ...resource.value, plans } } } });
  });
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  const next = gallery.getByRole("list", { name: "Next run" });
  await expect(next.getByRole("listitem")).toHaveCount(2);
  await expect(next).not.toContainText("Kitchen");
  await expect(gallery.locator("[data-daily-limit-held]")).toHaveText("Kitchen Today’s clean count is unavailable");
  await expect(gallery.getByText(/Daily limit reached|Resets at midnight/)).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: /^Run plan/ })).toBeEnabled();
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("app-clean.png"), scale: "css", animations: "disabled" });
});
