// The plan picker at phone, tablet and desktop widths in both themes: the app
// bar keeps its order, rows are readable and 44 px, and choosing a plan or
// Create a plan opens the right view.
import { expect, test } from "@playwright/test";

import { openPlanPicker, openPlanRules } from "./map_studio_v4_panel_fixture.mjs";

for (const width of [320, 390, 820, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`plan picker separates selection and creation at ${width}px ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/map-studio-v4-audit");
      const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        const plan = state.resources.plans.value.plans[0];
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
          plans: { ...state.resources.plans, value: { ...state.resources.plans.value,
            plans: [plan, { ...plan, id: "second", name: "Evening routine", enabled: false }] } } } });
      });
      const settings = gallery.getByRole("banner").getByRole("button", { name: /^Settings / });
      const title = gallery.getByRole("heading", { name: "Matic Map", exact: true });
      const toggle = gallery.getByRole("button", { name: "Full map", exact: true });
      const [s, t, w] = await Promise.all([settings.boundingBox(), title.boundingBox(), toggle.boundingBox()]);
      expect(t.x + t.width).toBeLessThanOrEqual(s.x);
      expect(s.x + s.width).toBeLessThanOrEqual(w.x);
      await openPlanPicker(gallery);
      await expect(gallery.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
      await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveCount(0);
      await expect(gallery.getByRole("button", { name: /^Run / })).toHaveCount(1);
      await expect(gallery.getByRole("button", { name: "Run Evening routine", exact: true }))
        .toHaveCount(0);
      await expect(gallery.getByRole("button", { name: "Run Daily clean", exact: true }))
        .not.toHaveAttribute("aria-disabled", "true");
      const create = gallery.getByRole("button", { name: "Create a plan", exact: true });
      const choice = gallery.getByRole("button", { name: /^Evening routine.*Paused/ });
      const run = gallery.getByRole("button", { name: "Run Daily clean", exact: true });
      const appearance = await choice.evaluate((element) => {
        const context = document.createElement("canvas").getContext("2d");
        const luminance = color => {
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map(value => value / 255)
            .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
          return r * .2126 + g * .7152 + b * .0722;
        };
        const background = luminance(getComputedStyle(element.closest(".ms-group")).backgroundColor);
        const contrast = [...element.querySelectorAll(".ms-row__title, .ms-row__detail, .ms-row__trail")].map(label => {
          const foreground = luminance(getComputedStyle(label).color);
          return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
        });
        return { background, contrast };
      });
      if (theme === "dark") expect(appearance.background).toBeLessThan(.1);
      else expect(appearance.background).toBeGreaterThan(.7);
      expect(appearance.contrast.length).toBeGreaterThanOrEqual(2);
      for (const contrast of appearance.contrast) expect(contrast).toBeGreaterThanOrEqual(4.5);
      for (const control of [settings, create, choice, run]) {
        const box = await control.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      await page.screenshot({ path: testInfo.outputPath(`picker-${width}-${theme}.png`) });
      await choice.click();
      await expect(gallery.getByRole("heading", { name: "Evening routine", exact: true })).toBeVisible();
      await openPlanRules(gallery);
      await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue("Evening routine");
      await expect(gallery.getByRole("switch", { name: "Plan enabled" })).toHaveAttribute("aria-checked", "false");
      await gallery.getByRole("button", { name: "Done", exact: true }).click();
      await create.click();
      await expect(gallery.getByRole("textbox", { name: "Plan name" })).toHaveValue("");
      const draft = await gallery.evaluate((element) => element.getWorkspaceSnapshot().planDraft);
      expect(draft).toMatchObject({ id: null, name: "", rooms: [], enabled: true, dirty: false });
    });
  }
}

test("Run from Plans dispatches the selected plan through the shared run action", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.evaluate((element) => {
    element.__planActions = [];
    element.addEventListener("matic-workspace-action", (event) => element.__planActions.push(event.detail.id));
  });
  await gallery.getByRole("button", { name: "Run Daily clean", exact: true }).click();
  await expect.poll(() => gallery.evaluate((element) => element.__planActions)).toEqual(["run-plan"]);
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().selection.planId)).toBe("daily");
});

test("the gap beside Run opens settings without starting a clean", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.evaluate((element) => {
    element.__planActions = [];
    element.addEventListener("matic-workspace-action", (event) => element.__planActions.push(event.detail.id));
  });
  const run = gallery.getByRole("button", { name: "Run Daily clean", exact: true });
  await expect(run).toBeVisible();
  const box = await run.boundingBox();
  await page.mouse.click(box.x - 2, box.y + box.height / 2);
  await expect(gallery.getByRole("heading", { name: "Daily clean", exact: true })).toBeVisible();
  expect(await gallery.evaluate((element) => element.__planActions)).toEqual([]);
  await gallery.getByRole("button", { name: "Next run", exact: true }).click();
  await expect(gallery.getByRole("heading", { name: "Daily clean", exact: true })).toBeVisible();
});

test("leaving a changed plan from the list protects edits and returns to Plans", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  await gallery.locator('[data-plan-row="daily"]').click();
  await expect(gallery.getByRole("heading", { name: "Daily clean", exact: true })).toBeFocused();
  await openPlanRules(gallery);
  await gallery.getByRole("textbox", { name: "Plan name" }).fill("Draft");
  await expect(gallery.locator("[data-plan-preview]")).toHaveCount(0);
  await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
  await gallery.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(gallery.locator('[data-plan-row="daily"]')).toContainText("Daily clean");
});

test("touching the outer edge of a plan opens settings and Done restores the row @mobile", async ({ page }) => {
  await page.goto("/map-studio-v4-audit");
  const gallery = page.locator("matic-map-studio-gallery-v0-4-0");
  await openPlanPicker(gallery);
  const row = gallery.locator(".saved-row").filter({ has: page.locator('[data-plan-row="daily"]') });
  await expect(row).toBeVisible();
  await row.tap({ position: { x: 4, y: 12 } });
  await expect(gallery.getByRole("heading", { name: "Daily clean", exact: true })).toBeVisible();
  await gallery.getByRole("button", { name: "Done", exact: true }).tap();
  await expect(row).toBeVisible();
});
