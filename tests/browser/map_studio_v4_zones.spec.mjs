import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { paintOverlayOnCanvas } from "./map_studio_v4_overlay_canvas.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas } from "./map_studio_v4_space_nav.mjs";

// Robot zones arrive with the areas catalog. Zones are drawn read-only in the
// Matic app's colours, and a saved area that reaches into a no-go zone, stairs
// or a pass-through zone says so in Your areas.

const NO_GO = [[0.8, 0.8], [1.6, 0.8], [1.6, 1.6], [0.8, 1.6]];
const area = (id, name, x) => ({
  id,
  name,
  circles: [{ x, y: 1, radius: 0.2 }],
  outline: null,
  cleaning_mode: "vacuum",
  coverage_setting: "standard",
  status: "current",
  can_rebind: false,
});
const AREAS_CATALOG = {
  scene_url: "/api/matic_robot/slam_scene/synthetic",
  rooms: [],
  areas: [area("rug", "Rug", 1), area("desk", "Desk", 4), area("steps", "Steps", 6), area("hall", "Hall", 8)],
  selected_area: null,
  zones: [
    { kind: "no_go", outline: NO_GO, holes: [], room_ids: [], area_ids: ["rug"] },
    { kind: "unknown", outline: NO_GO, holes: [], room_ids: [], area_ids: ["desk"] },
    { kind: "stairs", outline: NO_GO, holes: [], room_ids: [], area_ids: ["steps"] },
    { kind: "pass_through", outline: NO_GO, holes: [], room_ids: [], area_ids: ["hall", "steps"] },
  ],
};

const rowTexts = (panel) => panel.evaluate((element) => {
  const rows = [];
  const scan = (root) => {
    rows.push(...[...root.querySelectorAll("[data-area-row]")]
      .map((row) => ({ id: row.dataset.areaRow, notes: [...row.querySelectorAll("[data-zone-overlap]")].map((note) => note.textContent) })));
    for (const child of root.querySelectorAll("*")) if (child.shadowRoot) scan(child.shadowRoot);
  };
  scan(element.shadowRoot);
  return rows;
});

test("Custom areas notes a saved area that reaches into a no-go zone, stairs or a pass-through zone", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { initialAreasCatalog: AREAS_CATALOG });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, panelTag);
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openCustomAreas(panel);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("areas");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.value?.zones.length)).toBe(4);
  // A zone of unknown kind adds no note; an area in two zones gets one line each.
  await expect.poll(() => rowTexts(panel)).toEqual([
    { id: "rug", notes: ["Overlaps a no-go zone · The robot skips that part"] },
    { id: "desk", notes: [] },
    { id: "steps", notes: ["Overlaps stairs · The robot skips that part", "Crosses a pass-through zone · The robot doesn't clean that part"] },
    { id: "hall", notes: ["Crosses a pass-through zone · The robot doesn't clean that part"] },
  ]);
});

test("renderer fills each zone kind in the Matic app colours, marks stairs and skips history maps", async ({ page }) => {
  await paintOverlayOnCanvas(page);
  const bundle = await build({ stdin: { contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/zones-renderer.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async (outline) => {
    const { RendererController, createGalleryState } = await import("/zones-renderer.js");
    const scene = document.createElement("canvas"), overlay = document.createElement("canvas");
    for (const canvas of [scene, overlay]) {
      Object.assign(canvas.style, { position: "absolute", width: "720px", height: "540px" });
      document.body.append(canvas);
    }
    const context = overlay.getContext("2d");
    const paints = [];
    const { fill, stroke, clearRect } = context;
    // Every redraw of the canvas starts by clearing it.
    context.clearRect = function(...args) { paints.length = 0; return clearRect.apply(this, args); };
    context.fill = function(rule, ...rest) { if (rule === "evenodd") paints.push(`fill ${this.fillStyle}`); return fill.call(this, rule, ...rest); };
    context.stroke = function(...args) { paints.push(`stroke ${this.strokeStyle}${this.getLineDash().length ? " dashed" : ""}`); return stroke.apply(this, args); };
    let layers = "idle";
    const renderer = new RendererController(scene, overlay, {
      onModuleStatus: (module, status) => { if (module === "renderer-layers") layers = status; },
    });
    renderer.setPalette({ accent: [12, 120, 200], onAccent: [255, 255, 255], text: [20, 30, 40], quiet: [70, 80, 90],
      plate: [250, 250, 250], roomFill: [231, 238, 242], forced: false });
    const initial = { ...createGalleryState("ready"), optionalUiReady: true, labelsVisible: false };
    const zone = (kind) => ({ kind, outline, holes: [[[1, 1], [1.2, 1], [1.2, 1.2]]], roomIds: [], areaIds: [] });
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const withZones = { ...initial, resources: { ...initial.resources, pose: { ...initial.resources.pose, value: null },
      areas: { status: "ready", problem: null,
        value: { ...initial.resources.areas.value, zones: [zone("no_go"), zone("stairs"), zone("pass_through"), zone("unknown")] } } } };
    renderer.setState(withZones);
    for (let attempt = 0; attempt < 120 && layers !== "ready"; attempt += 1) await frame();
    renderer.requestRender();
    await frame();
    const live = [...paints];
    renderer.setState({ ...withZones, dataMode: "history" });
    await frame();
    renderer.dispose();
    return { live, history: paints };
  }, NO_GO);
  // Each known zone is one even-odd fill around its hole at the app's 30%;
  // no-go and stairs edges are solid in their own colour, a white
  // pass-through gets a dashed edge in the text colour, an unknown zone only a
  // dashed outline. The stairs sign is drawn last: its disc, then its steps.
  expect(result.live).toEqual([
    "fill rgba(203, 50, 3, 0.3)", "stroke rgba(203, 50, 3, 0.9)",
    "fill rgba(251, 105, 69, 0.3)", "stroke rgba(251, 105, 69, 0.9)",
    "fill rgba(255, 255, 255, 0.3)", "stroke rgba(20, 30, 40, 0.9) dashed",
    "stroke rgba(20, 30, 40, 0.6) dashed",
    "stroke rgba(31, 32, 34, 0.35)", "stroke #1f2022",
  ]);
  // A history map draws neither.
  expect(result.history).toEqual([]);
});
