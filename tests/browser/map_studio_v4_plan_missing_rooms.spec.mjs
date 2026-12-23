import { spaceTab } from "./map_studio_v4_space_nav.mjs";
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
  await expect(stale).toContainText("Reconnect to the current map. Settings stay the same, but the routine's count restarts.");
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
  await expect(gallery.getByRole("button", { name: "Check again" })).toBeEnabled();
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("app-clean.png"), scale: "css", animations: "disabled" });
});

for (const width of [320, 390]) {
  test(`daily limit history expands in place on a 20-room floor at ${width}px @mobile`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    const gallery = await loadGallery(page, "home-shortcuts");
    await gallery.evaluate(el => {
      el.narrow = true;
      el.shadowRoot.querySelector(".stage").style.blockSize = "100dvh";
      const state = el.getWorkspaceSnapshot();
      const resource = state.resources.plans;
      const cleans = ["app", "home_assistant", "button", "schedule", "unknown"].map((source, i) =>
        ({ source, minute: 975 - i * 135 }));
      const rooms = Array.from({ length: 20 }, (_, i) => i === 0
        ? { ...resource.value.rooms[0], dailyLimit: { limit: 6, completedToday: cleans.length, reached: false, cleans } }
        : resource.value.rooms[i] ?? { roomId: `extra-${i}`, name: `Room ${i + 1}` });
      el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: {
        ...resource, value: { ...resource.value, rooms },
      } } });
    });
    await gallery.getByRole("navigation", { name: "Spaces" }).getByRole("button", { name: "Plans", exact: true }).click();
    await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
    await gallery.locator(".mobile-sheet").evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    await gallery.getByText("Daily clean limits", { exact: true }).click();
    const rooms = gallery.locator("[data-limit-room]");
    await expect(rooms).toHaveCount(20);
    await expect.poll(() => gallery.locator(".sheet-body").evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    const room = rooms.first();
    await room.locator("summary").first().click();
    const earlier = room.locator(".limit-earlier summary");
    await expect(earlier).toHaveText("Earlier cleans (3)");
    await expect(room.getByRole("listitem")).toHaveCount(2);
    await expect(room.getByText("Completed clean")).toBeHidden();
    await gallery.locator(".mobile-sheet").evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    await expect(gallery.locator(".ms-tabbar")).toBeInViewport({ ratio: 0.99 });
    const top = gallery.locator(".panel-top");
    expect(await top.evaluate(el => el.clientHeight >= el.scrollHeight)).toBe(true);
    if (width === 390) await gallery.locator(".mobile-sheet").screenshot({
      path: info.outputPath("earlier-cleans.png"), scale: "css", animations: "disabled",
    });
    await earlier.press("Enter");
    await expect(room.getByRole("listitem")).toHaveCount(5);
    await expect(room.getByText("Completed clean")).toBeVisible();
    expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await earlier.press("Space");
    await expect(earlier).toBeFocused();
    await expect(room.getByRole("listitem")).toHaveCount(2);
    const custom = room.locator("[data-custom-limit]");
    await custom.click();
    const field = room.getByRole("textbox");
    await expect(field).toHaveValue("6");
    await expect(field).toBeFocused();
    await expect(room.getByText(/Current limit/)).toHaveCount(0);
    const save = room.getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await field.press("4");
    await expect(field).toHaveValue("4");
    await expect(field).toHaveAccessibleDescription("Saving will skip this room until midnight.");
    await expect(save).toBeEnabled();
    expect(await save.evaluate(el => el.getBoundingClientRect().top === el.parentElement.querySelector("input").getBoundingClientRect().top)).toBe(true);
    if (width === 390) await gallery.locator(".mobile-sheet").screenshot({
      path: info.outputPath("custom-entry.png"), scale: "css", animations: "disabled",
    });
    await field.fill("101");
    await expect(save).toBeDisabled();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await field.press("Escape");
    await expect(custom).toBeFocused();
    await rooms.last().locator("summary").click();
    await expect(rooms.last().locator(".limit-options")).toBeVisible();
    await expect(rooms.last().locator(".limit-history")).toHaveCount(0);
  });
}

test("Skipped rooms stay separate from the next run and explain a blocked plan @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "plan-run-room-missing");
  await gallery.evaluate(el => { el.narrow = true; });
  const next = gallery.getByRole("list", { name: "Next run" });
  const preview = (blocker, uncertain = false) => gallery.evaluate((el, [blocker, uncertain]) => {
    const state = el.getWorkspaceSnapshot();
    const catalog = state.resources.plans.value;
    const plans = catalog.plans.map(plan => {
      if (plan.id !== state.planDraft.id) return plan;
      const base = plan.nextRunPreview;
      const limited = { roomId: "room-c", name: "Office", completedToday: 2, limit: 2, reached: true };
      if (uncertain) limited.reason = "completion_history_unverified";
      const occupied = { roomId: "room-b", name: "Living room", sensor: "binary_sensor.living" };
      return { ...plan, nextRunEstimateSeconds: null, nextRunPreview: { ...base, blocker,
        steps: blocker ? [] : base.steps.slice(0, 1),
        heldRooms: blocker === "plan_rooms_held" ? base.steps.map(step => ({ ...occupied, name: step.name, roomId: step.roomId })) : [occupied],
        dailyLimitHeldRooms: blocker === "plan_rooms_held" ? [] : blocker
          ? [limited, { ...limited, name: "Kitchen", roomId: "room-a" }] : [limited],
      } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...state.resources.plans, value: { ...catalog, plans } },
    } });
  }, [blocker, uncertain]);
  await preview(null);
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  const skipped = gallery.getByRole("list", { name: "Skipped for now" });
  await expect(skipped.getByRole("listitem")).toHaveText(["Living room Occupied", "Office Daily limit reached · 2 of 2", "Bedroom Reconnect"]);
  await expect(next.getByRole("listitem")).toHaveCount(1);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("skipped-rooms.png"), scale: "css", animations: "disabled" });
  const office = skipped.locator('[data-limit-room="room-c"]');
  await office.locator("summary").click();
  await expect(office.getByRole("button", { name: "2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(office.getByText("Applies to plans and one-time cleans.")).toBeVisible();
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("skipped-limit.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate(el => {
    window.__limitActions = [];
    el.shadowRoot.querySelector("matic-map-shell-v4").addEventListener("matic-workspace-intent", event => {
      window.__limitActions.push(event.detail);
    }, { capture: true });
  });
  await office.getByRole("button", { name: "3", exact: true }).click();
  expect(await page.evaluate(() => window.__limitActions)).toEqual([
    { type: "set-room-daily-limit", roomId: "room-c", limit: 3 },
  ]);
  await office.locator("summary").press("Escape");
  await preview("daily_limit_reached");
  await expect(next).toHaveCount(0);
  await expect(gallery.getByText("Daily limits reset at midnight.", { exact: true }).first()).toBeVisible();
  await expect(gallery.getByRole("button", { name: /^Run plan/ })).toBeDisabled();
  await preview("daily_limit_reached", true);
  await expect(skipped).toContainText("Today’s clean count is unavailable");
  await expect(gallery.getByText("Daily limits reset at midnight.", { exact: true })).toHaveCount(0);
  await expect(gallery.getByText("Today’s clean count is unavailable", { exact: true }).first()).toBeVisible();
  await preview("plan_rooms_held");
  await expect(next).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Check again", exact: true })).toBeVisible();
});

test("daily limit reached by every room in the plan @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "plan-saved-intelligent");
  await gallery.evaluate(el => {
    el.narrow = true;
    const state = el.getWorkspaceSnapshot();
    el.__eligiblePlanState = state;
    const resource = state.resources.plans;
    const plans = resource.value.plans.map(plan => {
      if (plan.id !== state.planDraft.id) return plan;
      const dailyLimitHeldRooms = plan.rooms.map(({ roomId }, index) => ({
        roomId, name: resource.value.rooms.find(room => room.roomId === roomId).name,
        limit: index + 1, completedToday: index + 1, reached: true,
      }));
      return { ...plan, nextRunEstimateSeconds: null, nextRunPreview: { ...plan.nextRunPreview,
        steps: [], blocker: "daily_limit_reached", previewToken: null, dailyLimitHeldRooms,
      } };
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...resource, value: { ...resource.value, plans } } } });
  });
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  await expect(gallery.locator("[data-daily-limit-held]")).toHaveCount(3);
  const list = gallery.getByRole("list", { name: "Daily limits reached" });
  const run = gallery.getByRole("button", { name: /^Run plan/ });
  await expect(run).toHaveCount(0);
  await expect(gallery.getByText("Reset at midnight", { exact: true })).toBeVisible();
  await expect(list.locator(".limit-value")).toHaveText([
    "1 of 1 completed today", "2 of 2 completed today", "3 of 3 completed today",
  ]);
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("all-limits-run.png"), scale: "css", animations: "disabled" });
  await list.locator("summary").first().click();
  await expect(list.getByRole("button", { name: "1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await list.locator("summary").first().click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const resource = structuredClone(state.resources.plans);
    const plan = resource.value.plans.find(item => item.id === state.planDraft.id);
    for (const room of plan.nextRunPreview.dailyLimitHeldRooms) {
      room.reason = "completion_history_unverified";
      room.completedToday = 0;
    }
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: resource } });
    window.__checks = [];
    el.shadowRoot.querySelector("matic-map-shell-v4").addEventListener("matic-workspace-intent", event => {
      if (event.detail.type !== "set-camera") window.__checks.push(event.detail.type);
    }, { capture: true });
  });
  const unknown = gallery.getByRole("list", { name: "Today’s clean count is unavailable" });
  await expect(unknown.locator(".limit-value")).toHaveText(["1 per day", "2 per day", "3 per day"]);
  await expect(gallery.getByText(/midnight|0 of|Daily limit reached/i)).toHaveCount(0);
  await expect(run).toHaveCount(0);
  const check = gallery.getByRole("button", { name: "Check again" });
  await expect(check).toHaveAccessibleDescription("Today’s clean count is unavailable");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("unknown-count.png"), scale: "css", animations: "disabled" });
  await check.press("Enter");
  expect(await page.evaluate(() => window.__checks)).toEqual(["reload-plans"]);
  await gallery.evaluate(el => el.replaceWorkspaceState(el.__eligiblePlanState));
  await expect(unknown).toHaveCount(0);
  await expect(gallery.locator("#run-heading")).toBeFocused();
  await expect(run).toBeEnabled();
  await expect(gallery.getByRole("list", { name: "Next run" }).getByRole("listitem")).toHaveCount(3);
});

test("occupied rooms leave the next run until the sensor clears @mobile", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "plan-saved-intelligent");
  const update = free => gallery.evaluate((el, free) => {
    el.narrow = true;
    const state = el.__beforeOccupancy ??= el.getWorkspaceSnapshot();
    const resource = structuredClone(state.resources.plans);
    const plan = resource.value.plans.find(item => item.id === state.planDraft.id);
    const preview = plan.nextRunPreview;
    const sensors = ["Island presence", "Sofa sensor", "binary_sensor.office"];
    resource.value.occupancyChoices = sensors.map((name, index) => ({
      entityId: index === 2 ? name : "binary_sensor.room_" + index, name,
    }));
    preview.heldRooms = preview.steps.map((step, i) => ({
      roomId: step.roomId, name: step.name, sensor: resource.value.occupancyChoices[i].entityId,
    })).slice(free);
    preview.steps = preview.steps.slice(0, free);
    if (!free) {
      preview.blocker = "plan_rooms_held";
      preview.previewToken = null;
    }
    plan.nextRunEstimateSeconds = null;
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: resource } });
  }, free);
  await update(0);
  const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
  if (await expand.isVisible()) await expand.press("Enter");
  const list = gallery.getByRole("list", { name: "All rooms are occupied" });
  await expect(list.locator("[data-held-rooms]")).toHaveCount(3);
  await expect(list).not.toContainText("binary_sensor");
  const run = gallery.getByRole("button", { name: /^Run plan/ });
  await expect(run).toHaveCount(0);
  const check = gallery.getByRole("button", { name: "Check again" });
  await expect(check).toHaveAccessibleDescription("All rooms are occupied");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("occupied-rooms.png"), scale: "css", animations: "disabled" });
  await check.press("Enter");
  await update(1);
  await expect(run).toBeEnabled();
  await expect(gallery.getByRole("list", { name: "Next run" }).getByRole("listitem")).toHaveCount(1);
  await expect(gallery.locator("[data-held-rooms]")).toHaveCount(2);
  await expect(check).toBeEnabled();
  await update(3);
  await expect(check).toHaveCount(0);
  await expect(gallery.locator("[data-held-rooms]")).toHaveCount(0);
});

test("occupied rooms replace Run with Check again on Home and Plans @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, "home-shortcuts");
  await gallery.evaluate(el => {
    el.narrow = true;
    const state = el.getWorkspaceSnapshot();
    const resource = structuredClone(state.resources.plans);
    const plan = resource.value.plans.find(item => item.id === "daily");
    plan.nextRunPreview = { ...plan.nextRunPreview, steps: [], blocker: "plan_rooms_held",
      previewToken: null, heldRooms: plan.rooms.map(({ roomId }) => ({
        roomId, name: resource.value.rooms.find(room => room.roomId === roomId).name,
        sensor: "binary_sensor.presence",
      })) };
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: resource } });
  });
  const shortcut = gallery.locator(".quick-actions .saved-row").filter({ hasText: "Daily clean" });
  await expect(shortcut.getByRole("button", { name: "Check again" })).toHaveAccessibleDescription("All rooms are occupied");
  await spaceTab(gallery, "Plans").click();
  await expect(gallery.locator('[data-plan-row="daily"]')).toContainText("All rooms are occupied");
  await expect(gallery.getByRole("button", { name: "Check again" })).toHaveAccessibleDescription("All rooms are occupied");
});
