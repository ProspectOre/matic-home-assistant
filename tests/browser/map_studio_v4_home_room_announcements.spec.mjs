// Home room selection, map parity and announcements.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { paintOverlayOnCanvas } from "./map_studio_v4_overlay_canvas.mjs";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";
const HARNESS = "/home-room-announcements-test.js";

async function loadGallery(page, { scenario = "ready", narrow = false, viewport = null } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  else if (narrow) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => { window.__galleryModule = await import("/map_studio_v4-review/review.js"); });
  await page.evaluate(async ({ tag, selectedScenario, selectedNarrow }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    gallery.narrow = selectedNarrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario, selectedNarrow: narrow });
  return page.locator(GALLERY_TAG);
}

async function loadStoreHarness(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { render } from "lit"; export { WorkspaceStore } from "./frontend/map-studio-v4/state"; export { toggleRoom } from "./frontend/map-studio-v4/room-selection"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state"; export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { GestureController } from "./frontend/map-studio-v4/gesture-controller"; export { roomsSummary, roomTapAnnouncement } from "./frontend/map-studio-v4/rooms-view"; export { extendLiveTrail, watchRuns } from "./frontend/map-studio-v4/run-history-data";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route(`**${HARNESS}`, (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);
const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);
const panelOf = (gallery) => gallery.getByRole("complementary", { name: "Cleaning panel" });
const roomsGroup = (gallery) => gallery.getByRole("list", { name: "Rooms to clean", exact: true });
const roomBox = (gallery, name) => roomsGroup(gallery).getByRole("checkbox", { name: new RegExp(`^${name}( |$)`) });
const primary = (gallery) => gallery.getByRole("button", { name: /^Clean( \d+)? rooms?$/ });
const description = (gallery) => gallery.getByRole("region", { name: "Choose rooms", exact: true }).locator("p").first();
const listHeader = (gallery) => gallery.locator(".list-header");
const polite = (gallery) => gallery.locator(".root > .ms-sr-only[aria-live=polite]");
const mapTap = (gallery, roomId) => gallery.locator("matic-map-canvas-v4").evaluate((canvas, id) => {
  canvas.dispatchEvent(new CustomEvent("matic-workspace-intent", { detail: { type: "toggle-room", roomId: id }, bubbles: true, composed: true }));
}, roomId);
const watchPolite = (gallery) => polite(gallery).evaluate((region) => {
  region.__spoken = [];
  new MutationObserver(() => { if (region.textContent) region.__spoken.push(region.textContent); })
    .observe(region, { childList: true, characterData: true, subtree: true });
});
const spoken = (gallery) => polite(gallery).evaluate((region) => region.__spoken);
const listFormat = (page, locale, items) => page.evaluate(({ language, names }) =>
  new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(names), { language: locale, names: items });
const numberFormat = (page, locale, value) => page.evaluate(({ language, count }) =>
  new Intl.NumberFormat(language).format(count), { language: locale, count: value });
const twoRooms = (state, activity = state.activity) => ({
  ...state,
  activity,
  selection: { ...state.selection, roomIds: ["room-a", "room-b"], roomSettings: [
    { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" },
    { roomId: "room-b", cleaningMode: "vacuum", coverageSetting: "standard" },
  ] },
});

// Task 6: the map and list stay in step, map taps are announced, the summary
// names the run and the chip Clear shares the gate.
// The shell's polite live region has no role or name, so the class is the only handle.
test.describe("map parity and announcements", () => {
  test("a map tap announces the room added, then removed; a list click announces nothing", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms", viewport: { width: 1024, height: 768 } });
    await expect(roomBox(gallery, "Kitchen")).not.toBeChecked();
    await watchPolite(gallery);
    await mapTap(gallery, "room-a");
    await expect(roomBox(gallery, "Kitchen")).toBeChecked();
    await expect(polite(gallery)).toHaveText("Kitchen added");
    await mapTap(gallery, "room-a");
    await expect(roomBox(gallery, "Kitchen")).not.toBeChecked();
    await expect(polite(gallery)).toHaveText("Kitchen removed");
    await roomBox(gallery, "Living room").click();
    await expect(roomBox(gallery, "Living room")).toBeChecked();
    await expect(gallery.locator("matic-map-canvas-v4 .choosing")).toBeVisible();
    await expect(gallery.locator("matic-map-canvas-v4 .choosing").getByRole("button", { name: "Done" })).toBeVisible();
    expect(await spoken(gallery)).toEqual(["Kitchen added", "Kitchen removed"]);
  });

  test("a tap on a busy map announces the reason once and changes nothing (R7, R10)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-busy", viewport: { width: 1024, height: 768 } });
    const busyReason = "Can't change rooms until the robot finishes or stops.";
    await expect(gallery.getByRole("region", { name: "Choose rooms", exact: true }).getByText(busyReason, { exact: true })).toBeVisible();
    const before = await snapshot(page);
    const toasts = await gallery.locator("[data-notice-toast]").count();
    await watchPolite(gallery);
    await mapTap(gallery, "room-a");
    await expect(polite(gallery)).toHaveText(busyReason);
    const after = await snapshot(page);
    expect(after.selection.roomIds).toEqual(before.selection.roomIds);
    expect(after.notice).toEqual(before.notice);
    await expect(gallery.locator("[data-notice-toast]")).toHaveCount(toasts);
    expect(await spoken(gallery)).toEqual([busyReason]);
  });

  test("a tap while the map is not ready announces the rows' held reason", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
    await patchState(gallery, { coherence: "verifying" });
    await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleDescription("Waiting for the map to be ready.");
    const before = (await snapshot(page)).selection.roomIds;
    await mapTap(gallery, "room-a");
    await expect(polite(gallery)).toHaveText("Waiting for the map to be ready.");
    expect((await snapshot(page)).selection.roomIds).toEqual(before);
  });

  test("a tap at the limit gives the slot notice and no added announcement (R8)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "room-limit", viewport: { width: 1024, height: 768 } });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
        value: { ...plans, rooms: [...plans.rooms, { roomId: "room-extra", name: "Pantry" }] } } } });
    });
    await expect(roomBox(gallery, "Pantry")).toHaveAttribute("aria-disabled", "true");
    await watchPolite(gallery);
    await mapTap(gallery, "room-extra");
    const limit = "Up to 100 rooms fit in one clean, so remove one to add another.";
    await expect(gallery.locator("[data-notice-slot]")).toContainText(limit);
    await expect(polite(gallery)).toHaveText(limit);
    expect((await snapshot(page)).selection.roomIds).toHaveLength(100);
    expect(await spoken(gallery)).toEqual([limit]);
  });

  test("the summary lists the rooms in preview order with the dock, and hides on a landscape phone (R27)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
    await expect(primary(gallery)).not.toHaveAttribute("aria-disabled", "true");
    const four = await listFormat(page, "en", ["Kitchen", "Living room", "2 more"]);
    await expect(gallery.locator(".action-summary")).toHaveText(`${four}, then back to the dock`);
    const state = await snapshot(page);
    await patchState(gallery, { selection: { ...state.selection, roomIds: ["room-a", "room-b"] } });
    await expect(gallery.locator(".action-summary")).toHaveText("Kitchen and Living room, then back to the dock");
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(gallery.locator(".action-summary")).toBeHidden();
  });

  test("@mobile peek holds the Now bar and the count on the primary", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms", narrow: true });
    await patchState(gallery, twoRooms(await snapshot(page)));
    await panelOf(gallery).getByRole("button", { name: "Collapse panel", exact: true }).press("Enter");
    const grip = gallery.locator(".sheet-grip");
    await expect(grip.getByRole("region", { name: "Robot status and action" })).toBeVisible();
    await expect(gallery.getByRole("button", { name: "Clean 2 rooms", exact: true })).toBeVisible();
  });

  test("Choosing rooms stays visible while the robot holds the selection (R17)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-busy", viewport: { width: 1024, height: 768 } });
    const chip = gallery.getByRole("group", { name: "Choosing rooms" });
    await expect(chip).toBeVisible();
    await expect(chip.getByRole("button", { name: "Done" })).toBeVisible();
    await expect(gallery.locator("matic-map-canvas-v4").getByText(/selected/)).toHaveCount(0);
    await patchState(gallery, { activity: "docked" });
    await expect(chip).toBeVisible();
  });

  test("@mobile the composer Clear stays a 44 px target under a coarse pointer", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const clear = listHeader(gallery).getByRole("button", { name: "Clear" });
    const box = await clear.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(gallery.locator("matic-map-canvas-v4 .choosing").getByRole("button", { name: "Clear" })).toHaveCount(0);
  });

  test("Arabic counts and a bidi room name (Review Focus 5)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const plans = state.resources.plans.value;
      element.localize = (key, values = {}) => {
        const name = key.split(".").at(-1);
        if (name === "v4_plan_summary_rooms") return `${values.count} غرف`;
        if (name === "v4_clean_rooms_summary") return `العودة إلى القاعدة بعد ${values.rooms}`;
        return undefined;
      };
      element.replaceWorkspaceState({ ...state, locale: "ar", resources: { ...state.resources, plans: { ...state.resources.plans,
        value: { ...plans, rooms: plans.rooms.map((room) => room.roomId === "room-a" ? { ...room, name: "مطبخ" } : room) } } } });
    });
    const four = await numberFormat(page, "ar", 4);
    const two = await numberFormat(page, "ar", 2);
    const selected = listHeader(gallery).locator("h3 bdi");
    await expect(selected).toHaveText(`${four} غرف`);
    await expect(selected).toHaveAttribute("dir", "auto");
    await expect.poll(() => selected.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");
    await expect(gallery.locator("matic-map-canvas-v4 .choosing")).toBeVisible();
    const summary = gallery.locator(".action-summary bdi");
    await expect(summary).toContainText(`${two} more`);
    await expect(summary).toHaveAttribute("dir", "auto");
    await expect.poll(() => summary.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");
    await expect(roomsGroup(gallery).getByText("مطبخ", { exact: true })).toBeVisible();
  });

  test("the summary and the tap announcement follow the preview and the gate", async ({ page }) => {
    await loadStoreHarness(page);
    const result = await page.evaluate(async (harness) => {
      const { createGalleryState, withGalleryRoomPreview, roomsSummary, roomTapAnnouncement, render } = await import(harness);
      const t = (key, fallback, placeholders = {}) => Object.entries(placeholders).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), fallback);
      const readSummary = (value) => {
        const node = document.createElement("div");
        render(value, node);
        const bdi = node.querySelector("bdi");
        return { text: node.textContent, bdi: bdi?.textContent, direction: bdi?.getAttribute("dir") };
      };
      const ready = createGalleryState("rooms-ready");
      const out = {};
      out.four = readSummary(roomsSummary(t, ready));
      // Preview order wins over selection order.
      const reversed = structuredClone(ready);
      reversed.manualRoomPreview.value.preview.rooms.reverse();
      out.reversed = readSummary(roomsSummary(t, reversed));
      const two = withGalleryRoomPreview({ ...ready, selection: { ...ready.selection, roomIds: ["room-a", "room-b"] } });
      out.two = readSummary(roomsSummary(t, two));
      out.none = roomsSummary(t, { ...ready, selection: { ...ready.selection, roomIds: [] } });
      const busy = { ...ready, activity: "cleaning" };
      out.busy = roomTapAnnouncement(t, busy, busy, "room-a");
      const verifying = { ...ready, coherence: "verifying" };
      out.verifying = roomTapAnnouncement(t, verifying, verifying, "room-a");
      out.removed = roomTapAnnouncement(t, ready, two, "room-c");
      out.added = roomTapAnnouncement(t, two, ready, "room-c");
      out.unknown = roomTapAnnouncement(t, two, ready, "scene-9");
      out.same = roomTapAnnouncement(t, ready, ready, "room-a");
      return out;
    }, HARNESS);
    expect(result.four).toEqual({ text: "Kitchen, Living room, and 2 more, then back to the dock", bdi: "Kitchen, Living room, and 2 more", direction: "auto" });
    expect(result.reversed).toEqual({ text: "Bedroom, Office, and 2 more, then back to the dock", bdi: "Bedroom, Office, and 2 more", direction: "auto" });
    expect(result.two).toEqual({ text: "Kitchen and Living room, then back to the dock", bdi: "Kitchen and Living room", direction: "auto" });
    expect(result.none).toBe("");
    expect(result.busy).toBe("Can't change rooms until the robot finishes or stops.");
    expect(result.verifying).toBe("Waiting for the map to be ready.");
    expect(result.removed).toBe("Office removed");
    expect(result.added).toBe("Office added");
    expect(result.unknown).toBeNull();
    expect(result.same).toBeNull();
  });

  test("an uncatalogued room cannot be tapped, a held tap reaches the reducer, and the selection draws with Room names off (R9, Review Focus 1)", async ({ page }) => {
    // The photo appearance marks selection with an outline, even without names.
    await paintOverlayOnCanvas(page);
    await loadStoreHarness(page);
    const result = await page.evaluate(async (harness) => {
      const { RendererController, GestureController, WorkspaceStore, createGalleryState, toggleRoom } = await import(harness);
      const out = {};
      const mount = (state) => {
        const canvas = document.createElement("canvas"), overlay = document.createElement("canvas");
        for (const element of [canvas, overlay]) {
          Object.assign(element.style, { position: "absolute", left: "31px", top: "47px", width: "720px", height: "540px" });
          document.body.append(element);
        }
        canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
        let fills = 0, outlines = 0;
        const context = overlay.getContext("2d"), { fill, stroke, clearRect } = context;
        context.clearRect = function(...args) { fills = 0; outlines = 0; return clearRect.apply(this, args); };
        context.fill = function(rule, ...rest) { if (rule === "evenodd") fills += 1; return fill.call(this, rule, ...rest); };
        context.stroke = function(...args) { if (this.lineWidth === 3) outlines += 1; return stroke.apply(this, args); };
        const store = new WorkspaceStore(state);
        let layers = "idle";
        const renderer = new RendererController(canvas, overlay, {
          onModuleStatus: (module, status) => { if (module === "renderer-layers") layers = status; },
        });
        renderer.setState(store.value);
        let taps = 0;
        const gestures = new GestureController(canvas, renderer, { state: () => store.value, drawReady: () => true, paused: () => false, onRoom: (roomId) => { taps += 1; toggleRoom(store, roomId); }, onCircles: () => {}, onCirclePreview: () => {} });
        const bounds = canvas.getBoundingClientRect();
        const tap = (x, y) => {
          for (const type of ["pointerdown", "pointerup"]) canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, pointerType: "mouse", clientX: x, clientY: y, bubbles: true }));
        };
        const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        // The chunk that draws the selection loads after the first frame that needs it.
        const settle = async () => {
          do await frames(); while (layers === "loading");
          await frames();
        };
        const scan = (want) => {
          for (let y = 20; y < 520; y += 10) for (let x = 20; x < 700; x += 10) {
            const room = renderer.roomAt(bounds.left + x, bounds.top + y);
            const inRoom = renderer.containsMapPoint(renderer.screenToMap(bounds.left + x, bounds.top + y));
            if (want === "hit" ? room : (!room && inRoom)) return { x: bounds.left + x, y: bounds.top + y, room };
          }
          return null;
        };
        const dispose = () => { gestures.dispose(); renderer.dispose(); canvas.remove(); overlay.remove(); };
        return { store, renderer, tap, settle, scan, fills: () => fills, outlines: () => outlines, taps: () => taps, dispose };
      };
      const base = createGalleryState("rooms");
      const bare = { ...base, optionalUiReady: true, view: "top", labelsVisible: false, appearance: "photo", selection: { ...base.selection, roomIds: [], roomSettings: [] } };
      // Kitchen loses its catalog entry.
      const plans = bare.resources.plans.value;
      const uncatalogued = { ...bare, resources: { ...bare.resources, areas: { ...bare.resources.areas, value: bare.resources.areas.value ? { ...bare.resources.areas.value, rooms: bare.resources.areas.value.rooms.filter((room) => room.roomId !== "room-a") } : null }, plans: { ...bare.resources.plans, value: { ...plans, rooms: plans.rooms.map((room) => room.roomId === "room-a" ? { ...room, name: "Elsewhere" } : room) } } } };
      let h = mount(uncatalogued);
      await h.settle();
      const orphan = h.scan("orphan");
      out.orphanFound = Boolean(orphan);
      if (orphan) h.tap(orphan.x, orphan.y);
      out.orphanTaps = h.taps();
      out.orphanSelection = h.store.value.selection.roomIds;
      h.dispose();

      h = mount(bare);
      await h.settle();
      const hit = h.scan("hit");
      out.hit = hit?.room ?? null;
      out.outlinesBefore = h.outlines();
      h.tap(hit.x, hit.y);
      out.selected = h.store.value.selection.roomIds;
      h.renderer.setState(h.store.value);
      await h.settle();
      out.fillsSelected = h.fills();
      out.outlinesSelected = h.outlines();
      h.renderer.setState({ ...h.store.value, workflow: "none" });
      await h.settle();
      out.outlinesHome = h.outlines();
      h.dispose();

      h = mount({ ...bare, coherence: "verifying" });
      await h.settle();
      h.tap(hit.x, hit.y);
      out.heldTaps = h.taps();
      out.heldSelection = h.store.value.selection.roomIds;
      h.dispose();

      h = mount({ ...bare, workflow: "plan", planView: "edit", coherence: "verifying", planDraft: { ...bare.planDraft, rooms: [] } });
      await h.settle();
      h.tap(hit.x, hit.y);
      out.planTaps = h.taps();
      h.dispose();
      return out;
    }, HARNESS);
    expect(result.orphanFound).toBe(true);
    expect(result.orphanTaps).toBe(0);
    expect(result.orphanSelection).toEqual([]);
    expect(result.hit).toMatch(/^room-/);
    expect(result.selected).toEqual([result.hit]);
    // The photo marks a chosen room with the accent fill as well as its outline.
    expect(result.fillsSelected).toBe(1);
    expect(result.outlinesSelected).toBe(result.outlinesBefore + 1);
    expect(result.outlinesHome).toBe(result.outlinesBefore);
    expect(result.heldTaps).toBe(1);
    expect(result.heldSelection).toEqual([]);
    expect(result.planTaps).toBe(0);
  });
});

test("map taps select run and plan rooms in both views and clear old deletion notices", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `
    export { RendererController } from "./frontend/map-studio-v4/renderer-controller";
    export { GestureController } from "./frontend/map-studio-v4/gesture-controller";
    export { WorkspaceStore } from "./frontend/map-studio-v4/state";
    export { toggleRoom } from "./frontend/map-studio-v4/room-selection";
    export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
  `, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/room-taps.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const { RendererController, GestureController, WorkspaceStore, createGalleryState, toggleRoom } = await import("/room-taps.js");
    const results = [];
    for (const workflow of ["rooms", "plan"]) for (const view of ["top", "three"]) {
      const canvas = document.createElement("canvas"), overlay = document.createElement("canvas");
      for (const element of [canvas, overlay]) {
        Object.assign(element.style, { position: "absolute", left: "31px", top: "47px", width: "720px", height: "540px" });
        document.body.append(element);
      }
      const initial = createGalleryState("rooms");
      // Taps change the plan only in Edit.
      const store = new WorkspaceStore({ ...initial, workflow, view, planView: "edit", selection: { ...initial.selection, roomIds: [], roomSettings: [] }, planDraft: { ...initial.planDraft, rooms: [] } });
      const renderer = new RendererController(canvas, overlay);
      renderer.setState(store.value);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const gestures = new GestureController(canvas, renderer, { state: () => store.value, drawReady: () => true, paused: () => false, onRoom: roomId => workflow === "rooms" ? toggleRoom(store, roomId) : store.dispatch({ type: "toggle-room", roomId }), onCircles: () => {}, onCirclePreview: () => {} });
      const bounds = canvas.getBoundingClientRect();
      let hit;
      for (let y = 20; y < 520 && !hit; y += 10) for (let x = 20; x < 700 && !hit; x += 10) {
        const room = renderer.roomAt(bounds.left + x, bounds.top + y);
        if (room) hit = { x: bounds.left + x, y: bounds.top + y, room };
      }
      if (!hit) throw new Error(`No selectable room in ${view}`);
      const mapPoint = renderer.screenToMap(hit.x, hit.y);
      const projected = renderer.mapToScreen(mapPoint);
      if (Math.hypot(projected.x + bounds.left - hit.x, projected.y + bounds.top - hit.y) > .01) throw new Error("Room projection mismatch");
      const tap = (end = "pointerup") => {
        for (const type of ["pointerdown", end]) canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, pointerType: "mouse", clientX: hit.x, clientY: hit.y, bubbles: true }));
      };
      // Synthetic pointers have no browser capture owner.
      canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
      tap();
      const selected = workflow === "plan" ? store.value.planDraft.rooms.map(room => room.roomId) : store.value.selection.roomIds;
      tap("pointercancel");
      const afterCancel = workflow === "plan" ? store.value.planDraft.rooms.map(room => room.roomId) : store.value.selection.roomIds;
      tap();
      const remaining = workflow === "plan" ? store.value.planDraft.rooms.length : store.value.selection.roomIds.length;
      store.replace({ ...store.value, notice: { tone: "success", key: "v4_notice_plan_deleted", fallback: "Plan deleted" } });
      store.dispatch({ type: "select-plan", planId: "daily" });
      results.push({ selected, afterCancel, remaining, room: hit.room, notice: store.value.notice });
      gestures.dispose(); renderer.dispose(); canvas.remove(); overlay.remove();
    }
    return results;
  });
  for (const result of results) {
    expect(result.selected).toEqual([result.room]);
    expect(result.afterCancel).toEqual(result.selected);
    expect(result.remaining).toBe(0);
    expect(result.notice).toBeNull();
  }
});
