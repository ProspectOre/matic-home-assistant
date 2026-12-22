import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openPhotos } from "./map_studio_v4_space_nav.mjs";

// The photo viewer's tools: Star keeps a photo past the library's limits,
// Download saves the full photo, and Compare with earlier puts the newest
// earlier photo of the same view beside the open one.

const ROUTE = "/api/matic_robot/photo/synthetic-entry";
const AT_DOOR = { x: 1, y: 2, heading: 0.5, mission_id: 7 };
const shot = (id, capturedAt, { area = "Hall", pose = AT_DOOR, starred = false } = {}) => ({
  photo_id: id, captured_at: capturedAt, source: "home_assistant", starred, area, pose,
  url: `${ROUTE}/${id}`, preview_url: `${ROUTE}/preview/${id}`,
});
const GALLERY = {
  map: null,
  viewpoints: [],
  routes: [],
  albums: [{ album: "manual", photos: [
    shot("now", "2026-11-19T18:00:00+00:00"),
    // 0.3 m away and 20° turned: the same view.
    shot("near", "2026-11-19T12:00:00+00:00", { pose: { ...AT_DOOR, x: 1.3, heading: 0.85 } }),
    // Same spot, facing the other way.
    shot("turned", "2026-11-19T11:00:00+00:00", { pose: { ...AT_DOOR, heading: 2.5 } }),
    shot("before", "2026-11-18T09:00:00+00:00", { starred: true }),
    // Two photos without a pose compare by area.
    shot("den-new", "2026-11-17T09:00:00+00:00", { area: "Den", pose: null }),
    shot("den-old", "2026-11-16T09:00:00+00:00", { area: "Den", pose: null }),
  ] }],
};

const mount = async (page, photoGallery = GALLERY) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery });
  await page.evaluate(async (tag) => {
    const panel = window.__panelFixture.createPanel();
    document.body.append(panel);
    await customElements.whenDefined(tag);
  }, panelTag);
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot img")).toHaveCount(photoGallery.albums[0].photos.length);
  return gallery;
};
const open = async (gallery, index) => {
  await gallery.locator(".shot").nth(index).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer.getByRole("img")).toHaveCount(1);
  return viewer;
};
const stars = (page) => page.evaluate(() => window.__photoStars ?? []);
const sizeViewer = async (page, gallery, viewport, safe, fontSize) => {
  await page.setViewportSize(viewport);
  await gallery.evaluate((element, { safe, fontSize }) => {
    document.documentElement.style.fontSize = `${fontSize}px`;
    for (const [edge, inset] of Object.entries(safe)) element.style.setProperty(`--safe-area-inset-${edge}`, `${inset}px`);
  }, { safe, fontSize });
};

test("Star marks a photo to keep, on the viewer and its tile, and says when the limit is reached", async ({ page }) => {
  const gallery = await mount(page);
  await expect(gallery.locator(".shot").nth(3)).toHaveAccessibleName(/, starred$/);
  await expect(gallery.locator(".shot").nth(0)).not.toHaveAccessibleName(/starred/);

  const viewer = await open(gallery, 0);
  const star = viewer.getByRole("button", { name: "Star" });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  expect(await stars(page)).toEqual([{ method: "PUT", path: "/api/matic_robot/photo_gallery/synthetic-entry/photos/now/star", body: { starred: true } }]);
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");

  await page.evaluate(() => { window.__photoStarReply = { status: 409, body: { error: "star_limit" } }; });
  await star.click();
  await expect(viewer.getByRole("alert")).toHaveText("100 photos are starred. Unstar one to star this one.");
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => { window.__photoStarReply = { status: 500 }; });
  await star.click();
  await expect(viewer.getByRole("alert")).toHaveText("Couldn't change the star. Try again.");
  // The next photo starts without the last one's message.
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer.getByRole("alert")).toHaveCount(0);

  await page.evaluate(() => { window.__photoStarReply = undefined; });
  await viewer.getByRole("button", { name: "Star" }).click();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(gallery.locator(".shot").nth(1)).toHaveAccessibleName(/, starred$/);
});

test("Download saves the full photo under its capture time", async ({ page }) => {
  const gallery = await mount(page);
  const viewer = await open(gallery, 0);
  const download = viewer.getByRole("link", { name: "Download" });
  await expect(download).toHaveAttribute("download", "matic-photo-2026-11-19T18-00-00.webp");
  await expect(download).toHaveAttribute("href", /^blob:/);
  const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
  expect(file.suggestedFilename()).toBe("matic-photo-2026-11-19T18-00-00.webp");
});

test("Compare with earlier shows the newest earlier photo of the same view beside the open one", async ({ page }) => {
  const gallery = await mount(page);
  const viewer = await open(gallery, 0);
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  // The turned photo shares the spot but not the view, so "near" is chosen.
  await expect(viewer.getByRole("img")).toHaveCount(2);
  await expect(viewer.locator("figcaption")).toHaveText([/^Earlier.*Nov 19/, /^Selected.*Nov 19/]);
  const reads = await page.evaluate(() => window.__photoReads);
  expect(reads).toContain(`${ROUTE}/near`);
  expect(reads).not.toContain(`${ROUTE}/turned`);
  await viewer.getByRole("button", { name: "Show one photo" }).click();
  await expect(viewer.getByRole("img")).toHaveCount(1);

  // Stepping on ends the comparison.
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer.getByRole("img")).toHaveCount(1);
  // "near" has "before" at the same view; "turned" has nothing like it earlier.
  await expect(viewer.getByRole("button", { name: "Compare with earlier" })).toBeVisible();
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer.getByRole("button", { name: "Compare with earlier" })).toHaveCount(0);
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer.getByRole("button", { name: "Compare with earlier" })).toHaveCount(0);
  // Without a pose, photos of the same area compare.
  await viewer.getByRole("button", { name: "Older" }).click();
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figcaption")).toHaveText([/^Earlier.*Nov 16/, /^Selected.*Nov 17/]);
});

for (const { orientation, viewport, safe, fontSize } of [
  { orientation: "portrait", viewport: { width: 393, height: 852 }, safe: { top: 62, right: 0, bottom: 34, left: 0 }, fontSize: 14 },
  { orientation: "short landscape", viewport: { width: 852, height: 320 }, safe: { top: 0, right: 62, bottom: 21, left: 62 }, fontSize: 18 },
]) {
  test(`the photo viewer keeps its controls inside the phone safe area in ${orientation} @mobile`, async ({ page }) => {
    const gallery = await mount(page);
    const viewer = await open(gallery, 0);
    await sizeViewer(page, gallery, viewport, safe, fontSize);

    const expectControlsInSafeArea = async (compareLabel) => {
      const controls = ["Close", "Star", compareLabel, "Newer", "Older"].map((name) => viewer.getByRole("button", { name }));
      controls.push(viewer.getByRole("link", { name: "Download" }));
      for (const control of controls) {
        const box = await control.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(safe.left);
        expect(box.y).toBeGreaterThanOrEqual(safe.top);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - safe.right);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - safe.bottom);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    };
    await expectControlsInSafeArea("Compare with earlier");
    await viewer.getByRole("button", { name: "Compare with earlier" }).click();
    await expect(viewer.getByRole("img")).toHaveCount(2);
    const [first, second] = await viewer.locator("figure").evaluateAll(
      (figures) => figures.map((figure) => figure.getBoundingClientRect().toJSON()),
    );
    if (orientation === "portrait") expect(second.top).toBeGreaterThanOrEqual(first.bottom - 1);
    else expect(second.left).toBeGreaterThanOrEqual(first.right - 1);
    await expectControlsInSafeArea("Show one photo");
    await page.screenshot({ path: test.info().outputPath("compare-mobile.png") });
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(viewer).toHaveCount(0);
  });
}

test("photo actions and navigation can scroll into the safe area at large text sizes @mobile", async ({ page }) => {
  const gallery = await mount(page);
  const viewer = await open(gallery, 0);
  const viewport = { width: 320, height: 260 };
  const safe = { top: 44, right: 12, bottom: 34, left: 12 };
  await sizeViewer(page, gallery, viewport, safe, 28);
  const older = viewer.getByRole("button", { name: "Older" });
  await expect(older).not.toBeInViewport();

  for (const control of [viewer.getByRole("link", { name: "Download" }), older]) {
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(safe.left);
    expect(box.y).toBeGreaterThanOrEqual(safe.top);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - safe.right);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - safe.bottom);
  }
  await expect.poll(() => viewer.evaluate((dialog) => dialog.scrollTop)).toBeGreaterThan(0);
  await older.click();
  await expect(viewer.getByRole("button", { name: "Newer" })).toHaveAttribute("aria-disabled", "false");
  await expect(viewer.locator(".media")).toBeFocused();
  await expect(viewer.getByRole("img")).toBeInViewport({ ratio: 0.95 });
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toHaveCount(0);
});

for (const failed of ["near", "now"]) {
  test(`Compare recovers just the failed ${failed} photo without dropping the other`, async ({ page }) => {
    const gallery = await mount(page);
    await page.evaluate(path => { window.__photoFailures = [path]; }, `${ROUTE}/${failed}`);
    await gallery.locator(".shot").first().click();
    const viewer = gallery.getByRole("dialog");
    await viewer.getByRole("button", { name: "Compare with earlier" }).click();
    await expect(viewer.getByRole("alert")).toHaveText("Couldn't load this photo.");
    await expect(viewer.getByRole("img")).toHaveCount(1);
    const retained = await viewer.getByRole("img").getAttribute("src");
    await page.evaluate(() => { window.__photoFailures = []; });
    await viewer.getByRole("button", { name: "Try again" }).click();
    await expect(viewer.getByRole("img")).toHaveCount(2);
    await expect(viewer.getByRole("alert")).toHaveCount(0);
    expect(await viewer.getByRole("img").evaluateAll(images => images.map(image => image.src))).toContain(retained);
  });
}

test("Compare skips photos taken at the same instant or on another floor with the same room name", async ({ page }) => {
  const gallery = await mount(page, { ...GALLERY, albums: [{ album:"manual", photos:[
    shot("a", "2026-11-19T18:00:00Z"),
    shot("b", "2026-11-19T18:00:00Z"),
    shot("other", "2026-11-19T17:00:00Z", { pose: { ...AT_DOOR, mission_id:8 } }),
    shot("earlier", "2026-11-18T18:00:00Z"),
  ] }] });
  const viewer = await open(gallery, 0);
  await viewer.getByRole("button", { name:"Compare with earlier" }).click();
  await expect(viewer.getByRole("img")).toHaveCount(2);
  await expect(viewer.locator("figcaption").first()).toContainText("Nov 18");
  expect(await page.evaluate(() => window.__photoReads)).not.toContain(ROUTE + "/other");
});

test("the viewer stays in the selected room and ignores vertical drags", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gallery = await mount(page);
  await gallery.getByLabel("Room or viewpoint").selectOption("Den");
  const viewer = await open(gallery, 0);
  await expect(viewer.locator(".position")).toHaveText("1 of 2");
  await page.mouse.move(250, 260);
  await page.mouse.down();
  await page.mouse.move(160, 540, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.locator(".position")).toHaveText("1 of 2");
  await page.keyboard.press("ArrowRight");
  await expect(viewer.locator(".position")).toHaveText("2 of 2");
  await expect(viewer).toHaveAccessibleName(/^Den/);
});

test("unstar in a filtered viewer keeps the photo open and skips unstarred comparisons", async ({ page }) => {
  const data = structuredClone(GALLERY);
  data.albums[0].photos[0].starred = true;
  const gallery = await mount(page, data);
  await gallery.getByRole("button", { name: "Starred only" }).click();
  const viewer = await open(gallery, 0);
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figcaption").first()).toContainText("Nov 18");
  await viewer.getByRole("button", { name: "Show one photo" }).click();
  await viewer.getByRole("button", { name: "Star", exact: true }).click();
  await expect(viewer.getByRole("button", { name: "Star", exact: true })).toHaveAttribute("aria-pressed", "false");
  await viewer.getByRole("button", { name: "Older" }).click();
  await expect(viewer).toHaveAccessibleName(/Nov 18/);
  await expect(viewer.getByRole("button", { name: "Newer" })).toHaveAttribute("aria-disabled", "true");
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(gallery.locator(".shot")).toHaveCount(1);
});
