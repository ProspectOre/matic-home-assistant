import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

for (const redraw of [false, true]) {
  test(`packaged saved area recovers ${redraw ? "redrawn geometry" : "settings"} on reopening its review`, async ({ page, context }) => {
    const mount = async tab => {
      const { panelTag } = await installPanelFixture(tab, {
        moduleSource: "packaged",
        scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
        sceneRooms: [{ id: "kitchen", name: "Kitchen", center: [50, 40], boundary: [[0,0],[100,0],[100,80],[0,80]] }],
        initialAreasCatalog: { rooms: [], selected_area: null,
          scene_url: "/api/matic_robot/slam_scene/synthetic", floor_token: "a".repeat(64),
          areas: [{ id: "rug", name: "Rug", circles: [{ x: 0, y: 0, radius: 0.2 }], cleaning_mode: "vacuum",
            coverage_setting: "standard", status: "current", can_rebind: false }] },
      });
      await tab.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
      const panel = tab.locator(panelTag);
      await spaceTab(panel, "Plans").click();
      await panel.getByRole("button", { name: "Custom areas", exact: true }).click();
      await panel.locator('[data-area-row="rug"]').click();
      await expect(panel.getByRole("textbox", { name: "Area name" })).toHaveValue("Rug");
      return panel;
    };
    const first = await mount(page);
    const stale = await context.newPage();
    const second = await mount(stale);
    await first.getByRole("textbox", { name: "Area name" }).fill("Kitchen rug");
    await first.getByRole("combobox", { name: "Cleaning mode" }).selectOption("mop");
    const circles = panel => panel.evaluate(el => el.getWorkspaceSnapshot().draw.circles);
    const initial = await circles(first);
    if (redraw) {
      await first.getByRole("button", { name: "Redraw" }).click();
      await first.getByRole("button", { name: "Paint", exact: true }).click();
      await first.getByRole("region", { name: "Interactive Matic map" }).press("Enter");
      await expect.poll(() => circles(first)).not.toEqual(initial);
    }
    const expected = await circles(first);
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:draft:")).length)).toBe(1);
    const snapshot = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:draft:")).map(k => localStorage.getItem(k)));
    const saved = await snapshot();
    await second.getByRole("textbox", { name: "Area name" }).fill("Other tab");
    await expect.poll(() => second.evaluate(el => el.getWorkspaceSnapshot().areaDraft.name)).toBe("Other tab");
    expect(await snapshot()).toEqual(saved);
    await stale.close({ runBeforeUnload: false });
    await page.close({ runBeforeUnload: false });
    const next = await context.newPage();
    const panel = await mount(next);
    await panel.getByRole("button", { name: "Restore draft" }).click({timeout: 4000});
    await expect.poll(() => circles(panel)).toEqual(expected);
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().areaDraft)).toMatchObject({
      id: "rug", name: "Kitchen rug", cleaningMode: "mop", dirty: true,
    });
    expect(await panel.evaluate(el => {
      const { workflow, draw } = el.getWorkspaceSnapshot();
      return { workflow, dirty: draw.dirty };
    })).toEqual({ workflow: redraw ? "draw" : "areaReview", dirty: redraw });
    expect(await next.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}
