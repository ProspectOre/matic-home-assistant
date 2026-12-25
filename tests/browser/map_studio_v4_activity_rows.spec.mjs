import { expect, test } from "@playwright/test";

// Activity's clean rows and their pages on the interface stage.
async function openRuns(page, hash = "") {
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#steps=runs${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
}

test("a plan's clean row names its rooms and keeps an unreported result honest", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRuns(page);
  const daily = page.locator('[data-run="run-3"]');
  await expect(daily.locator("strong")).toHaveText("Daily clean");
  await expect(daily.locator(".run-rooms")).toHaveText("Kitchen, Living room + 1");
  await expect(daily).toContainText("Stopped early · Low battery · Living room and Office not finished");
  // A run without a plan is already titled by its rooms, so it does not repeat them.
  const robot = page.locator('[data-run="robot-1"]');
  await expect(robot.locator("strong")).toHaveText("Bedroom");
  await expect(robot.locator(".run-rooms")).toHaveCount(0);
  await expect(robot).toContainText("Result not reported");
});

test("a clean Matic finished with a room only partly done says so in the list", async ({ page }) => {
  await openRuns(page);
  await page.locator("matic-map-studio-gallery-v0-4-0").evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value,
      runs: runs.value.runs.map((run) => run.id === "robot-1" ? { ...run, outcome: "not_finished", ending: "finished",
        rooms: [{ name: "Kitchen", result: "completed" }, { name: "Office", result: "partial" }] } : run) } } } });
  });
  await expect(page.locator('[data-run="robot-1"] .result')).toContainText("Office not finished");
});

test("a clean's map picture shows unless the map draws its trail", async ({ page }) => {
  await openRuns(page);
  const show = (points, mapSessionKey) => page.locator("matic-map-studio-gallery-v0-4-0").evaluate((element, given) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    const key = given.mapSessionKey ?? state.resources.entry.mapSessionKey;
    element.replaceWorkspaceState({ ...state, runThumbnails: { picture: "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==" },
      trail: { id: "drawn", mapSessionKey: key, segments: [given.points] },
      resources: { ...state.resources, runs: { ...runs, value: { ...runs.value, runs: runs.value.runs.map((run) => run.id === "run-3"
        ? { ...run, thumbnail: "picture", trail: null, trails: [{ id: "drawn", mapSessionKey: key, startedAt: run.startedAt }] } : run) } } } });
  }, { points, mapSessionKey });
  const path = [[1, 1, 100], [2, 1, 110]];
  await page.locator('[data-run="run-3"]').click();
  await expect(page.locator("matic-run-page-v4")).toBeVisible();
  await show(path);
  const picture = page.getByRole("img", { name: "The robot's map of this clean" });
  await expect(page.getByRole("slider", { name: "Clean trail" })).toBeEnabled();
  await expect(picture).toHaveCount(0);
  await show([]);
  await expect(picture).toBeVisible();
  await show(path);
  await expect(picture).toHaveCount(0);
  await show(path, "c".repeat(64));
  await expect(picture).toBeVisible();
});

test("an opened clean that was stopped says so, with the rooms it finished", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRuns(page);
  const result = page.locator("matic-run-page-v4 .result");
  const show = (patch) => page.locator("matic-map-studio-gallery-v0-4-0").evaluate((element, applied) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value,
      runs: runs.value.runs.map((run) => run.id === "run-3" ? { ...run, ...applied } : run) } } } });
  }, patch);
  await page.locator('[data-run="run-3"]').click();
  await show({ ending: "stopped", source: "home_assistant" });
  await expect(result).toHaveText("Stopped from Home Assistant · Living room and Office not finished");
  // The robot's own record doesn't say who stopped it.
  await show({ ending: "stopped", source: "robot" });
  await expect(result).toHaveText("Stopped before it finished · Living room and Office not finished");
  // A finished clean needs no count.
  await show({ ending: "finished", outcome: "finished" });
  await expect(result).toHaveText("Finished");
});

test("a clean that finished normally says so on its page, not on its row", async ({ page }) => {
  await openRuns(page);
  await page.locator("matic-map-studio-gallery-v0-4-0").evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value,
      runs: runs.value.runs.map((run) => run.id === "run-3" ? { ...run, ending: "finished", outcome: "finished" } : run) } } } });
  });
  await expect(page.locator('[data-run="run-3"]')).not.toContainText("Finished");
  await expect(page.locator('[data-run="robot-1"] .result')).toHaveText("Result not reported");
  await page.locator('[data-run="run-3"]').click();
  await expect(page.locator("matic-run-page-v4 .result")).toHaveText("Finished");
});

for (const dir of ["ltr", "rtl"]) {
  test(`the room filter and Map history share one row on a phone without cutting their text (${dir})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openRuns(page, `&dir=${dir}`);
    const tools = page.locator(".tools > *");
    await expect(tools).toHaveCount(2);
    const boxes = await tools.evaluateAll((controls) => controls.map((control) => {
      const { top, height } = control.getBoundingClientRect();
      return { top: Math.round(top), height, fits: control.scrollWidth <= control.clientWidth };
    }));
    expect(new Set(boxes.map(({ top }) => top)).size).toBe(1);
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.fits).toBe(true);
    }
  });
}
