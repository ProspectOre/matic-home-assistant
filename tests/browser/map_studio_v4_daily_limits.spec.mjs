import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

test("@mobile daily limits open from Plans without choosing a clean", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "home-shortcuts", narrow: true });
  await spaceTab(gallery, "Plans").click();
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const rooms = plans.value.rooms.map((room, i) => i ? room : {
      ...room, dailyLimit: { limit: 3, completedToday: 2, reached: false,
        cleans: [{ source: "app", minute: 855 }, { source: "schedule", minute: 495 }] },
    });
    el.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...plans, value: { ...plans.value, rooms } } } });
    el.shadowRoot.querySelector("matic-map-shell-v4").addEventListener("matic-workspace-intent", event => {
      if (event.detail.type === "set-room-daily-limit") window.__dailyLimitIntent = event.detail;
    }, { capture: true });
  });
  await gallery.getByText("Daily clean limits", { exact: true }).click();
  const row = gallery.locator("[data-limit-room]").first();
  await expect(row).toContainText("2 of 3 completed today");
  await row.locator("summary").click();
  const history = row.getByRole("list", { name: "Cleans counted today" });
  await expect(history.locator("li span")).toHaveText(["Matic app", "Robot schedule"]);
  await expect(history.locator("time")).toHaveText(["2:15 PM", "8:15 AM"]);
  await expect(row).not.toContainText("enforces");
  await expect(row.getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(row.getByText("Custom", { exact: true })).toBeInViewport();
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await gallery.locator(".mobile-sheet").screenshot({ path: info.outputPath("daily-limits.png"), scale: "css", animations: "disabled" });
  await row.getByText("Custom", { exact: true }).click();
  await expect(row.locator("input")).toBeFocused();
  await row.locator("input").press("Escape");
  await row.getByRole("button", { name: "2", exact: true }).click();
  expect(await page.evaluate(() => window.__dailyLimitIntent)).toEqual({
    type: "set-room-daily-limit", roomId: await row.getAttribute("data-limit-room"), limit: 2,
  });
});
