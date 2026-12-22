import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

for (const coherence of ["degraded", "unavailable"]) {
  for (const pending of ["preferences", "area"]) {
    test(`@safety Home retains map recovery while ${pending} loads on a ${coherence} map`, async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 768 });
      const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged" });
      await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
      const panel = page.locator(panelTag);
      await expect.poll(() => panel.evaluate(element => element.getWorkspaceSnapshot().coherence)).toBe("current");
      await expect(panel.getByRole("group", { name: "Ways to clean" })).toBeVisible();
      // Exercise the packaged shell in isolation so the panel's asynchronous
      // updates cannot overwrite this deliberately staged recovery state.
      await page.evaluate(({ panelTag, coherence, pending }) => {
        const state = document.querySelector(panelTag).getWorkspaceSnapshot();
        const element = document.createElement("matic-map-shell-v4");
        element.state = { ...state, coherence, optionalUiReady: true,
          homePins: pending === "preferences"
            ? { status: "loading", pins: [] }
            : { status: "ready", pins: [{ kind: "area", id: "missing-area" }] },
          // The robot's floor isn't confirmed, so not even Clean everything is offered
          // (map_studio_v4_home_held.spec.mjs has the confirmed floor).
          resources: { ...state.resources, areas: { status: "idle", value: null, problem: null },
            entry: { ...state.resources.entry, mapFloorCoherent: false } },
        };
        document.body.replaceChildren(element);
      }, { panelTag, coherence, pending });
      const shell = page.locator("matic-map-shell-v4");
      const retry = shell.locator(".home-actions").getByRole("button", { name: coherence === "degraded" ? "Check map again" : "Try again", exact: true });
      await expect(retry).toBeVisible();
      await retry.focus();
      const before = await retry.boundingBox();
      await shell.evaluate(element => {
        element.state = { ...element.state, homePins: { status: "ready", pins: [] } };
      });
      // Preferences alone cannot make a degraded map safe to clean.
      await shell.evaluate(element => element.updateComplete);
      await expect(shell.getByRole("group", { name: "Ways to clean" })).toHaveCount(0);
      await expect(retry).toBeFocused();
      const after = await retry.boundingBox();
      expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
      await shell.evaluate(element => {
        const { resources } = element.state;
        element.state = { ...element.state, coherence: "current", resources: { ...resources, entry: { ...resources.entry, mapFloorCoherent: true } } };
      });
      await expect(shell.getByRole("group", { name: "Ways to clean" })).toBeVisible();
    });
  }
}
