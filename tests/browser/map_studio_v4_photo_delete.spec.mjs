// Deleting a photo from the viewer (photo_delete_view.py): asked first, then
// gone only once the robot confirmed it.
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";
import { openPhotos } from "./map_studio_v4_space_nav.mjs";

const ROUTE = "/api/matic_robot/photo/synthetic-entry";
const shot = (id, hour) => ({
  photo_id: id, captured_at: `2026-11-19T${hour}:00:00+00:00`, source: "home_assistant", starred: false, area: "Hall", pose: null,
  url: `${ROUTE}/${id}`, preview_url: `${ROUTE}/preview/${id}`,
});

const mount = async (page) => {
  const photoGallery = { map: null, viewpoints: [], routes: [], albums: [{ album: "manual", photos: [shot("new", 18), shot("mid", 12), shot("old", 10)] }] };
  const { panelTag } = await installPanelFixture(page, { photoGallery });
  await page.evaluate(async (tag) => {
    document.body.append(window.__panelFixture.createPanel());
    await customElements.whenDefined(tag);
  }, panelTag);
  const panel = page.locator(panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot img")).toHaveCount(3);
  return gallery;
};
const deletes = (page) => page.evaluate(() => window.__photoDeletes ?? []);
const open = async (gallery, index) => {
  await gallery.locator(".shot").nth(index).click();
  const viewer = gallery.getByRole("dialog");
  return { viewer, trash: viewer.getByRole("button", { name: "Delete photo" }), question: viewer.getByRole("group", { name: "Delete photo?" }) };
};

test("deleting asks first, and Keep photo or Escape deletes nothing @mobile", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 1);
  await trash.click();
  await expect(question).toContainText("so the Matic app loses it too");
  await expect(question).toContainText("It can't be undone.");
  const keep = question.getByRole("button", { name: "Keep photo" });
  await expect(keep).toBeFocused();
  // The arrow keys can't change which photo the question is about.
  await page.keyboard.press("ArrowRight");
  await keep.click();
  await expect(question).toHaveCount(0);
  await expect(trash).toBeFocused();
  await trash.click();
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(viewer).toBeVisible();
  expect(await deletes(page)).toEqual([]);
});

test("a deleted photo leaves the grid and the next one opens; the last one closes the viewer", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 1);
  const remove = question.getByRole("button", { name: "Delete", exact: true });
  for (const [id, left] of [["mid", 2], ["old", 1]]) {
    await trash.click();
    await remove.click();
    await expect(gallery.locator(".shot")).toHaveCount(left);
    await expect(question).toHaveCount(0);
    expect((await deletes(page)).at(-1)).toBe(id);
  }
  // Home Assistant not knowing the robot or photo says nothing about the robot's copy.
  await page.evaluate(() => { window.__photoDeleteStatus = 404; });
  await trash.click();
  await remove.click();
  await expect(question.getByRole("alert")).toBeVisible();
  await page.evaluate(() => { window.__photoDeleteStatus = 204; });
  await remove.click();
  await expect(viewer).toHaveCount(0);
  await expect(gallery.getByText("No photos yet.")).toBeVisible();
  // Focus stays in the gallery, not on the tile that went with its photo.
  await expect.poll(() => gallery.evaluate((element) => element.shadowRoot.activeElement?.className)).toBe("empty-library");
  expect(await deletes(page)).toEqual(["mid", "old", "new", "new"]);
});

test("a deletion the robot doesn't confirm keeps the photo and can be tried again", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 0);
  await page.evaluate(() => {
    window.__photoDeleteStatus = 409;
    window.__photoDeleteHold = new Promise((resolve) => { window.__finishDelete = resolve; });
  });
  await trash.click();
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  const busy = question.getByRole("button", { name: "Deleting…" });
  await expect(busy).toHaveAttribute("aria-disabled", "true");
  await busy.click({ force: true });
  await page.keyboard.press("Escape");
  await expect(question).toBeVisible();
  await page.evaluate(() => window.__finishDelete());
  await expect(question.getByRole("alert")).toHaveText("Home Assistant can't confirm the photo was deleted, so it stays here. Check that the robot is online, then try again.");
  expect(await deletes(page)).toEqual(["new"]);
  await expect(gallery.locator(".shot")).toHaveCount(3);
  await page.evaluate(() => { window.__photoDeleteStatus = 204; });
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(gallery.locator(".shot")).toHaveCount(2);
  await expect(viewer).toBeVisible();
});

test("a confirmed robot deletion with failed local cleanup has its own message", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 0);
  await page.evaluate(() => { window.__photoDeleteStatus = 503; });
  await trash.click();
  const remove = question.getByRole("button", { name: "Delete", exact: true });
  await remove.click();
  const cleanup = viewer.getByRole("group", { name: "Photo", exact: true });
  await expect(cleanup.getByRole("alert")).toHaveText("The robot deleted the photo. Home Assistant will retry local cleanup. Check local storage.");
  await expect(cleanup).toHaveAccessibleDescription("The robot deleted the photo. Home Assistant will retry local cleanup. Check local storage.");
  await expect(gallery.locator(".shot")).toHaveCount(3);
  await expect(cleanup.getByRole("button", { name: "Keep photo" })).toHaveCount(0);
  await expect(cleanup.getByRole("button", { name: "Close" })).toBeVisible();
  await expect(cleanup.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.evaluate(() => { window.__photoDeleteStatus = 409; });
  await cleanup.getByRole("button", { name: "Try again" }).click();
  await expect(cleanup.getByRole("alert")).toHaveText("The robot deleted the photo. Home Assistant will retry local cleanup. Check local storage.");
  await page.evaluate(() => { window.__photoDeleteStatus = 204; });
  await cleanup.getByRole("button", { name: "Try again" }).click();
  await expect(gallery.locator(".shot")).toHaveCount(2);
  expect(await deletes(page)).toEqual(["new", "new", "new"]);
});

test("a held cleanup retry and network failure retain confirmed deletion", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 0);
  await page.evaluate(() => { window.__photoDeleteStatus = 503; });
  await trash.click();
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  const cleanup = viewer.getByRole("group", { name: "Photo", exact: true });
  await expect(cleanup.getByRole("alert")).toContainText("The robot deleted the photo.");
  await page.evaluate(() => {
    window.__photoDeleteNetworkError = true;
    window.__photoDeleteHold = new Promise((resolve) => { window.__finishDelete = resolve; });
  });
  await cleanup.getByRole("button", { name: "Try again" }).click();
  await expect(cleanup).toBeVisible();
  await expect(cleanup.getByRole("button", { name: "Keep photo" })).toHaveCount(0);
  await expect(cleanup).toHaveAccessibleDescription(/The robot deleted the photo/u);
  await expect(cleanup.getByRole("button", { name: "Deleting…" })).toHaveAttribute("aria-disabled", "true");
  await cleanup.getByRole("button", { name: "Deleting…" }).click({ force: true });
  expect(await deletes(page)).toEqual(["new", "new"]);
  await page.evaluate(() => window.__finishDelete());
  await expect(cleanup.getByRole("alert")).toContainText("The robot deleted the photo.");
  await cleanup.getByRole("button", { name: "Close" }).click();
  await trash.click();
  await expect(cleanup.getByRole("alert")).toContainText("The robot deleted the photo.");
});

test("a late confirmed deletion stays known across viewer closure and photo switches", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 0);
  await page.evaluate(() => {
    window.__photoDeleteStatus = 503;
    window.__photoDeleteHold = new Promise((resolve) => { window.__finishDelete = resolve; });
  });
  await trash.click();
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  await viewer.getByRole("button", { name: "Close" }).click();
  await gallery.locator(".shot").nth(1).click();
  await page.evaluate(() => window.__finishDelete());
  await viewer.getByRole("button", { name: "Delete photo" }).click();
  await expect(viewer.getByRole("group", { name: "Delete photo?" })).toBeVisible();
  await page.evaluate(() => { window.__photoDeleteStatus = 409; });
  await viewer.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(viewer.getByRole("alert")).toContainText("can't confirm");
  await viewer.getByRole("button", { name: "Close" }).click();
  await gallery.locator(".shot").first().click();
  await viewer.getByRole("button", { name: "Delete photo" }).click();
  const cleanup = viewer.getByRole("group", { name: "Photo", exact: true });
  await expect(cleanup.getByRole("alert")).toContainText("The robot deleted the photo.");
  await page.evaluate(() => { window.__photoDeleteStatus = 204; });
  await cleanup.getByRole("button", { name: "Try again" }).click();
  await expect(gallery.locator(".shot")).toHaveCount(2);
  expect(await deletes(page)).toEqual(["new", "mid", "new"]);
});

for (const [status, left] of [[409, 3], [503, 3], [204, 2]]) {
  test(`a deletion answered ${status} after the viewer closed leaves the photo opened since alone`, async ({ page }) => {
    const gallery = await mount(page);
    const { viewer, trash, question } = await open(gallery, 0);
    await page.evaluate((reply) => {
      window.__photoDeleteStatus = reply;
      window.__photoDeleteHold = new Promise((resolve) => { window.__finishDelete = resolve; });
    }, status);
    await trash.click();
    await question.getByRole("button", { name: "Delete", exact: true }).click();
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(viewer).toHaveCount(0);
    await gallery.locator(".shot").nth(1).click();
    const caption = await viewer.getAttribute("aria-label");
    await page.evaluate(() => window.__finishDelete());
    await expect(gallery.locator(".shot")).toHaveCount(left);
    await page.waitForTimeout(100);
    await expect(question).toHaveCount(0);
    await expect(viewer).toHaveAttribute("aria-label", caption);
    expect(await deletes(page)).toEqual(["new"]);
  });
}

for (const [status, left] of [[409, 2], [204, 1]]) {
  test(`a deletion answered ${status} after Activity's viewer closed still finishes`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "runs" });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const runs = state.resources.runs;
      const run = { ...runs.value.runs[0], startedAt: "2026-12-01T09:05:00Z", endedAt: "2026-12-01T09:25:00Z" };
      element.replaceWorkspaceState({ ...state, trail: null, resources: { ...state.resources, runs: { ...runs, value: { ...runs.value, runs: [run] } } } });
    });
    await gallery.locator('[data-run="run-3"]').click();
    const photos = gallery.getByRole("region", { name: "Photos from the same time" }).locator(".run-photo");
    await expect(photos).toHaveCount(2);
    await gallery.locator("matic-run-history-v4").evaluate((history, reply) => {
      history.backend.photoChange = (path, init, signal) => new Promise((resolve, reject) => {
        window.__deletion = { path, method: init.method, stopped: () => signal?.aborted ?? false,
          finish: () => reply === 204 ? resolve(null) : reject(new Error("unconfirmed")) };
      });
    }, status);
    await photos.first().click();
    const viewer = gallery.getByRole("dialog");
    await viewer.getByRole("button", { name: "Delete photo" }).click();
    await viewer.getByRole("button", { name: "Delete", exact: true }).click();
    await viewer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(viewer).toHaveCount(0);
    expect(await page.evaluate(() => [window.__deletion.method, window.__deletion.stopped()])).toEqual(["DELETE", false]);
    await page.evaluate(() => window.__deletion.finish());
    await page.waitForTimeout(100);
    await expect(photos).toHaveCount(left);
  });
}

test("a photo opened again while it is deleted gives way to the next one", async ({ page }) => {
  const gallery = await mount(page);
  const { viewer, trash, question } = await open(gallery, 0);
  await page.evaluate(() => { window.__photoDeleteHold = new Promise((resolve) => { window.__finishDelete = resolve; }); });
  await trash.click();
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  await viewer.getByRole("button", { name: "Close" }).click();
  await gallery.locator(".shot").first().click();
  const caption = await viewer.getAttribute("aria-label");
  await page.evaluate(() => window.__finishDelete());
  await expect(gallery.locator(".shot")).toHaveCount(2);
  await expect(viewer).toBeVisible();
  await expect(viewer).not.toHaveAttribute("aria-label", caption);
});
