import { expect, test } from "@playwright/test";

// Activity's clean rows and filters on the interface stage.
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

test("an opened clean that was stopped says so, with the rooms it finished", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRuns(page);
  const row = page.locator('[data-run="run-3"]');
  const show = (patch) => page.locator("matic-map-studio-gallery-v0-4-0").evaluate((element, applied) => {
    const state = element.getWorkspaceSnapshot();
    const runs = state.resources.runs;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value,
      runs: runs.value.runs.map((run) => run.id === "run-3" ? { ...run, ...applied } : run) } } } });
  }, patch);
  await row.click();
  await show({ ending: "stopped", source: "home_assistant" });
  await expect(row.locator(".result")).toHaveText("Stopped from Home Assistant · Living room and Office not finished");
  // The robot's own record doesn't say who stopped it.
  await show({ ending: "stopped", source: "robot" });
  await expect(row.locator(".result")).toHaveText("Stopped before it finished · Living room and Office not finished");
  // A finished clean needs no count.
  await show({ ending: "finished", outcome: "finished" });
  await expect(row.locator(".result")).toHaveText("Finished");
});

for (const dir of ["ltr", "rtl"]) {
  test(`the three filters share one row on a phone without cutting their text (${dir})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openRuns(page, `&dir=${dir}`);
    const filters = page.locator(".scope-filters select");
    await expect(filters).toHaveCount(3);
    const boxes = await filters.evaluateAll((selects) => selects.map((select) => {
      const style = getComputedStyle(select);
      const probe = document.createElement("span");
      probe.style.font = style.font;
      probe.style.whiteSpace = "pre";
      probe.textContent = select.selectedOptions[0]?.textContent ?? "";
      select.getRootNode().append(probe);
      const text = probe.getBoundingClientRect().width;
      probe.remove();
      const box = select.getBoundingClientRect();
      const room = select.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
      return { top: Math.round(box.top), height: box.height, text, room };
    }));
    expect(new Set(boxes.map(({ top }) => top)).size).toBe(1);
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.text).toBeLessThanOrEqual(box.room);
    }
  });
}

for (const [today, label] of [["2026-12-16T12:00:00Z", "Oct 28"], ["2027-01-10T12:00:00Z", "Oct 28, 2026"]]) {
  test(`a day filter choice names its year only outside the current year (today ${today.slice(0, 10)})`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(today));
    await openRuns(page);
    const day = page.getByRole("combobox", { name: "Day", exact: true });
    await expect(day.locator('option[value="2026-10-28"]')).toHaveText(label);
  });
}
