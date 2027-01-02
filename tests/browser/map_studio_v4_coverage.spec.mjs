import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { loadGallery, openMapView, settleWorkspace } from "./map_studio_v4_gallery.mjs";

test("saved coverage keeps each clean separate and retires with access @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { narrow: true });
  await settleWorkspace(gallery);
  await seedMaps(gallery);
  await openMapView(gallery);
  const open = gallery.getByRole("button", { name: "Cleaning coverage" });
  await open.click();
  const dialog = gallery.getByRole("dialog", { name: "Cleaning coverage" });
  const image = dialog.getByRole("img");
  await expect(image).toBeVisible();
  const first = await image.getAttribute("src");
  await page.screenshot({ path: test.info().outputPath("coverage.png") });
  await dialog.getByRole("button", { name: "Zoom in" }).click();
  await expect(image).toHaveAttribute("style", /width:200%/);
  await dialog.getByRole("combobox").selectOption({ index: 1 });
  await expect(image).not.toHaveAttribute("src", first);
  await expect(image).toHaveAttribute("style", /width:100%/);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await open.click();
  await gallery.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({ ...s, host: { ...s.host, administrator: false } });
  });
  await expect(dialog).toHaveCount(0);
  await expect(open).toHaveCount(0);
});

test("Home requests the selected native map on demand and Escape returns to Map options", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  const id = "robot-12345678901234567890";
  await page.evaluate(key => {
    window.__runHistory = {
      entry_id: "synthetic-entry", robot_history: true, runs: [],
      coverage_maps: [{ id: key, started_at: "2026-10-29T16:05:00Z" },
        { id: "bad", started_at: "2026-10-28T16:05:00Z" }],
    };
    const panel = window.__panelFixture.createPanel();
    const fetchWithAuth = panel.hass.fetchWithAuth;
    window.coverageReads = [];
    panel.hass = { ...panel.hass, fetchWithAuth: async (path, options) => {
      if (!path.includes("/run_thumbnail/")) return fetchWithAuth(path, options);
      window.coverageReads.push(path);
      // Three wide and two tall, white in the top left corner.
      const canvas = document.createElement("canvas");
      canvas.width = 3;
      canvas.height = 2;
      const context = canvas.getContext("2d");
      context.fillRect(0, 0, 3, 2);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 1, 1);
      return new Response(await new Promise(done => { canvas.toBlob(done); }), { headers: { "Content-Type": "image/webp" } });
    } };
    document.body.append(panel);
  }, id);
  const panel = page.locator(fixture.panelTag);
  await openMapView(panel);
  const open = panel.getByRole("button", { name: "Cleaning coverage" });
  await expect(open).toBeVisible();
  expect(await page.evaluate(() => window.coverageReads)).toEqual([]);
  await open.click();
  const dialog = panel.getByRole("dialog", { name: "Cleaning coverage" });
  await expect(dialog.locator("option")).toHaveCount(1);
  await expect.poll(() => dialog.getByRole("img").evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([2, 3]);
  // The robot's picture turns a quarter counterclockwise to match the map, so its top left lands bottom left.
  expect(await dialog.getByRole("img").evaluate(image => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 3;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, 2, 3).data;
    return Array.from({ length: 6 }, (_, index) => pixels[index * 4]);
  })).toEqual([0, 0, 0, 0, 255, 0]);
  expect(await page.evaluate(() => window.coverageReads)).toEqual([`/api/matic_robot/run_thumbnail/synthetic-entry/${id}`]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

async function seedMaps(gallery) {
  await gallery.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    const runs = s.resources.runs;
    const coverageMaps = [
      { id: "robot-aaaaaaaaaaaaaaaaaaaa", startedAt: "2026-10-29T16:05:00Z" },
      { id: "robot-bbbbbbbbbbbbbbbbbbbb", startedAt: "2026-10-27T09:12:00Z" },
    ];
    const picture = (color) => "data:image/svg+xml," + encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 400">
        <path fill="#dde1e4" stroke="#65717a" stroke-width="5" d="M22 26H298V292H184V374H22Z"/>
        <path fill="${color}" d="M32 36H160V160H32ZM32 178H174V364H32Z"/>
        <path fill="#a04789" d="M180 36H288V154H180Z"/>
        <path fill="#283875" d="M192 176H288V282H192Z"/>
        <path fill="none" stroke="#65717a" stroke-width="5" d="M170 26V130M22 169H120M222 165H298M184 292V218"/>
        <g fill="#dde1e4"><rect x="50" y="54" width="68" height="84" rx="6"/>
        <rect x="220" y="48" width="56" height="46" rx="4"/><rect x="54" y="240" width="78" height="42" rx="8"/></g>
      </svg>`);
    el.replaceWorkspaceState({ ...s, resources: { ...s.resources, runs: { ...runs, value: { ...runs.value, coverageMaps } } },
      runThumbnails: { [coverageMaps[0].id]: picture("#409f9f"), [coverageMaps[1].id]: picture("#ddd") } });
  });
}

test("tapping an Activity map opens that clean and recovers from a broken image @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "runs", narrow: true });
  await settleWorkspace(gallery);
  await seedMaps(gallery);
  const id = await gallery.evaluate(el => {
    const s = el.getWorkspaceSnapshot();
    const resource = s.resources.runs;
    const history = resource.value;
    const [latest, older] = history.coverageMaps;
    const run = { ...history.runs[0], ...older, source: "robot", trail: null, trails: [], thumbnail: older.id, endedAt: "2026-10-27T09:32:00Z" };
    el.replaceWorkspaceState({ ...s, trail: null, runThumbnails: { ...s.runThumbnails, [latest.id]: "data:image/webp;base64,AAAA" },
      resources: { ...s.resources, runs: { ...resource, value: { ...history, runs: [run] } } } });
    return older.id;
  });
  await gallery.locator(`[data-run="${id}"]`).click();
  const preview = gallery.locator("matic-cleaning-coverage-v4 img.thumbnail");
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("activity-coverage.png"), scale: "css" });
  await preview.click();
  const dialog = gallery.getByRole("dialog", { name: "Cleaning coverage" });
  await expect(dialog.getByRole("combobox")).toHaveValue(id);
  await dialog.getByRole("combobox").selectOption({ index: 0 });
  await expect(dialog.getByRole("status")).toHaveText("No map available for this clean.");
  await expect(dialog.getByRole("img")).toHaveCount(0);
  await dialog.getByRole("combobox").selectOption(id);
  await expect(dialog.getByRole("img")).toBeVisible();
});

test("live coverage clears on wrong floor, unavailable reads and overlay changes", async ({page}) => {
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    wifiSignal: { enabled: true, cell_size: 0.3048, cells: [], rooms: [] },
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.clock.install();
  await page.evaluate(() => {
    const rings = [[[1,1],[2,1],[2,2],[1,2]]];
    window.__liveCoverage = {map_session_key:"a".repeat(64),layers:{vacuum:rings,mop:[],both:[]}};
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  const coverage = () => panel.evaluate(el => el.getWorkspaceSnapshot().liveCoverage?.vacuum.length ?? 0);
  await expect.poll(coverage).toBe(1);
  for (const key of ["b","a",null,"a"]) {
    await page.evaluate(k => window.__liveCoverage.map_session_key = k?.repeat(64),key);
    await page.clock.fastForward(12500);
    await expect.poll(coverage).toBe(key === "a" ? 1 : 0);
  }
  await panel.getByRole("button",{name:"Map options",exact:true}).click();
  const group = panel.getByRole("radiogroup", { name: "Live map layer" });
  const passes = group.getByRole("radio", { name: "Live cleaning coverage" });
  const wifi = group.getByRole("radio", { name: "Wi-Fi signal" });
  const off = group.getByRole("radio", { name: "Off" });
  const count = panel.locator(".layer-count");
  const reset = panel.getByRole("button", { name: "Reset layers" });
  await expect(passes).toBeChecked();
  await expect(count).toHaveText("3 of 5 on");
  await page.evaluate(() => window.__panelFixture.deferNextLayerRead());
  await passes.press("ArrowRight");
  await expect(wifi).toBeFocused();
  await expect(wifi).toBeChecked();
  await expect(passes).not.toBeChecked();
  await expect(count).toHaveText("3 of 5 on");
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingLayerReadCount())).toBe(1);
  await expect.poll(coverage).toBe(0);
  const reads = await page.evaluate(() => window.__coverageReads);
  await page.clock.fastForward(12500);
  expect(await page.evaluate(() => window.__coverageReads)).toBe(reads);
  await wifi.press("ArrowLeft");
  await expect(passes).toBeFocused();
  await expect.poll(coverage).toBe(1);
  await page.evaluate(() => window.__panelFixture.releaseLayerRead());
  await expect(group.getByRole("radio", { checked: true })).toHaveCount(1);
  await expect(passes).toBeChecked();
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().wifiSignal)).toBeNull();
  await off.click();
  await expect(off).toBeChecked();
  await expect(count).toHaveText("2 of 5 on");
  await expect.poll(coverage).toBe(0);
  await reset.click();
  await expect(passes).toBeChecked();
  await expect.poll(coverage).toBe(1);
  await expect(reset).toHaveAttribute("aria-disabled", "true");
});

test("a failed Wi-Fi layer can retry or switch straight to coverage on a phone @mobile", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged", wifiSignal: { enabled: true, cells: "unavailable" },
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await panel.getByRole("button", { name: "Map options", exact: true }).tap();
  const wifi = panel.getByRole("radio", { name: "Wi-Fi signal" });
  const coverage = panel.getByRole("radio", { name: "Live cleaning coverage" });
  await wifi.tap();
  await expect(wifi).toHaveAccessibleDescription("Wi-Fi readings couldn't be loaded.");
  await page.evaluate(() => { window.__wifiSignalReply = { enabled: true, cell_size: 0.3048, cells: [], rooms: [] }; });
  await panel.getByRole("button", { name: "Try again with Wi-Fi signal" }).tap();
  await expect(wifi).toBeFocused();
  await expect(wifi).toHaveAccessibleDescription(/No readings yet/);
  await coverage.tap();
  await expect(coverage).toBeChecked();
  await expect(wifi).not.toBeChecked();
  await expect(coverage).toHaveAccessibleDescription("Coverage unavailable.");
  await wifi.tap();
  await panel.getByRole("button", { name: "Reset layers" }).tap();
  await expect(coverage).toBeChecked();
  await expect(wifi).not.toBeChecked();
});

async function layersBetweenCleans(page) {
  const { panelTag } = await installPanelFixture(page, {
    moduleSource: "packaged", wifiSignal: { enabled: true, cell_size: 0.3048, cells: [], rooms: [] },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const activity = (state) => panel.evaluate((el, state) => {
    const { hass } = el, id = "vacuum.synthetic";
    el.hass = { ...hass, states: { ...hass.states, [id]: { ...hass.states[id], state } } };
  }, state);
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  const signal = panel.getByRole("button", { name: "Wi-Fi signal" });
  return { panel, activity, signal };
}

test("focus follows the Wi-Fi choice when a clean starts or ends with Layers open", async ({ page }) => {
  const { panel, activity, signal } = await layersBetweenCleans(page);
  await signal.press("Space");
  await expect(signal).toHaveAttribute("aria-pressed", "true");
  await activity("cleaning");
  const wifi = panel.getByRole("radio", { name: "Wi-Fi signal" });
  await expect(wifi).toBeFocused();
  await expect(wifi).toBeChecked();
  await wifi.press("Home");
  await expect(panel.getByRole("radio", { name: "Live cleaning coverage" })).toBeChecked();
  await activity("docked");
  await expect(signal).toBeFocused();
  await expect(signal).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("radiogroup", { name: "Live map layer" })).toHaveCount(0);
});

test("checking Wi-Fi between cleans preserves Off until coverage is requested", async ({ page }) => {
  const { panel, activity, signal } = await layersBetweenCleans(page);
  const off = panel.getByRole("radio", { name: "Off", exact: true });
  const coverage = panel.getByRole("radio", { name: "Live cleaning coverage" });
  const checkWifiBetweenCleans = async () => {
    await activity("docked");
    await signal.click();
    await expect(signal).toHaveAttribute("aria-pressed", "true");
    await signal.click();
    await expect(signal).toHaveAttribute("aria-pressed", "false");
    await activity("cleaning");
  };
  await activity("cleaning");
  await off.click();
  await expect(off).toBeChecked();
  await checkWifiBetweenCleans();
  await expect(off).toBeChecked();
  await panel.getByRole("button", { name: "Reset layers" }).click();
  await expect(coverage).toBeChecked();
  await checkWifiBetweenCleans();
  await expect(coverage).toBeChecked();
});

test("verified live coverage updates on the workspace revision before the polling fallback", async ({page}) => {
  const {panelTag} = await installPanelFixture(page,{moduleSource:"packaged",
    initialRobotStates:{"vacuum.synthetic":{state:"cleaning",attributes:{matic_entry_id:"synthetic-entry"}}}});
  await page.clock.install();
  await page.evaluate(() => {
    const rings = [[[1,1],[2,1],[2,2],[1,2]]];
    window.__liveCoverage = {map_session_key:"a".repeat(64),layers:{vacuum:rings,mop:[],both:[]}};
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  const count = (mode) => panel.evaluate((el, mode) => el.getWorkspaceSnapshot().liveCoverage?.[mode].length ?? 0, mode);
  await expect.poll(() => count("vacuum")).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.openSubscriptions)).toBe(1);
  const before = await page.evaluate(() => {
    const reads = window.__coverageReads;
    window.__liveCoverage.layers.mop = window.__liveCoverage.layers.vacuum;
    for (let update = 0; update < 8; update++) window.__panelFixture.announce("coverage");
    return reads;
  });
  await expect.poll(() => count("mop"), {timeout: 3000}).toBe(1);
  expect(await page.evaluate(() => window.__coverageReads)).toBe(before + 1);
  await page.evaluate(() => {
    window.__liveCoverage.map_session_key = "b".repeat(64);
    window.__panelFixture.announce("coverage");
  });
  await expect.poll(() => count("mop"), {timeout: 3000}).toBe(0);
});

test("live coverage keeps the map key closed until requested and preserves the choice during updates", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } } });
  await page.evaluate(() => {
    const rings = [[[1, 1], [2, 1], [2, 2], [1, 2]]];
    window.__liveCoverage = { map_session_key: "a".repeat(64), layers: { vacuum: rings, mop: [], both: [] } };
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  const key = panel.locator(".map-key");
  const heading = key.locator("summary");
  const vacuum = key.getByText("Vacuumed", { exact: true });
  const mop = key.getByText("Mopped", { exact: true });
  await expect(vacuum).toBeAttached();
  await expect(heading).toBeVisible();
  await expect(vacuum).not.toBeVisible();
  await heading.press("Enter");
  await expect(vacuum).toBeVisible();
  await page.evaluate(() => {
    window.__liveCoverage.layers.mop = window.__liveCoverage.layers.vacuum;
    window.__panelFixture.announce("coverage");
  });
  await expect(mop).toBeVisible();
  await heading.press("Enter");
  await expect(mop).not.toBeVisible();
});

test("saved map explains missing live coverage and returns to the current floor", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-floors", viewport: { width: 1024, height: 768 } });
  const liveMap = gallery.getByRole("button", { name: "View live map", exact: true });
  await expect(liveMap).toHaveCount(0);
  await gallery.evaluate(el => {
    const state = el.getWorkspaceSnapshot();
    el.replaceWorkspaceState({ ...state, activity: "cleaning", command: "pending" });
  });
  await expect(gallery.getByText("This saved map doesn't show the current clean's coverage.")).toBeVisible();
  await expect(liveMap).toBeVisible();
  await liveMap.focus();
  await expect(liveMap).toBeFocused();
  await expect(liveMap).toBeDisabled();
  await expect(liveMap).toHaveAccessibleDescription("Waiting for the current change to finish.");
  await page.keyboard.press("Enter");
  expect(await gallery.evaluate(el => el.getWorkspaceSnapshot().dataMode)).toBe("history");
  await gallery.evaluate(el => el.replaceWorkspaceState({ ...el.getWorkspaceSnapshot(), command: "idle" }));
  await expect(liveMap).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect.poll(() => gallery.evaluate(el => {
    const { dataMode, selection } = el.getWorkspaceSnapshot();
    return [dataMode, selection.floorId, selection.historyId];
  })).toEqual(["live", "current", null]);
  await expect(liveMap).toHaveCount(0);
});
