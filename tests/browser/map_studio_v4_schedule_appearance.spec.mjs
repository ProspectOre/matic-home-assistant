// The Schedule block in dark, right-to-left and forced colors at 390 px: no
// serious axe finding, and every control stays inside the room's settings sheet.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { loadGallery } from "./map_studio_v4_gallery.mjs";

test.describe("Schedule block appearance", () => {
  // Media emulation survives the gallery's navigation; the document's
  // direction doesn't, so it is set once the gallery is in the page.
  const none = async () => {};
  for (const [label, before, after] of [
    ["dark", async (page) => page.emulateMedia({ colorScheme: "dark" }), none],
    ["right-to-left", none, async (page) => page.evaluate(() => { document.documentElement.dir = "rtl"; })],
    ["forced colors", async (page) => page.emulateMedia({ forcedColors: "active" }), none],
  ]) {
    test(`in ${label} at 390 it has no serious axe finding and stays inside the card`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await before(page);
      const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true });
      await after(page);
      expect(await page.evaluate(() => getComputedStyle(document.body).direction)).toBe(label === "right-to-left" ? "rtl" : "ltr");
      const forced = label === "forced colors";
      // The emulated media is in force before anything is read (as the
      // acceptance spec waits for it); the forced-colors CSS is checked too.
      await expect.poll(() => page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(forced);
      const schedule = gallery.getByRole("group", { name: "Cleaning routine for Kitchen" });
      await schedule.getByText("Which cleans count?", { exact: true }).click();
      await expect(schedule.getByRole("radio", { name: "Shared across plans", includeHidden: true })).toBeChecked();
      // The open chevron points down in either direction, and the room's name is isolated.
      expect(await schedule.locator(".advanced > summary .ms-icon").evaluate((icon) => getComputedStyle(icon).rotate))
        .toBe(label === "right-to-left" ? "-90deg" : "90deg");
      await expect(schedule.locator(".advanced .schedule-note bdi")).toHaveText("Kitchen");
      // Under forced colors the platform owns every colour, and axe 4.13 has
      // no forced-colors handling: emulated system colours on Linux WebKit
      // fail its contrast rule, so that rule is not a finding there. The
      // forced-colors styles themselves are asserted instead.
      const builder = new AxeBuilder({ page });
      const { violations } = await (forced ? builder.disableRules(["color-contrast"]) : builder).analyze();
      expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => ({ id, nodes: nodes.map((node) => node.target) }))).toEqual([]);
      // Forced colors: the stepper's border and the room sheet's text are
      // both CanvasText (WebKit doesn't expose forced-color-adjust, so the
      // colours themselves are compared).
      if (forced) expect(await schedule.evaluate((element) =>
        getComputedStyle(element.querySelector(".ms-stepper")).borderTopColor === getComputedStyle(element.closest(".room-sheet")).color)).toBe(true);
      // Forced colours hide the picker’s SVG chevron, so there the
      // browser draws its own arrow.
      expect(await schedule.getByRole("combobox", { name: "Vacuum level for Kitchen", exact: true })
        .evaluate((select) => [getComputedStyle(select).appearance, getComputedStyle(select.nextElementSibling).display !== "none"]))
        .toEqual(forced ? ["auto", false] : ["none", true]);
      const escaped = await schedule.evaluate((element) => {
        const card = element.closest(".room-sheet").getBoundingClientRect();
        return [...element.querySelectorAll(".sched-picker, .ms-stepper button, .advanced > summary .ms-icon, .room-more > button")]
          .map((control) => control.getBoundingClientRect())
          .filter((box) => box.left < card.left - 1 || box.right > card.right + 1).length;
      });
      expect(escaped).toBe(0);
    });
  }
});
