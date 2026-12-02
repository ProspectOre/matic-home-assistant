import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { openCustomAreas } from "./map_studio_v4_space_nav.mjs";
import { GALLERY_TAG, loadEffectHarness, loadGallery, snapshot } from "./map_studio_v4_spec_support.mjs";

// A map Home Assistant cannot confirm well enough cannot be
// edited, so Name and save is disabled and says why, as the strip's body does.
// (A degraded map shows no action button at all: `locating` has no button.)
for (const flag of ["complete", "floorCoherent", "sessionVerified"]) test(`Name and save explains itself when the map is not ${flag}`, async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "draw" });
  await gallery.getByRole("button", { name: "Points", exact: true }).click();
  const map = gallery.locator(".map-root");
  await map.focus();
  await map.press("ArrowDown"); await map.press("Enter");
  await map.press("ArrowLeft"); await map.press("Enter");
  await map.press("ArrowDown"); await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.outline.closed).toBe(true);
  const save = gallery.locator(".action-bar").getByRole("button", { name: "Name and save", exact: true });
  await expect(save).toBeEnabled();
  await gallery.evaluate((element, flag) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, map: { ...state.map, [flag]: false } });
  }, flag);
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription("Can't save until Home Assistant can confirm this map.");
});

for (const [missing, reason] of [
  ["name", "Can't save until you name the area."],
  ["circles", "Can't save until you draw the area."],
]) test(`Save area names the missing ${missing} in its disabled reason`, async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready" });
  await gallery.evaluate((element, missing) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, workflow: "areaReview",
      areaDraft: { ...state.areaDraft, id: null, name: missing === "name" ? "" : "Kitchen corner", dirty: true },
      draw: { ...state.draw, circles: missing === "circles" ? [] : [{ x: 1, y: 1, radius: .2 }], dirty: true } });
  }, missing);
  const save = gallery.locator(".action-bar").getByRole("button", { name: "Save area", exact: true });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription(reason);
});

for (const change of ["revision", "floor", "session"]) test(`slow initial scene survives only a ${change} catalog update`, async ({ page }) => {
  await loadEffectHarness(page);
  await page.evaluate(async () => {
    const m = await import("/plan-recovery-test.js");
    const initial = m.createGalleryState("ready");
    const recovery = window.__slowScene = {
      entry: { ...initial.resources.entry },
      store: new m.WorkspaceStore(), requests: [],
    };
    const backend = {
      dispose() {}, catalog: async () => [recovery.entry],
      scene: (_url, revision, _coherent, _source, signal) => new Promise((resolve, reject) => {
        const request = { revision, signal, resolve: (publishedRevision = revision) => resolve({ revision: publishedRevision, floorCoherent: true, scene: { ...initial.resources.scene.value, revision: publishedRevision } }) };
        recovery.requests.push(request);
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
      history: () => new Promise(resolve => { recovery.finishHistory = () => resolve(initial.resources.history.value); }),
      pose: async () => { throw new DOMException("Aborted", "AbortError"); },
      plans: async () => initial.resources.plans.value,
    };
    recovery.effects = new m.EffectController(recovery.store, backend);
    recovery.effects.sync({ userKey: "synthetic-user", entryKey: recovery.entry.entryId, host: initial.host, activity: "cleaning", batteryPercent: 90, robotLabel: initial.robotLabel, robots: initial.robots, language: "en" });
    recovery.store.replace({ ...recovery.store.value, workflow: "history" });
    await recovery.effects.refreshCatalog(true);
  });
  await expect.poll(() => page.evaluate(() => window.__slowScene.requests.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => typeof window.__slowScene.finishHistory)).toBe("function");
  const result = await page.evaluate(async (change) => {
    const s = window.__slowScene;
    const first = s.requests[0];
    s.entry = { ...s.entry, mapRevision: s.entry.mapRevision + 1,
      ...(change === "floor" ? { selectedFloorOrdinal: 2, mapFloorOrdinal: 2 } : {}),
      ...(change === "session" ? { mapSessionKey: "b".repeat(64) } : {}),
    };
    const finishFirstHistory = s.finishHistory;
    await s.effects.refreshCatalog();
    const publishedRevision = first.revision + 2;
    first.resolve(publishedRevision);
    await Promise.resolve();
    finishFirstHistory();
    await Promise.resolve();
    const result = { history: s.store.value.resources.history.status, aborted: first.signal.aborted, requests: s.requests.length, available: s.store.value.map.available, advanced: s.store.value.resources.entry.mapRevision === publishedRevision };
    s.effects.dispose();
    return result;
  }, change);
  expect(result).toEqual(change === "revision"
    ? { history: "ready", aborted: false, requests: 1, available: true, advanced: true }
    : { history: "loading", aborted: true, requests: 2, available: false, advanced: false });
});

test("live scene recovers from a transient failure on an unchanged catalog", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/scene-recovery-test.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  await page.evaluate(async () => {
    const m = await import("/scene-recovery-test.js");
    const initial = m.createGalleryState("ready");
    const entry = { ...initial.resources.entry };
    const store = new m.WorkspaceStore();
    const recovery = window.__sceneRecovery = { store, calls: 0, healthy: false };
    const backend = {
      dispose: () => {}, catalog: async () => [entry],
      scene: async () => {
        recovery.calls++;
        if (!recovery.healthy) throw new Error("Temporary scene failure");
        return { revision: entry.mapRevision, floorCoherent: true, scene: initial.resources.scene.value };
      },
      history: async () => initial.resources.history.value,
      pose: async () => initial.resources.pose.value,
      plans: async () => initial.resources.plans.value,
    };
    const effects = recovery.effects = new m.EffectController(store, backend);
    effects.sync({userKey:"synthetic-user",entryKey:entry.entryId,host:initial.host,activity:initial.activity,batteryPercent:initial.batteryPercent,robotLabel:initial.robotLabel,robots:initial.robots,language:"en"}, undefined);
    await effects.refreshCatalog(true);
  });
  await expect.poll(() => page.evaluate(() => window.__sceneRecovery.store.value.resources.scene.status)).toBe("error");
  expect(await page.evaluate(() => window.__sceneRecovery.store.value.map.available)).toBe(false);
  await page.evaluate(async () => {
    window.__sceneRecovery.healthy = true;
    await window.__sceneRecovery.effects.refreshCatalog();
  });
  await expect.poll(() => page.evaluate(() => window.__sceneRecovery.store.value.map.available)).toBe(true);
  expect(await page.evaluate(() => window.__sceneRecovery.store.value.resources.scene.status)).toBe("ready");
  await page.evaluate(() => window.__sceneRecovery.effects.dispose());
});

for (const rejectedScene of ["revision", "floor", "empty"]) test(`live scene recovers after a rejected ${rejectedScene} response`, async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/scene-recovery-test.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  await page.evaluate(async (rejectedScene) => {
    const m = await import("/scene-recovery-test.js");
    const initial = m.createGalleryState("ready");
    const entry = { ...initial.resources.entry };
    const store = new m.WorkspaceStore();
    const recovery = window.__sceneRecovery = { store, calls: 0, healthy: false };
    const backend = {
      dispose: () => {}, catalog: async () => [entry],
      scene: async () => {
        recovery.calls++;
        if (!recovery.healthy) return { revision: entry.mapRevision - (rejectedScene === "revision" ? 1 : 0), floorCoherent: rejectedScene !== "floor", scene: rejectedScene === "empty" ? null : initial.resources.scene.value };
        return { revision: entry.mapRevision, floorCoherent: true, scene: initial.resources.scene.value };
      },
      // Isolate live-scene rejection; saved-map fallback has dedicated cases.
      history: async () => { throw new Error("No readable saved snapshots"); },
      pose: async () => initial.resources.pose.value,
      plans: async () => initial.resources.plans.value,
    };
    const effects = recovery.effects = new m.EffectController(store, backend);
    effects.sync({userKey:"synthetic-user",entryKey:entry.entryId,host:initial.host,activity:initial.activity,batteryPercent:initial.batteryPercent,robotLabel:initial.robotLabel,robots:initial.robots,language:"en"}, undefined);
    await effects.refreshCatalog(true);
    if (rejectedScene === "floor") {
      // Simulate the verified scene retained while a replacement is loading.
      store.replace({ ...store.value, resources: { ...store.value.resources, scene: initial.resources.scene }, map: { ...initial.map, available: true, floorCoherent: true, exactPose: true } });
      await effects.refreshCatalog(true);
    }
  }, rejectedScene);
  await expect.poll(() => page.evaluate(() => window.__sceneRecovery.store.value.resources.scene.status)).toBe("error");
  expect(await page.evaluate(() => window.__sceneRecovery.store.value.map.available)).toBe(rejectedScene === "floor");
  if (rejectedScene === "floor") {
    expect(await page.evaluate(() => {
      const state = window.__sceneRecovery.store.value;
      return { scene: state.resources.scene.value !== null, coherent: state.map.floorCoherent, pose: state.map.exactPose, status: state.coherence };
    })).toEqual({ scene: true, coherent: false, pose: false, status: "verifying" });
  }
  await page.evaluate(async () => {
    window.__sceneRecovery.healthy = true;
    await window.__sceneRecovery.effects.refreshCatalog();
  });
  await expect.poll(() => page.evaluate(() => window.__sceneRecovery.store.value.map.available)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__sceneRecovery.store.value.resources.scene.status)).toBe("ready");
  await page.evaluate(() => window.__sceneRecovery.effects.dispose());
});

test("saved areas recover when Draw opens before the live scene is ready", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";`, resolveDir: process.cwd(), loader: "ts" }, bundle: true, format: "esm", write: false });
  await page.route("**/area-loading-test.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  await page.evaluate(async () => {
    const m = await import("/area-loading-test.js");
    const initial = m.createGalleryState("ready");
    const entry = { ...initial.resources.entry };
    const store = new m.WorkspaceStore();
    store.replace({ ...initial, resources: { ...initial.resources, scene: {status:"idle",value:null,problem:null}, areas: {status:"idle",value:null,problem:null} }, map: {...initial.map,available:false} });
    let releaseScene;
    const sceneReady = new Promise(resolve => { releaseScene = resolve; });
    window.__areaLoading = { store, calls: 0, releaseScene, mismatch: false };
    const backend = {
      dispose: () => {},
      catalog: async () => [entry],
      scene: async () => { await sceneReady; return { revision: entry.mapRevision, floorCoherent: true, scene: initial.resources.scene.value }; },
      history: async () => initial.resources.history.value,
      pose: async () => initial.resources.pose.value,
      plans: async () => initial.resources.plans.value,
      areas: async () => { window.__areaLoading.calls++; return {sceneUrl:window.__areaLoading.mismatch ? "/api/matic_robot/slam_scene/other" : entry.sceneUrl,rooms:[],areas:[{id:"saved",name:"Saved zone",circles:[],status:"current",canRebind:false}]}; },
    };
    const effects = new m.EffectController(store, backend);
    window.__areaLoading.effects = effects;
    effects.sync({userKey:"synthetic-user",entryKey:entry.entryId,host:initial.host,activity:initial.activity,batteryPercent:initial.batteryPercent,robotLabel:initial.robotLabel,robots:initial.robots,language:"en"}, undefined);
    await effects.refreshCatalog(true);
    await effects.openWorkflow("draw");
  });
  expect(await page.evaluate(() => window.__areaLoading.calls)).toBe(0);
  await page.evaluate(() => window.__areaLoading.releaseScene());
  await expect.poll(() => page.evaluate(() => window.__areaLoading.store.value.map.available)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__areaLoading.store.value.resources.areas.status)).toBe("ready");
  expect(await page.evaluate(() => window.__areaLoading.calls)).toBe(1);
  // A reconnect can leave metadata idle while retaining the rendered scene.
  // Recover it on a verified catalog poll, without accepting another scene.
  await page.evaluate(async () => {
    const s = window.__areaLoading;
    s.mismatch = true;
    s.store.replace({ ...s.store.value, resources:{...s.store.value.resources,areas:{status:"idle",value:null,problem:null}}});
    await s.effects.refreshCatalog();
  });
  await expect.poll(() => page.evaluate(() => window.__areaLoading.store.value.resources.areas.status)).toBe("error");
  expect(await page.evaluate(() => window.__areaLoading.store.value.resources.areas.value)).toBeNull();
  await page.evaluate(async () => {
    window.__areaLoading.mismatch = false;
    await window.__areaLoading.effects.openWorkflow("draw");
  });
  await expect.poll(() => page.evaluate(() => window.__areaLoading.store.value.resources.areas.status)).toBe("ready");
  expect(await page.evaluate(() => window.__areaLoading.calls)).toBe(3);
  await page.evaluate(() => window.__areaLoading.effects.dispose());
});

test("zone geometry and saved perimeter survive the authenticated backend round trip", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `export * from "./frontend/map-studio-v4/area-outline"; export { insideOutline, outlineCircles } from "./frontend/map-studio-v4/outline-editor"; export { MaticBackend } from "./frontend/map-studio-v4/backend"; export { EffectController } from "./frontend/map-studio-v4/effects"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";`, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/zone-contract.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const m = await import("/zone-contract.js");
    const outline = { closed: true, points: [{x:1,y:1},{x:3,y:1},{x:3,y:3},{x:1,y:3}] };
    const circles = m.outlineCircles(m, outline, () => true);
    const inscribed = circles.every(c => m.insideOutline(c, outline.points) && outline.points.every((a,i) => m.edgeDistance(c,a,outline.points[(i+1)%4]) >= c.radius));
    const crossed = m.validOutline({closed:true,points:[outline.points[0],outline.points[2],outline.points[1],outline.points[3]]});
    const store = new m.WorkspaceStore(); store.replace(m.createGalleryState("draw"));
    let saved, mutations = 0;
    const backend = new m.MaticBackend(() => ({ fetchWithAuth: async (path, init) => {
      if (init.method === "POST") { saved = JSON.parse(init.body); mutations++; return new Response(JSON.stringify({ id: "zone" })); }
      return new Response(JSON.stringify({scene_url:store.value.resources.entry.sceneUrl,rooms:[],areas:[{id:"zone",name:saved.name,circles:saved.circles,outline:saved.outline,cleaning_mode:saved.cleaning_mode,coverage_setting:saved.coverage_setting,status:"current",can_rebind:false}]}));
    }}));
    const effects = new m.EffectController(store, backend);
    store.replace({ ...store.value, areaDraft: {...store.value.areaDraft,id:null,name:""},draw:{...store.value.draw,circles,outline,dirty:true}});
    for (const narrowHint of [false, true]) {
      store.replace({ ...store.value, workflow:"draw",narrowHint});
      const action = m.selectPrimaryAction(store.value);
      if (!action.enabled || action.id !== "review-area") throw new Error("Unnamed zone must open its review form");
      await effects.executeAction(action.id);
      if (store.value.workflow !== "areaReview" || mutations !== 0) throw new Error("Review must precede saving");
    }
    store.replace({ ...store.value, areaDraft:{...store.value.areaDraft,name:"Zone"}});
    await effects.executeAction(m.selectPrimaryAction(store.value).id);
    const loaded = await backend.areas(store.value.resources.entry.areasUrl);
    store.replace({ ...store.value, resources: {...store.value.resources, areas: {status:"ready",value:loaded,problem:null}} });
    effects.selectArea("zone");
    const reopened = store.value.draw.outline;
    store.replace({ ...store.value, workflow:"draw"});
    if (!m.selectPrimaryAction(store.value).enabled) throw new Error("Saved unchanged outline must return to review");
    effects.dispose();
    return {inscribed,crossed,count:circles.length,mutations, savedPoints:saved.outline, reopened};
  });
  expect(result.inscribed).toBe(true); expect(result.crossed).toBe(false);
  expect(result.count).toBeGreaterThan(0); expect(result.count).toBeLessThanOrEqual(512);
  expect(result.mutations).toBe(1); expect(result.reopened).toEqual({closed:true,points:result.savedPoints});
});

for (const device of [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet portrait", width: 820, height: 1180, touch: true },
  { name: "tablet landscape", width: 1180, height: 820, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "small phone", width: 320, height: 740, touch: true },
]) for (const scheme of ["light", "dark"]) {
  test(`zone controls fit and edit on ${device.name} in ${scheme}${device.touch ? " @mobile" : ""}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: device.width, height: device.height });
    await page.emulateMedia({ colorScheme: scheme });
    const gallery = await loadGallery(page, { scenario: "draw" });
    await page.evaluate((tag) => {
      const e = document.querySelector(tag), s = e.getWorkspaceSnapshot();
      const stage = e.shadowRoot.querySelector(".stage");
      stage.style.blockSize = "100dvh"; stage.style.minBlockSize = "0"; stage.style.maxInlineSize = "none";
      e.replaceWorkspaceState({ ...s, draw: { ...s.draw, tool: "outline", undo: [], redo: [],
        outline: { closed: true, points: [{x:1,y:1},{x:3.5,y:1},{x:3.5,y:2.5},{x:1,y:2.5}] },
        circles: [{x:2.25,y:1.75,radius:.7}] } });
    }, GALLERY_TAG);
    await expect(gallery.getByRole("button", { name: "Points", exact: true })).toHaveAttribute("aria-pressed", "true");
    const first = gallery.getByRole("button", { name: "Point 1", exact: true });
    if (device.touch) await first.tap(); else await first.click();
    await expect(gallery.getByRole("button", { name: "Insert point", exact: true })).toBeVisible();
    await expect(gallery.getByRole("button", {name:"Name and save",exact:true})).toBeEnabled();
    const targets = gallery.locator(".zone-point, .draw-tools button, .zone-help button, .action-bar button");
    for (const target of await targets.all()) {
      const box = await target.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44); expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(device.width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(device.height + 1);
      if (await target.isDisabled()) continue;
      expect(await target.evaluate(button => {
        const r = button.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        let hit = document.elementFromPoint(x, y);
        for (let i = 0; hit?.shadowRoot && i < 12; i++) { const next = hit.shadowRoot.elementFromPoint(x,y); if (!next || next === hit) break; hit = next; }
        return hit === button || button.contains(hit);
      }), await target.getAttribute("aria-label") || await target.innerText()).toBe(true);
    }
    const scale = await gallery.locator(".map-scale").boundingBox(), hint = await gallery.locator(".zone-help").boundingBox();
    expect(scale.x < hint.x + hint.width && scale.x + scale.width > hint.x && scale.y < hint.y + hint.height && scale.y + scale.height > hint.y).toBe(false);
    const pointActions = gallery.locator(".zone-point-actions");
    const row = await pointActions.boundingBox();
    expect(row.height).toBeLessThanOrEqual(56);
    expect(row.width).toBeLessThanOrEqual(300);
    await expect(pointActions.locator(".zone-selection")).toHaveText("Point 1");
    await expect(gallery.locator(".zone-guidance")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`${device.name.replaceAll(" ", "-")}-${scheme}-selected.png`) });
    const insert = gallery.getByRole("button", { name: "Insert point", exact: true });
    if (device.touch) await insert.tap(); else await insert.click();
    await expect.poll(async () => (await snapshot(page)).draw.outline.points.length).toBe(5);
    const remove = gallery.getByRole("button", { name: "Delete point 2", exact: true });
    if (device.touch) await remove.tap(); else await remove.click();
    await expect.poll(async () => (await snapshot(page)).draw.outline.points.length).toBe(4);
    await page.screenshot({ path: testInfo.outputPath(`${device.name.replaceAll(" ", "-")}-${scheme}.png`) });
  });
}

for (const interruption of ["Escape", "pointer cancel", "floor revalidation"]) {
  test(`zone drag rolls back on ${interruption}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "draw" });
    await page.evaluate(tag => {
      const e = document.querySelector(tag), s = e.getWorkspaceSnapshot();
      e.replaceWorkspaceState({...s, draw:{...s.draw,tool:"outline",outline:{closed:true,points:[{x:1,y:1},{x:3.5,y:1},{x:3.5,y:2.5},{x:1,y:2.5}]},circles:[{x:2,y:1.75,radius:.5}]}});
    }, GALLERY_TAG);
    const first = gallery.getByRole("button", { name: "Point 1", exact: true });
    const before = (await snapshot(page)).draw;
    const box = await first.boundingBox();
    await page.mouse.move(box.x + 22, box.y + 22); await page.mouse.down();
    await page.mouse.move(box.x + 32, box.y + 25, {steps:3});
    if (interruption === "Escape") await page.keyboard.press("Escape");
    else if (interruption === "pointer cancel") await first.dispatchEvent("pointercancel", {pointerId:1,bubbles:true,composed:true});
    else await page.evaluate(tag => { const e=document.querySelector(tag),s=e.getWorkspaceSnapshot();e.replaceWorkspaceState({...s,coherence:"verifying"}); }, GALLERY_TAG);
    await page.mouse.up();
    expect((await snapshot(page)).draw).toEqual(before);
  });
}

test("painting can undo back to an editable perimeter and ignores no-op marks", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "draw" });
  await gallery.getByRole("button", { name: "Points", exact: true }).click();
  const map = gallery.locator(".map-root");
  await map.focus();
  await map.press("ArrowDown"); await map.press("Enter");
  await map.press("ArrowLeft"); await map.press("Enter");
  await map.press("ArrowDown"); await map.press("Enter");
  const zone = (await snapshot(page)).draw.outline;
  await gallery.getByRole("button", { name: "Paint", exact: true }).click();
  await map.focus(); await map.press("ArrowLeft"); await map.press("Enter");
  await expect.poll(async () => (await snapshot(page)).draw.outline).toBeNull();
  const paintedCircle = (await snapshot(page)).draw.circles.at(-1);
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).draw.outline).toEqual(zone);
  // A pointer click on an already painted circle must preserve the perimeter.
  await page.evaluate(({tag, paintedCircle}) => {
    const e=document.querySelector(tag),s=e.getWorkspaceSnapshot();
    e.replaceWorkspaceState({...s,draw:{...s.draw,circles:[paintedCircle]}});
  },{tag:GALLERY_TAG,paintedCircle});
  await map.focus();
  const box = await gallery.locator(".scene-canvas").boundingBox();
  await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
  expect((await snapshot(page)).draw.outline).toEqual(zone);
});

test("companion safe areas keep navigation and drawing actions clear of system UI", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await loadGallery(page, { narrow: true });
  await gallery.evaluate((element) => {
    element.style.setProperty("--safe-area-inset-top", "62px");
    element.style.setProperty("--safe-area-inset-bottom", "34px");
  });
  const navigation = gallery.getByRole("button", { name: "Open Home Assistant sidebar", exact: true });
  const bar = gallery.locator(".app-bar");
  await expect.poll(async () => (await navigation.boundingBox())?.y).toBeGreaterThanOrEqual(62);
  const initialHeight = (await bar.boundingBox()).height;
  await openCustomAreas(gallery);
  await gallery.getByRole("button", { name: "New area", exact: true }).click();
  const clear = gallery.getByRole("button", { name: "Clear", exact: true });
  const clearBox = await clear.boundingBox();
  expect(clearBox.y + clearBox.height).toBeLessThanOrEqual(844 - 34);
  await expect(gallery.locator(".mobile-sheet")).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await gallery.evaluate((element) => {
    element.style.setProperty("--safe-area-inset-top", "0px");
    element.style.setProperty("--safe-area-inset-left", "62px");
    element.style.setProperty("--safe-area-inset-right", "62px");
    element.style.setProperty("--safe-area-inset-bottom", "21px");
  });
  await expect.poll(async () => Math.round(initialHeight - (await bar.boundingBox()).height)).toBe(62);
  const floor = await gallery.getByRole("combobox", { name: "Choose floor" }).boundingBox();
  expect(floor.x).toBeGreaterThanOrEqual(62);
  await gallery.getByRole("button", { name: "View", exact: true }).click();
  const fit = await gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Fit map", exact: true }).boundingBox();
  expect(fit.x + fit.width).toBeLessThanOrEqual(844 - 62);
  const overflow = gallery.getByRole("button", { name: "Layers", exact: true });
  const overflowBox = await overflow.boundingBox();
  expect(overflowBox.x + overflowBox.width).toBeLessThanOrEqual(844 - 62);
  await page.setViewportSize({ width: 390, height: 844 });
  await gallery.evaluate((element) => {
    for (const edge of ["top", "right", "bottom", "left"]) element.style.setProperty(`--safe-area-inset-${edge}`, "0px");
  });
  await expect.poll(async () => (await navigation.boundingBox())?.y).toBeLessThan(20);
});
