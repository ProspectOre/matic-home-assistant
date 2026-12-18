import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openPhotos as openPhotosRow, spaceTab } from "./map_studio_v4_space_nav.mjs";

// Photos in Matic Map: albums newest first with sharp thumbnails, a
// full-screen viewer that steps through every photo by button, arrow key or
// swipe, and a read that fetches nothing but this robot's photo routes.

const ROUTE = "/api/matic_robot/photo/synthetic-entry";
const shot = (id, capturedAt, { area = "Kitchen", source = "home_assistant", starred = false } = {}) => ({
  photo_id: id, captured_at: capturedAt, source, starred, area,
  pose: { x: 1, y: 2, heading: 0.5, mission_id: 7 },
  url: `${ROUTE}/${id}`, preview_url: `${ROUTE}/preview/${id}`,
});

const GALLERY = {
  map: { map_session_key: "a".repeat(64), mission_id: 7 },
  viewpoints: [
    { viewpoint_id: "v1", name: "Back door", mission_id: 7, x: 1, y: 2, heading: 0.5, room_id: "r1" },
    // Saved on another floor's map, so not drawn on this one.
    { viewpoint_id: "v2", name: "Landing", mission_id: 8, x: 0, y: 0, heading: 0, room_id: "r9" },
  ],
  albums: [
    { album: "tour-2", photos: [shot("p3", "2026-11-19T18:02:00+00:00", { area: "Hall" }), shot("p2", "2026-11-19T18:00:00+00:00", { starred: true })] },
    { album: "manual", photos: [shot("p1", "2026-11-18T09:00:00+00:00", { area: null, source: "matic_app" })] },
  ],
};

const mountPanel = async (page, photoGallery) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    panel.dataset.testPanel = "true";
    document.body.append(panel);
    await customElements.whenDefined(tag);
    await panel.updateComplete;
  }, panelTag);
  const panel = page.locator(`${panelTag}[data-test-panel=true]`);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  return panel;
};

const openPhotos = async (panel) => {
  await openPhotosRow(panel);
  await expect(panel.getByRole("heading", { level: 2, name: "Photos" })).toBeVisible();
};

const photoReads = (page) => page.evaluate(() => window.__photoReads ?? []);

test("Photos lists albums newest first and the viewer steps through every photo", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator("h3")).toHaveText([/^Photo check Nov 19, 2026, \d+:00 [AP]M · 2 photos$/, /^Single photos Nov 18, 2026$/, "Saved viewpoints"]);
  await expect(gallery.getByRole("button", { name: "Delete Back door" })).toHaveCount(0);
  await gallery.getByRole("button", { name: "Saved viewpoints" }).click();
  await expect(gallery.getByRole("listitem").filter({ hasText: "Back door" })).toHaveCount(1);
  // The viewpoints on this floor's map go to the map canvas.
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().photoMarks)).toEqual({
    mapSessionKey: "a".repeat(64), viewpoints: [{ id: "v1", name: "Back door", x: 1, y: 2, heading: 0.5 }], draft: null,
  });
  await expect(gallery.locator(".shot img")).toHaveCount(3);
  await expect(gallery.locator(".caption bdi")).toHaveText(["Hall", "Kitchen", "Matic app"]);
  expect((await photoReads(page)).sort()).toEqual([`${ROUTE}/p1?thumbnail=1`, `${ROUTE}/p2?thumbnail=1`, `${ROUTE}/p3?thumbnail=1`]);

  const shots = gallery.locator(".shot");
  await expect(shots.nth(0)).toHaveAccessibleName(/^Hall · /);
  await expect(shots.nth(2)).toHaveAccessibleName(/^From the Matic app · /);
  await shots.nth(0).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer).toHaveAccessibleName(/^Hall · /);
  await expect(viewer.getByRole("img")).toHaveAccessibleName(/^Hall · /);
  await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(viewer.getByRole("button", { name: "Newer" })).toBeDisabled();
  expect(await photoReads(page)).toContain(`${ROUTE}/p3`);

  await page.keyboard.press("ArrowRight");
  await expect(viewer).toHaveAccessibleName(/^Kitchen · /);
  // The check's last photo steps on into the next album.
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer).toHaveAccessibleName(/^From the Matic app · /);
  await expect(viewer.getByRole("button", { name: "Older" })).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toHaveAccessibleName(/^Kitchen · /);

  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  // Escape closed the viewer only; Photos stays open with focus on the first photo opened.
  await expect(panel.getByRole("heading", { level: 2, name: "Photos" })).toBeVisible();
  await expect(shots.nth(0)).toBeFocused();
  const reads = (await photoReads(page)).filter((path) => !path.endsWith("?thumbnail=1"));
  expect(reads).toEqual([`${ROUTE}/p3`, `${ROUTE}/p2`, `${ROUTE}/p1`, `${ROUTE}/p2`]);
});

test("the photo grid filters by room and star without losing captions", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  const shots = gallery.locator(".shot");
  const room = gallery.getByLabel("Room or viewpoint");
  await room.selectOption("Kitchen");
  await expect(shots).toHaveCount(1);
  await expect(gallery.locator(".caption bdi")).toHaveText("Kitchen");
  await gallery.getByRole("button", { name: "Starred only" }).click();
  await expect(shots).toHaveCount(1);
  await expect(shots.first()).toHaveAccessibleName(/^Kitchen · .*starred$/);
  await room.selectOption("Hall");
  await expect(shots).toHaveCount(0);
  await expect(gallery.getByText("No photos match these filters.")).toBeVisible();
  await gallery.getByRole("button", { name: "Show all photos" }).click();
  await expect(room).toHaveValue("");
  await expect(gallery.getByRole("button", { name: "Starred only" })).toHaveAttribute("aria-pressed", "false");
  await expect(shots.first()).toBeFocused();
  await expect(shots).toHaveCount(3);
  await room.selectOption("Hall");
  await expect(shots).toHaveCount(1);
  await room.selectOption("");
  await expect(shots).toHaveCount(3);
});

test("on a phone the viewer fills the screen and a swipe turns the photo", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").nth(0).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer.getByRole("img")).toBeVisible();
  // WebKit lays out 100dvh a fraction of a pixel short.
  const box = await viewer.boundingBox();
  expect(Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)]))).toEqual({ x: 0, y: 0, width: 390, height: 844 });

  const swipe = async (from, to) => {
    await page.mouse.move(from, 420);
    await page.mouse.down();
    await page.mouse.move(to, 420, { steps: 4 });
    await page.mouse.up();
  };
  await swipe(300, 80);
  await expect(viewer).toHaveAccessibleName(/^Kitchen · /);
  await swipe(80, 300);
  await expect(viewer).toHaveAccessibleName(/^Hall · /);
  // A short drag is a tap, not a swipe.
  await swipe(200, 180);
  await expect(viewer).toHaveAccessibleName(/^Hall · /);
});

test("Photos explains an empty library and offers Try again after a failed read", async ({ page }) => {
  const panel = await mountPanel(page, { map: null, viewpoints: [], albums: [] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery).toContainText("No photos yet.");
  await expect(gallery.locator("h3")).toHaveText(["Saved viewpoints"]);

  // A photo link outside this robot's photo route fails the whole read, and nothing is fetched.
  await page.evaluate((route) => {
    window.__photoGalleryReply = { map: null, viewpoints: [], albums: [{ album: "manual", photos: [{
      photo_id: "p1", captured_at: "2026-11-18T09:00:00+00:00", source: "home_assistant", starred: false, area: null, pose: null,
      url: "/api/elsewhere/p1", preview_url: `${route}/preview/p1`,
    }] }] };
  }, ROUTE);
  await spaceTab(panel, "Activity").click();
  await openPhotosRow(panel);
  await expect(gallery.getByRole("alert")).toHaveText("Couldn't load the photos.");
  expect(await photoReads(page)).toEqual([]);

  await page.evaluate(() => { window.__photoGalleryReply = null; });
  await gallery.getByRole("button", { name: "Try again" }).click();
  await expect(gallery).toContainText("No photos yet.");
});

test("a photo that fails to load says so and loads on Try again", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate((path) => { window.__photoFailures = [path]; }, `${ROUTE}/p3`);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").nth(0).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer.getByRole("alert")).toHaveText("Couldn't load this photo.");
  await page.evaluate(() => { window.__photoFailures = []; });
  await viewer.getByRole("button", { name: "Try again" }).click();
  await expect(viewer.getByRole("img")).toHaveAccessibleName(/^Hall · /);
  await expect(viewer.getByRole("alert")).toHaveCount(0);
});

test("the grid shows sixty photos at a time and reads previews only for those shown", async ({ page }) => {
  const photos = Array.from({ length: 65 }, (_, index) => shot(`q${index}`, new Date(Date.UTC(2026, 10, 19, 12, 0) - index * 60_000).toISOString()));
  const panel = await mountPanel(page, { map: null, viewpoints: [], albums: [{ album: "tour-9", photos: photos.slice(0, 50) }, { album: "manual", photos: photos.slice(50) }] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot img")).toHaveCount(60);
  await expect(gallery.locator(".shot")).toHaveCount(60);
  await expect(gallery.locator("h3")).toHaveText([/^Photo check Nov 19, 2026, .* · 50 photos$/, /^Single photos Nov 19, 2026$/, "Saved viewpoints"]);
  expect((await photoReads(page)).length).toBe(60);
  await gallery.getByRole("button", { name: "Show older photos" }).click();
  await expect(gallery.locator(".shot img")).toHaveCount(65);
  await expect(gallery.getByRole("button", { name: "Show older photos" })).toHaveCount(0);
  await expect(gallery.locator(".shot").nth(60)).toBeFocused();
  expect(new Set(await photoReads(page)).size).toBe(65);
});

test("the live check does not use slots in the older photo grid", async ({ page }) => {
  const photos = Array.from({ length: 60 }, (_, index) => shot(
    `older-${index}`,
    new Date(Date.UTC(2026, 10, 19, 12) - index * 60_000).toISOString(),
  ));
  const live = [shot("live-1", "2026-11-20T12:00:00Z")];
  const panel = await mountPanel(page, { map: null, viewpoints: [], albums: [
    { album: "tour-live", photos: live }, { album: "manual", photos },
  ] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator("matic-photo-actions-v4").evaluate(element => element.dispatchEvent(
    new CustomEvent("photo-tour-live", { detail: "tour-live" }),
  ));
  await expect(gallery.locator(".live-album .shot")).toHaveCount(1);
  await expect(gallery.locator("section:not(.live-album) .shot img")).toHaveCount(60);
  await expect(gallery.getByRole("button", { name: "Show older photos" })).toHaveCount(0);
  await page.evaluate(() => {
    history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=missing");
    window.dispatchEvent(new Event("location-changed"));
  });
  await expect(gallery.getByText("This photo is no longer available.")).toBeVisible();
  await expect(gallery.locator(".live-album")).toHaveCount(0);
});

test("the last filtered photo page receives focus when its button disappears", async ({ page }) => {
  const photos = Array.from({ length: 121 }, (_, index) => shot(
    `filtered-${index}`,
    new Date(Date.UTC(2026, 10, 20, 0) - index * 60_000).toISOString(),
    { area: index === 120 ? "Hall" : "Kitchen" },
  ));
  const panel = await mountPanel(page, { map: null, viewpoints: [], albums: [{ album: "manual", photos }] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  const room = gallery.getByLabel("Room or viewpoint");
  await room.selectOption("Kitchen");
  const shots = gallery.locator(".shot");
  await expect(shots).toHaveCount(60);
  const more = gallery.getByRole("button", { name: "Show older photos" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(shots).toHaveCount(120);
  await expect(gallery.getByRole("button", { name: "Show older photos" })).toHaveCount(0);
  await expect(shots.nth(60)).toBeFocused();
});

test("Photos opened before a robot is chosen says so, then reads once one is", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'import "./frontend/map-studio-v4/photo-gallery";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/photo-gallery-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  await page.evaluate(async () => {
    await import("/photo-gallery-test.js");
    document.body.append(document.createElement("matic-photo-gallery-v4"));
  });
  const gallery = page.locator("matic-photo-gallery-v4");
  await expect(gallery.getByRole("alert")).toHaveText("Couldn't load the photos.");
  await gallery.evaluate((element) => {
    element.backend = { photoGallery: async () => ({ map: null, viewpoints: [], albums: [] }), photo: async () => new Blob() };
    element.entryId = "entry";
  });
  await expect(gallery).toContainText("No photos yet.");
});

test("photos run newest first by time when single photos straddle a photo check", async ({ page }) => {
  const panel = await mountPanel(page, { map: null, viewpoints: [], albums: [
    { album: "manual", photos: [shot("m10", "2026-11-10T09:00:00+00:00", { area: "Den" }), shot("m1", "2026-11-01T09:00:00+00:00", { area: "Porch" })] },
    { album: "tour-5", photos: [shot("t5", "2026-11-05T09:00:00+00:00", { area: "Hall" })] },
  ] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator("h3")).toHaveText([/^Single photos Nov 10, 2026$/, /^Photo check Nov 5, 2026, .* · 1 photo$/, /^Single photos Nov 1, 2026$/, "Saved viewpoints"]);
  for (const [index, name] of [/^Den · /, /^Hall · /, /^Porch · /].entries()) {
    await expect(gallery.locator(".shot").nth(index)).toHaveAccessibleName(name);
  }
  await gallery.locator(".shot").nth(0).click();
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer).toHaveAccessibleName(/^Hall · /);
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer).toHaveAccessibleName(/^Porch · /);
});

test("the gallery read accepts the server's 5,000 newest photos and its longest names", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { parsePhotoGallery } from "./frontend/map-studio-v4/photo-gallery-data";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/photo-gallery-data-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async (route) => {
    const { parsePhotoGallery } = await import("/photo-gallery-data-test.js");
    // GALLERY_MAX_PHOTOS in photo_gallery_view.py.
    const photos = (count) => Array.from({ length: count }, (_, index) => ({
      photo_id: `p${index}`, captured_at: "2026-11-18T09:00:00+00:00", source: "home_assistant", starred: false,
      area: "A".repeat(512), pose: null, url: `${route}/p${index}`, preview_url: `${route}/preview/p${index}`,
    }));
    const read = (count) => {
      try {
        // A viewpoint name of 64 code points, each two UTF-16 units.
        return parsePhotoGallery({ map: null, viewpoints: [{ viewpoint_id: "v1", name: "\u{1F600}".repeat(64), mission_id: 7, x: 0, y: 0, heading: 0, room_id: "r1" }], albums: photos(count).map((photo) => ({ album: photo.photo_id, photos: [photo] })) }, "synthetic-entry").albums.length;
      } catch (error) {
        return error.code;
      }
    };
    return [read(5_000), read(5_001)];
  }, ROUTE);
  expect(result).toEqual([5_000, "invalid-photo-gallery"]);
});

test("each viewpoint is a pin with a wedge facing its heading on the mirrored map", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { drawViewpoints } from "./frontend/map-studio-v4/photo-marks"; export { initialWorkspaceState } from "./frontend/map-studio-v4/state";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route("**/photo-marks-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { drawViewpoints, initialWorkspaceState } = await import("/photo-marks-test.js");
    const key = "a".repeat(64);
    const base = initialWorkspaceState();
    const state = (changes) => ({
      ...base, workflow: "photos", dataMode: "live",
      resources: { ...base.resources, entry: { mapSessionKey: key } },
      photoMarks: { mapSessionKey: key, viewpoints: [{ id: "v1", name: "Back door", x: 1, y: 2, heading: 0 }], draft: null },
      ...changes,
    });
    const draw = (value) => {
      const calls = [];
      const context = new Proxy({}, {
        get: (_target, name) => (...args) => { calls.push([name, ...args.map((arg) => typeof arg === "number" ? Math.round(arg) : arg)]); },
        set: (_target, name, value) => { calls.push([`=${String(name)}`, value]); return true; },
      });
      const palette = { accent: [0, 0, 0], onAccent: [255, 255, 255], text: [0, 0, 0] };
      // The map mirrors X, as Matic Map does: +x metres go left on screen.
      drawViewpoints(context, value, palette, (x, y) => ({ x: 300 - x * 100, y: 300 - y * 100 }));
      return calls;
    };
    const shown = draw(state({}));
    return {
      pin: shown.find(([name]) => name === "arc").slice(1, 3),
      tip: shown.filter(([name]) => name === "lineTo")[2].slice(1),
      label: shown.find(([name]) => name === "fillText").slice(1),
      // Set inside the drawing, whatever alignment room names left on the shared context.
      align: shown.findLast(([name], index) => name === "=textAlign" && index < shown.findIndex(([call]) => call === "fillText"))?.[1],
      otherWorkflow: draw(state({ workflow: "runs" })).length,
      otherMap: draw(state({ photoMarks: { mapSessionKey: "b".repeat(64), viewpoints: [{ id: "v1", name: "Back door", x: 1, y: 2, heading: 0 }], draft: null } })).length,
      // The viewpoint being placed: dashed, unnamed, drawn with no saved ones.
      placing: draw(state({ photoMarks: { mapSessionKey: key, viewpoints: [], draft: { spot: { x: 0, y: 0 }, heading: Math.PI / 2 } } })),
      unplaced: draw(state({ photoMarks: { mapSessionKey: key, viewpoints: [], draft: { spot: null, heading: 0 } } })).length,
    };
  });
  expect(result.pin).toEqual([200, 100]);
  // Heading 0 faces +x, which the mirrored map draws to the left: 1.2 m is 120 px.
  expect(result.tip).toEqual([80, 100]);
  expect(result.label).toEqual(["Back door", 210, 100]);
  expect(result.align).toBe("left");
  expect(result.otherWorkflow).toBe(0);
  expect(result.otherMap).toBe(0);
  expect(result.placing.find(([name]) => name === "setLineDash")).toEqual(["setLineDash", [5, 4]]);
  expect(result.placing.find(([name]) => name === "arc").slice(1, 4)).toEqual([300, 300, 8]);
  // Heading pi/2 faces +y, up the screen.
  expect(result.placing.filter(([name]) => name === "lineTo")[2].slice(1)).toEqual([300, 180]);
  expect(result.placing.some(([name]) => name === "fillText")).toBe(false);
  expect(result.unplaced).toBe(0);
});

test("changing robots clears photo filters and retires outstanding star changes", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.getByRole("combobox", { name: "Room or viewpoint" }).selectOption("Kitchen");
  await gallery.getByRole("button", { name: "Starred only" }).click();
  await gallery.locator(".shot").click();
  await gallery.evaluate((element) => {
    const backend = element.backend;
    const read = backend.photoGallery.bind(backend);
    const previous = element.entryId;
    backend.photoGallery = async (_entry, signal) => {
      const catalog = await read(previous, signal);
      return { ...catalog, albums: catalog.albums.map((album) => ({ ...album,
        photos: album.photos.map((photo) => ({ ...photo, area: null })),
      })) };
    };
    window.previousStar = Promise.withResolvers();
    backend.starPhoto = () => window.previousStar.promise;
  });
  await gallery.getByRole("dialog").getByRole("button", { name: "Star", exact: true, pressed: true }).click();
  await gallery.evaluate((element) => { element.entryId = "another-entry"; });
  await expect(gallery.getByRole("combobox", { name: "Room or viewpoint" })).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Starred only" })).toHaveAttribute("aria-pressed", "false");
  await expect(gallery.locator(".shot")).toHaveCount(3);
  await page.evaluate(() => window.previousStar.resolve(false));
  await gallery.getByRole("button", { name: "Starred only" }).click();
  await expect(gallery.locator(".shot")).toHaveCount(1);
});

async function photoActions(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await expect(actions.getByRole("button", { name: "Take photo" })).toBeVisible();
  return actions;
}

test("manual photo waits for a new library record without repeating the command", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Take photo" }).click();
  await expect(controls.getByText("Waiting for the photo…")).toBeVisible();
  const reply = structuredClone(GALLERY);
  reply.albums[1].photos.unshift(shot("snap", "2026-12-01T12:00:00Z"));
  await page.evaluate(data => { window.__photoGalleryReply = data; }, reply);
  await expect(controls.getByText("New photo saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([
    { domain: "button", service: "press", data: {}, target: { entity_id: "button.snap" } },
  ]);
});

test("check excludes private rooms and other floors, bounds turns and requires explicit AI consent", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  const add = controls.getByLabel("Add a stop");
  await expect(add.locator("option")).toHaveText(["Add a stop", "Kitchen", "Hall", "Back door"]);
  await add.selectOption("r:r1");
  await add.selectOption("v:v1");
  await controls.getByLabel("Photos at this viewpoint").selectOption("4");
  await expect(controls.getByText("5 of 12 photos")).toBeVisible();
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  const run = controls.getByRole("button", { name: "Start check" });
  await controls.getByRole("textbox", { name: "Question" }).fill("Is the door closed?");
  await expect(run).toBeDisabled();
  const consent = controls.getByRole("checkbox");
  await consent.check();
  await controls.getByRole("textbox", { name: "Question" }).fill("Is the back door closed?");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.evaluate(() => {
    window.__tourResponse = { response: { robots: [{ entity_id: "vacuum.synthetic", photos: [
      { room: "r1", analysis: { summary: "Door looks closed." } },
    ] }] } };
  });
  await run.click();
  await expect(controls.getByText("Kitchen: Door looks closed.")).toBeVisible();
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([{
    domain: "matic_robot", service: "run_photo_tour", target: { entity_id: "vacuum.synthetic" },
    data: { stops: [{ room: "r1" }, { viewpoint: "v1", look_around: 4 }], report_failures: true,
      question: "Is the back door closed?", ai_task_entity_id: "ai_task.test" },
  }]);
});

test("Start says why it is off until the stops and any AI question are ready", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  const start = controls.getByRole("button", { name: "Start check" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Can’t start until you add a stop.");
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await expect(start).toBeEnabled();
  await expect(start).toHaveAccessibleDescription("");
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  await expect(start).toHaveAccessibleDescription("Can’t start until you write a question for the AI task.");
  await controls.getByRole("textbox", { name: "Question" }).fill("Is the door closed?");
  await expect(start).toHaveAccessibleDescription("Can’t start until you allow sharing photos with the AI task.");
  await controls.getByRole("checkbox").check();
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a check started here tracks each stop, shows its photos as they arrive and opens the album", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("[data-test-panel=true]");
  const gallery = panel.locator("matic-photo-gallery-v4");
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await page.evaluate(() => {
    window.__tourResponse = new Promise(resolve => { window.__finishTour = resolve; });
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  const stops = controls.locator(".live li");
  await expect(stops).toHaveText(["1 Kitchen", "2 Hall"]);
  await page.evaluate(() => Object.assign(window.__photoControls, { running: true,
    progress: { id: "tour-2", phase: "visiting", saved: 1, total: 2, current: "Hall", next: null } }));
  await expect(stops.nth(0)).toHaveClass(/done/);
  await expect(stops.nth(0)).toContainText("Saved");
  await expect(stops.nth(1)).toHaveAttribute("aria-current", "step");
  // A check that ends early finishes with a stop unsaved, and only the saved one is marked.
  await page.evaluate(() => { window.__photoControls.progress.phase = "requesting_dock"; });
  await expect(stops.nth(1)).not.toHaveAttribute("aria-current", "step");
  await expect(stops.nth(1)).not.toHaveClass(/done/);
  await expect(stops.nth(0)).toHaveClass(/done/);
  // While the first photo is analyzed the robot is still at its stop; the next stop has not started.
  await page.evaluate(() => { window.__photoControls.progress.phase = "analyzing"; });
  await expect(stops.nth(0)).toHaveAttribute("aria-current", "step");
  await expect(stops.nth(0)).not.toHaveClass(/done/);
  await expect(stops.nth(1)).not.toHaveAttribute("aria-current", "step");
  await page.evaluate(() => { window.__photoControls.progress.phase = "visiting"; });
  await expect(stops.nth(1)).toHaveAttribute("aria-current", "step");
  await expect(controls).toHaveAttribute("live", "");
  expect(await controls.evaluate(el => getComputedStyle(el).position)).toBe("sticky");
  const album = gallery.locator(".live-album");
  await expect(album.getByRole("heading")).toHaveText("Photos from this check 2 photos");
  await expect(album.locator(".caption bdi")).toHaveText(["Hall", "Kitchen"]);
  await expect(gallery.locator(".shot")).toHaveCount(3);
  // A room filter applies to the check's photos too; the heading still counts the whole album.
  await gallery.getByLabel("Room or viewpoint").selectOption("Hall");
  await expect(album.locator(".caption bdi")).toHaveText(["Hall"]);
  await expect(album.getByRole("heading")).toHaveText("Photos from this check 2 photos");
  await gallery.getByLabel("Room or viewpoint").selectOption("");
  await page.evaluate(() => {
    Object.assign(window.__photoControls, { running: false, progress: null });
    window.__finishTour({ robots: [{ entity_id: "vacuum.synthetic", photos: [{ room: "Kitchen", photo_id: "p2" }, { room: "Hall", photo_id: "p3" }] }] });
  });
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  await expect(controls.getByText("2 photos saved in a new album below. Check that the robot returns to the dock.")).toBeVisible();
  await expect(album).toHaveCount(0);
  await expect(controls).not.toHaveAttribute("live", "");
  await controls.getByRole("button", { name: "View photos" }).click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour"]);
});

test("privacy saves exclusions and cooldown separately from motion or capture", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await controls.getByLabel("Minutes between checks").fill("30");
  await controls.getByLabel("Allow photo checks").uncheck();
  await expect(controls.getByLabel("Minutes between checks")).toHaveCount(0);
  await controls.getByLabel("Kitchen").check();
  await controls.getByRole("button", { name: "Save settings" }).click();
  await expect(controls.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls)).toMatchObject({ allowed: false, blocked: ["r3", "r1"], seconds: 1800 });
  await controls.getByRole("button", { name: "Photo check" }).click();
  await expect(controls.getByText(/Checks are off/)).toBeVisible();
  await expect(controls.getByRole("button", { name: "Start check" })).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const [reason, notice] of [
  ["photo_tour_low_battery", /so the check didn’t finish\. Charge the robot and check any photos below, then try again\./],
  ["photo_tour_running", /A photo check is already running on this robot/],
  ["photo_tour_timeout", /The check reached its time limit/],
  ["viewpoint_other_floor", /A stop is on another floor/],
]) test(`keeps the non-AI route after ${reason}`, async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await page.evaluate(reason => {
    window.__tourResponse = { robots: [{ entity_id: "vacuum.synthetic", photos: [], error: { reason } }] };
  }, reason);
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByRole("alert")).toHaveText(notice);
  await expect(controls.locator(".stop bdi")).toHaveText("Hall");
  // The notice points at the saved photos, so the gallery stays visible beside the kept route.
  await expect(page.locator("[data-test-panel=true] matic-photo-gallery-v4 .shot").first()).toBeVisible();
  await expect(controls).not.toHaveAttribute("editing", "");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls[0].data)).toEqual({ stops: [{ room: "r2" }], report_failures: true });
});

test("a failed privacy update preserves the draft and stays independent of the gallery", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await controls.getByLabel("Hall").check();
  await page.evaluate(() => { window.__rejectPrivacy = true; });
  await controls.getByRole("button", { name: "Save settings" }).click();
  await expect(controls.getByText(/Couldn’t save/)).toBeVisible();
  await expect(controls.getByLabel("Hall")).toBeChecked();
  expect(await page.evaluate(() => window.__photoControls.blocked)).toEqual(["r3"]);
  await page.evaluate(() => { window.__rejectPrivacy = false; });
  await controls.getByRole("button", { name: "Save settings" }).click();
  await expect(controls.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls.blocked)).toEqual(["r3", "r2"]);
});

test("Stop check remains available during the service wait and never repeats the check", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    window.__tourResponse = new Promise(resolve => {
      window.__finishTour = () => {
        window.__photoControls.running = false;
        resolve({ robots: [{ entity_id: "vacuum.synthetic", error: { reason: "photo_tour_stopped" }, photos: [] }] });
      };
    });
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByRole("button", { name: "Stop check" })).toBeVisible();
  await page.evaluate(() => {
    window.__photoControls.running = true;
    window.__photoControls.progress = {id:"active", phase:"visiting", current:"Kitchen", next:null, saved:0, total:1};
  });
  await expect(controls.getByRole("progressbar")).toHaveAttribute("aria-valuenow","0");
  await expect(controls.getByRole("status")).toHaveText("Kitchen");
  await controls.getByRole("button", { name: "Stop check" }).click();
  await expect(controls.getByText("Check stopped.")).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour", "stop"]);
});

test("blocked manual capture and stale check drafts do not send a robot command", async ({ page }) => {
  const controls = await photoActions(page);
  await page.evaluate(() => { window.__photoControls.refusal = "photo_tour_room_blocked"; });
  await controls.getByRole("button", { name: "Take photo" }).click();
  await expect(controls.getByText(/Photos are off in this room/)).toBeVisible();
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => { window.__photoControls.revision = "new-map"; });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByText(/Check the current map/)).toBeVisible();
  // A changed map during the time between checks is still a photo problem, not a check one.
  await page.evaluate(() => Object.assign(window.__photoControls, { refusal: null, revision: "map-2", wait: 300 }));
  await controls.getByRole("button", { name: "Take photo" }).click();
  await expect(controls.getByRole("alert")).toHaveText("The map or photo privacy changed, so no photo was taken. Check the current map and excluded rooms in Photo privacy.");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("check caps a twelve-photo route and unlocking a stop restores the picker", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  const add = controls.getByLabel("Add a stop");
  for (let i = 0; i < 3; i++) {
    await add.selectOption("v:v1");
    await controls.getByLabel("Photos at this viewpoint").last().selectOption("4");
  }
  await expect(controls.getByText("12 of 12 photos")).toBeVisible();
  await expect(add).toHaveCount(0);
  await controls.getByRole("button", { name: "Remove stop 2" }).click();
  await expect(controls.getByText("8 of 12 photos")).toBeVisible();
  await expect(add).toBeVisible();
  await controls.getByRole("button", { name: "Cancel" }).click();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a cooldown on reopening Photos holds Start while keeping manual capture available", async ({ page }) => {
  const controls = await photoActions(page);
  await page.evaluate(() => { window.__photoControls.wait = 180; });
  const panel = page.locator("[data-test-panel=true]");
  await spaceTab(panel, "Activity").click();
  await openPhotos(panel);
  await expect(controls.getByRole("button", { name: "Take photo" })).toBeEnabled();
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await expect(controls.getByText(/Next check available in about 3 min/)).toBeVisible();
  await expect(controls.getByRole("button", { name: "Start check" })).toBeDisabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Start still says why it is off after the open save form loses its last stop", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByRole("button", { name: "Save check" }).click();
  await controls.getByRole("button", { name: "Remove stop 1" }).click();
  await expect(controls.getByRole("button", { name: "Start check" })).toBeDisabled();
  await expect(controls.getByText("Can’t start until you add a stop.")).toBeVisible();
});

test("Ask AI sends just the open photo on explicit submission and clears the answer on return", async ({page}) => {
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  const viewer = gallery.getByRole("dialog");
  const ask = viewer.getByRole("button", {name:"Ask AI", exact:true});
  await ask.click();
  const question = viewer.getByRole("textbox", {name:"Question"});
  await expect(question).toBeFocused();
  const send = viewer.getByRole("button", {name:"Send photo and question"});
  await expect(send).toBeDisabled();
  await question.fill("Is the door closed?");
  await question.press("ArrowLeft");
  await expect(viewer).toHaveAccessibleName(/^Hall/);
  await expect(viewer).toContainText("Test task will receive the full photo");
  expect(await page.evaluate(() => window.__questions)).toBeUndefined();
  await send.click();
  await expect(viewer.getByRole("status")).toHaveText("The door is closed.");
  expect(await page.evaluate(() => window.__questions)).toEqual([
    {photo_id:"p3", question:"Is the door closed?", ai_task_entity_id:"ai_task.test", consent:true},
  ]);
  await page.keyboard.press("Escape");
  await expect(ask).toBeFocused();
  await viewer.getByRole("button", {name:"Older"}).click();
  await ask.click();
  await expect(question).toHaveValue("");
  await expect(viewer).not.toContainText("The door is closed.");
});

test("leaving an in-flight question retires its answer and prevents duplicate submissions", async ({page}) => {
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  await page.evaluate(() => { window.__holdQuestion = new Promise(resolve => {window.__releaseQuestion = resolve;}); });
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", {name:"Ask AI", exact:true}).click();
  await viewer.getByRole("textbox").fill("Is the door closed?");
  await viewer.getByRole("button", {name:"Send photo and question"}).click();
  await expect(viewer.getByRole("button", {name:/Waiting for an answer/})).toBeDisabled();
  await viewer.getByRole("button", {name:"Back to photo"}).click();
  await viewer.getByRole("button", {name:"Older"}).click();
  await viewer.getByRole("button", {name:"Ask AI", exact:true}).click();
  await page.evaluate(() => window.__releaseQuestion());
  await expect(viewer.getByRole("textbox")).toHaveValue("");
  await expect(viewer).not.toContainText("The door is closed.");
  expect(await page.evaluate(() => window.__questions)).toHaveLength(1);
});

test("multiple AI tasks require a choice and unsupported tasks stay out of the viewer", async ({page}) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => { window.__photoControls = {
    revision:"test", vacuum:null, button:null, rooms:{}, allowed:false, blocked:[],
    seconds:900, wait:0, running:false, tasks:{"ai_task.a":"Local", "ai_task.b":"Other"},
  }; });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", {name:"Ask AI", exact:true}).click();
  await viewer.getByRole("textbox").fill("Is the door closed?");
  const send = viewer.getByRole("button", {name:"Send photo and question"});
  await expect(send).toBeDisabled();
  await viewer.getByRole("combobox").selectOption("ai_task.b");
  await expect(viewer).toContainText("Other will receive the full photo");
  await send.click();
  await expect(viewer.getByRole("status")).toHaveText("The door is closed.");
  expect(await page.evaluate(() => window.__questions[0].ai_task_entity_id)).toBe("ai_task.b");
  await viewer.getByRole("button", {name:"Close",exact:true}).click();
  await spaceTab(panel, "Home").click();
  await page.evaluate(() => { window.__photoControls.tasks = {}; });
  await openPhotos(panel);
  await gallery.locator(".shot").first().click();
  await expect(viewer.getByRole("link", {name:"Download"})).toBeVisible();
  await expect(viewer.getByRole("button", {name:"Ask AI", exact:true})).toHaveCount(0);
});

test("Photos resumes a check, updates saved shots and refuses to stop a replacement check", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {
      revision:"v", vacuum:"vacuum.synthetic", button:"button.snap", rooms:{r1:"Kitchen"},
      tasks:{}, allowed:true, blocked:[], seconds:900, wait:0, running:true,
      progress:{id:"one",phase:"visiting",saved:1,total:3,current:"Kitchen",next:"Hall"},
    };
  });
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const progress = actions.getByRole("progressbar", {name:"Photos saved"});
  await expect(progress).toHaveAttribute("aria-valuenow","1");
  await expect(actions.getByText("Next up · Hall")).toBeVisible();
  await expect(actions.getByRole("button", {name:"Take photo"})).toHaveCount(0);
  const reply = structuredClone(GALLERY);
  reply.albums[0].photos.unshift(shot("newest","2026-12-01T13:05:00Z"));
  await page.evaluate(data => {
    window.__photoGalleryReply = data;
    Object.assign(window.__photoControls.progress, {saved:2, current:"Hall", next:null});
  }, reply);
  await expect(progress).toHaveAttribute("aria-valuenow","2",{timeout:8000});
  await expect(panel.locator(".shot")).toHaveCount(4);
  await expect(actions.getByRole("status")).toHaveText("Hall");
  await page.evaluate(() => { window.__photoControls.progress.id = "two"; });
  await actions.getByRole("button", {name:"Stop check"}).click();
  await expect(actions.getByText(/The check changed/)).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("saved checks reopen for review and Run again never repeats AI consent", async ({page}) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("v:v1");
  await controls.getByLabel("Photos at this viewpoint").selectOption("3");
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  await controls.getByRole("textbox", {name:"Question",exact:true}).fill("Private question");
  await controls.getByRole("checkbox").check();
  await button("Save check").click();
  await controls.getByLabel("Check name").fill("Morning check");
  await button("Save").click();
  await expect(controls.getByText("Check saved on this device.")).toBeVisible();
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]}; });
  await button("Start check").click();
  await expect(button(/^Run again/)).toBeVisible();
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:tours:")).map(k => localStorage[k]));
  expect(stored).toHaveLength(1);
  expect(stored[0]).not.toMatch(/Private question|ai_task|consent|analysis/);
  await button(/^Run again/).click();
  await expect(controls.getByText("4 of 12 photos")).toBeVisible();
  await controls.locator("summary").click();
  await expect(controls.getByLabel("AI task")).toHaveValue("");
  await expect(controls.getByRole("textbox", {name:"Question",exact:true})).toHaveCount(0);
  await button("Cancel").click();
  await button(/^Saved checks/).click();
  await button(/^Morning check/).click();
  await expect(controls.getByLabel("Photos at this viewpoint")).toHaveValue("3");
  await button("Remove stop 2").click();
  await button("Update check").click();
  await button("Save").click();
  await button("Cancel").click();
  await expect(button(/^Morning check/)).not.toContainText("Back door");
  await button("Remove Morning check").click();
  await button("Remove").click();
  await expect(button(/^Morning check/)).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toHaveLength(1);
});

test("a newly private saved stop blocks Start and stays removable after reentry", async ({page}) => {
  const controls = await photoActions(page);
  const panel = page.locator("[data-test-panel]");
  const button = name => controls.getByRole("button", {name,exact:typeof name === "string"});
  await button("Photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await button("Save check").click();
  await controls.getByLabel("Check name").fill("Evening");
  await button("Save").click();
  await spaceTab(panel,"Home").click();
  await page.evaluate(() => {window.__photoControls.blocked = ["r1","r3"];});
  await openPhotos(panel);
  await button(/^Saved checks/).click();
  await button(/^Evening/).click();
  await expect(button("Start check")).toBeDisabled();
  await expect(controls.getByRole("alert")).toContainText("Remove unavailable stops");
  await button("Remove stop 1").click();
  await expect(button("Start check")).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("storage refusal preserves the draft and changing user or map hides the previous routes", async ({page}) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await button("Save check").click();
  await controls.getByLabel("Check name").fill("Device check");
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("matic:tours:")) throw new DOMException("full","QuotaExceededError");
      return write.call(this,key,value);
    };
    window.restoreStorage = () => { Storage.prototype.setItem = write; };
  });
  await button("Save").click();
  await expect(controls.getByText(/Check browser storage/)).toBeVisible();
  await expect(controls.getByLabel("Check name")).toHaveValue("Device check");
  await page.evaluate(() => window.restoreStorage());
  await button("Save").click();
  await button("Cancel").click();
  await expect(button(/^Saved checks/)).toBeVisible();
  const owner = await controls.evaluate(el => el.userKey);
  await controls.evaluate(el => {el.userKey="another-user";});
  await expect(button("Photo check")).toBeVisible();
  await expect(button(/^Saved checks/)).toHaveCount(0);
  await controls.evaluate((el, key) => { el.userKey=key; },owner);
  await expect(button(/^Saved checks/)).toBeVisible();
  await controls.evaluate(el => {el.mapKey="b".repeat(64);});
  await expect(button("Photo check")).toBeVisible();
  await expect(button(/^Saved checks/)).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

async function privacyWithoutMap(page) {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => {
    window.__photoControls = { revision: "preview", vacuum: "vacuum.synthetic", button: "button.snap",
      rooms: {}, tasks: {}, allowed: true, blocked: ["opaque-legacy-id"], seconds: 900, wait: 0, running: false };
  });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await expect(controls.getByText(/room map is unavailable/)).toBeVisible();
  await expect(controls).not.toContainText("opaque-legacy-id");
  return controls;
}

test("turning tours off without a map keeps room restrictions", async ({ page }) => {
  const controls = await privacyWithoutMap(page);
  const save = controls.getByRole("button", { name: "Save settings" });
  await expect(save).toBeDisabled();
  await controls.getByLabel("Allow photo checks").uncheck();
  await save.click();
  await expect(controls.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls)).toMatchObject({ allowed: false, blocked: ["opaque-legacy-id"], seconds: 900 });
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("replacing missing room restrictions requires explicit confirmation", async ({ page }) => {
  const controls = await privacyWithoutMap(page);
  await page.evaluate(() => Object.assign(window.__photoControls, { revision: "new", rooms: { r1: "Kitchen" } }));
  await controls.getByRole("button", { name: "Try again" }).click();
  await controls.getByLabel("Kitchen").check();
  const save = controls.getByRole("button", { name: "Save settings" });
  await expect(save).toBeDisabled();
  await controls.getByLabel(/Remove restrictions for missing rooms/).check();
  await save.click();
  await expect(controls.getByText("Photo settings saved.")).toBeVisible();
  expect(await page.evaluate(() => window.__photoControls.blocked)).toEqual(["r1"]);
});

test("a stale privacy form refreshes in place without overwriting newer restrictions", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await controls.getByLabel("Hall").check();
  await page.evaluate(() => Object.assign(window.__photoControls, { revision: "new", blocked: ["r1", "r3"] }));
  await controls.getByRole("button", { name: "Save settings" }).click();
  await expect(controls.getByText(/map or photo settings changed/)).toBeVisible();
  await expect(controls.getByLabel("Kitchen")).toBeChecked();
  await expect(controls.getByLabel("Hall")).not.toBeChecked();
  expect(await page.evaluate(() => window.__photoControls.blocked)).toEqual(["r1", "r3"]);
});

test("suggestions only draft questions and retries require an explicit send", async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  const panel = await mountPanel(page, GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", {name:"Ask AI", exact:true}).click();
  await viewer.getByRole("button", {name:"Any obstacles?"}).click();
  const field = viewer.getByRole("textbox");
  await expect(field).toHaveValue("Any obstacles?");
  await expect(field).toBeFocused();
  await field.fill("Any obstacles near the door?");
  for (const width of [1280, 390]) {
    await page.setViewportSize({width, height:844});
    await expect(panel.locator(width === 390 ? ".sheet-panel" : ".workflow").locator("matic-photo-gallery-v4")).toHaveCount(1);
    await expect(field).toHaveValue("Any obstacles near the door?");
  }
  const send = viewer.getByRole("button", {name:"Send photo and question"});
  await expect(send).toHaveAccessibleDescription(/Test task will receive the full photo/);
  expect(await page.evaluate(() => window.__questions)).toBeUndefined();
  for (const [status, message] of [[409, /Test task is unavailable/], [503, /No answer came back/]]) {
    await page.evaluate(code => {window.__questionStatus = code;}, status);
    await send.click();
    await expect(viewer.getByRole("alert")).toHaveText(message);
    await expect(field).toHaveValue("Any obstacles near the door?");
  }
  await page.evaluate(() => {window.__questionStatus = 404;});
  await send.click();
  await expect(viewer.getByRole("alert")).toHaveText("This photo is no longer available.");
  await expect(send).toHaveCount(0);
  await viewer.getByRole("button", {name:"Refresh photos"}).click();
  await expect(viewer).toHaveCount(0);
  await expect(gallery.locator(".shot")).toHaveCount(3);
  expect(await page.evaluate(() => window.__questions)).toHaveLength(3);
});

test("a missing preview keeps its space and opens the full photo on request", async ({page}) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(path => { window.__photoFailures = [path]; }, `${ROUTE}/p3?thumbnail=1`);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  const fallback = gallery.getByText("Open photo", {exact:true});
  await expect(fallback).toBeVisible();
  const sizes = await gallery.locator(".preview").evaluateAll(items => items.map(item => item.clientHeight));
  expect(sizes[0]).toBeGreaterThan(0);
  expect(sizes[0]).toBe(sizes[1]);
  expect(await photoReads(page)).not.toContain(`${ROUTE}/p3`);
  await fallback.click();
  await expect(gallery.getByRole("dialog").getByRole("img")).toHaveAccessibleName(/^Hall · /);
});

test("one check across local midnight stays one album named by its start", async ({page}) => {
  const panel = await mountPanel(page, {map:null, viewpoints:[], albums:[{album:"tour-3", photos:[
    shot("a", "2026-11-19T08:01:00Z"), shot("b", "2026-11-19T07:59:00Z"),
  ]}]});
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.evaluate(el => { el.dates = { language:"en-US", timeZone:"America/Los_Angeles" }; });
  await expect(gallery.locator(".album-heading")).toHaveText(["Photo check Nov 18, 2026, 11:59 PM · 2 photos"]);
  await expect(gallery.locator(".caption time")).toHaveText(["12:01 AM","11:59 PM"]);
  await gallery.evaluate(el => { el.dates = { language:"en-US", timeZone:"UTC" }; });
  await expect(gallery.locator(".album-heading")).toHaveCount(1);
  await expect(gallery.locator(".caption time")).toHaveText(["8:01 AM","7:59 AM"]);
});

for (const narrow of [false, true]) {
  test(`Photos and Activity leave the map visible${narrow ? " @mobile" : ""}`, async ({ page }, info) => {
    await page.setViewportSize(narrow ? { width: 390, height: 844 } : { width: 1030, height: 840 });
    const panel = await mountPanel(page, GALLERY);
    for (const tab of ["Photos", "Activity"]) {
      await spaceTab(panel, tab).click();
      await expect(panel.getByRole("heading", { level: 2, name: tab, exact: true })).toBeVisible();
      await expect(panel.locator("matic-map-canvas-v4")).toBeVisible();
      if (narrow) await expect(panel.locator(".mobile-sheet")).toHaveAttribute("data-detent", "half");
      if (tab === "Activity") {
        await expect(panel.getByRole("combobox", { name: "Filter by type" })).toHaveValue("all");
        await expect(panel.locator(".scope-filters")).toBeVisible();
        await page.screenshot({ path: info.outputPath("activity-layout.png"), animations: "disabled", scale: "css" });
      }
    }
  });
}
