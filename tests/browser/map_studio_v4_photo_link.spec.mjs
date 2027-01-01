import { expect, test } from "@playwright/test";

import { beginUnsavedDrawing, catalogEntry, installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas, openPhotos, robotPicker, spaceTab } from "./map_studio_v4_space_nav.mjs";

// A photo check's notification opens /matic-map?entry=<entry id>&photo=<id>:
// Matic Map opens Photos with that photo in the viewer, then drops the link
// from the address so Back or a reload doesn't open it again.

const ROUTE = "/api/matic_robot/photo/synthetic-entry";
const shot = (index) => ({
  photo_id: `q${index}`, captured_at: new Date(Date.UTC(2026, 10, 19, 12, 0) - index * 60_000).toISOString(),
  source: "home_assistant", starred: false, area: index === 65 ? "Hall" : "Kitchen", pose: null,
  url: `${ROUTE}/q${index}`, preview_url: `${ROUTE}/preview/q${index}`,
});
// More than one page of 60, so the linked photo starts off the grid.
const GALLERY = { map: null, viewpoints: [], routes: [], albums: [{ album: "manual", photos: Array.from({ length: 70 }, (_, index) => shot(index)) }] };

const mount = async (page, link) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery: GALLERY });
  await page.evaluate(async ({ tag, link }) => {
    if (link) history.replaceState(null, "", `/matic-map?${link}`);
    document.body.append(window.__panelFixture.createPanel());
    await customElements.whenDefined(tag);
  }, { tag: panelTag, link });
  return page.locator(panelTag);
};
const address = (page) => page.evaluate(() => `${location.pathname}${location.search}`);

test("a link opens Photos at its photo, with its tile shown, and leaves the address", async ({ page }) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=q65");
  const gallery = panel.locator("matic-photo-gallery-v4");
  const viewer = gallery.getByRole("dialog");

  await expect(viewer.getByRole("img")).toHaveAccessibleName(/^Hall · /);
  expect(await address(page)).toBe("/matic-map");
  await expect(gallery.locator(".shot")).toHaveCount(70);
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(gallery.locator(".shot").nth(65)).toBeFocused();
});

test("a link to a photo that is gone says so and shows the rest", async ({ page }) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=pruned");
  const gallery = panel.locator("matic-photo-gallery-v4");

  await expect(gallery.getByRole("status")).toHaveText("This photo is no longer available.");
  await expect(gallery.locator(".shot")).toHaveCount(60);
  await expect(gallery.getByRole("dialog")).toHaveCount(0);
  expect(await address(page)).toBe("/matic-map");
  // Opening a photo clears the message.
  await gallery.locator(".shot").first().click();
  await expect(gallery.getByText("This photo is no longer available.")).toHaveCount(0);
});

test("a link that arrives while Photos is open opens its photo", async ({ page }) => {
  const panel = await mount(page, null);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot")).toHaveCount(60);

  // Home Assistant's navigate pushes the address, then announces it.
  await page.evaluate(() => {
    history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=q65");
    window.dispatchEvent(new Event("location-changed"));
  });

  await expect(gallery.getByRole("dialog").getByRole("img")).toHaveCount(1);
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Hall · /);
  expect(await address(page)).toBe("/matic-map");
});

test("a link to a photo taken since Photos opened reads the photos again", async ({ page }) => {
  const panel = await mount(page, null);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot")).toHaveCount(60);

  const taken = { ...shot(0), photo_id: "new", captured_at: "2026-11-19T13:00:00.000Z", area: "Porch",
    url: `${ROUTE}/new`, preview_url: `${ROUTE}/preview/new` };
  await page.evaluate((gallery) => {
    window.__photoGalleryReply = gallery;
    history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=new");
    window.dispatchEvent(new Event("location-changed"));
  }, { ...GALLERY, albums: [{ album: "manual", photos: [taken, ...GALLERY.albums[0].photos] }] });

  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Porch · /);
  await expect(gallery.locator(".link-notice")).toHaveCount(0);
  expect(await address(page)).toBe("/matic-map");
});

test("the same notification opens Photos again after it was closed", async ({ page }) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=q65");
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Hall · /);
  await gallery.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await spaceTab(panel, "Home").click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");

  // Home Assistant navigates the open panel and hands it a new route.
  await panel.evaluate((element) => {
    history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=q65");
    window.dispatchEvent(new Event("location-changed"));
    element.route = { prefix: "/matic-map", path: "" };
  });

  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Hall · /);
  expect(await address(page)).toBe("/matic-map");
});

test("a link to a robot that is gone is dropped without opening Photos", async ({ page }) => {
  const panel = await mount(page, "entry=removed-entry&photo=q1");

  await expect.poll(() => address(page)).toBe("/matic-map");
  expect(await panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  await expect(panel.locator("matic-photo-gallery-v4")).toHaveCount(0);
  await expect(panel.getByText(/Its robot is no longer connected/).first()).toBeVisible();
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
});

test("@safety a photo target can be gone while another map is still verifying", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    initialCatalogEntries: [{ ...catalogEntry(), map_session_verified: false }],
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  const snapshot = () => panel.evaluate(el => el.getWorkspaceSnapshot());
  await expect.poll(async () => [(await snapshot()).coherence, (await snapshot()).resources.catalog.status]).toEqual(["verifying", "ready"]);
  await page.evaluate(() => {
    history.pushState(null, "", "/matic-map?entry=removed-entry&photo=q1");
    window.dispatchEvent(new Event("location-changed"));
  });
  await expect(panel.getByText(/Its robot is no longer connected/).first()).toBeVisible();
  await expect(panel.locator("dialog:modal")).toHaveCount(0);
  expect(await address(page)).toBe("/matic-map");
  expect((await snapshot()).selection.entryId).toBe("synthetic-entry");
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
});

for (const last of [false, true]) {
  test(`@safety a removed robot link releases the panel when Core is running (last: ${last})`, async ({ page }) => {
    const { panelTag } = await installPanelFixture(page);
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    const panel = page.locator(panelTag);
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.catalog.status)).toBe("ready");
    await panel.evaluate((el, last) => {
      el.hass = {
        ...el.hass, config: { state: "RUNNING" },
        states: last ? {} : el.hass.states,
        entities: last ? {} : { "vacuum.unrelated": { platform: "matic_robot" } },
      };
    }, last);
    await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(last ? 0 : 1);
    await page.evaluate(entry => {
      history.pushState(null, "", "/matic-map?entry=" + entry + "&photo=q1");
      window.dispatchEvent(new Event("location-changed"));
    }, last ? "synthetic-entry" : "removed-entry");
    await expect.poll(() => address(page)).toBe("/matic-map");
    await expect(panel.locator("dialog:modal")).toHaveCount(0);
    expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("a missing alert can be dismissed without losing the gallery or other URL parameters", async ({page}) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=expired&view=normal");
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.getByRole("button", {name:"Dismiss message"}).click();
  await expect(gallery.getByLabel("Room or spot")).toBeFocused();
  await expect(gallery.locator(".link-notice")).toHaveCount(0);
  expect(await address(page)).toBe("/matic-map?view=normal");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a second notification replaces an open photo without running a check", async ({page}) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=q65");
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await page.evaluate(() => window.__photoReads[0])).toBe(`${ROUTE}/q65`);
  await page.evaluate(() => {
    history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=q0");
    window.dispatchEvent(new Event("location-changed"));
  });
  await expect(gallery.getByRole("dialog").getByRole("img")).toHaveAccessibleName(/^Kitchen/);
  await gallery.getByRole("button", {name:"Close",exact:true}).click();
  await expect(gallery.locator(".shot").first()).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

const withSecondRobot = async (page, moduleSource = "typescript") => {
  const first = catalogEntry();
  const other = {...first, entry_id:"synthetic-entry-b", map_session_key:"b".repeat(64)};
  for (const key of Object.keys(other)) if (key.endsWith("_url") && other[key]) other[key] += "-b";
  const fixture = await installPanelFixture(page, {
    moduleSource, photoGallery:GALLERY, initialCatalogEntries:[first, other],
    initialRobotStates:{
      "vacuum.synthetic":{state:"idle", attributes:{matic_entry_id:first.entry_id}},
      "vacuum.synthetic_b":{state:"docked", attributes:{matic_entry_id:other.entry_id}},
    },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await (await robotPicker(page)).selectOption(other.entry_id);
  const current = () => panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry?.entryId);
  await expect.poll(current).toBe(other.entry_id);
  return { panel, current, first, other, fixture };
};

const notify = (panel) => panel.evaluate(el => {
  history.pushState(null, "", "/matic-map?entry=synthetic-entry&photo=q65");
  window.dispatchEvent(new Event("location-changed"));
  el.route = {prefix:"/matic-map", path:""};
});

const hideFirst = async (panel, registered = true) => {
  await panel.evaluate((el, registered) => {
    const { states } = el.hass;
    window.__restoreFirst = () => { el.hass = { ...el.hass, states }; };
    el.hass = { ...el.hass, entities: registered ? { "vacuum.synthetic": { platform: "matic_robot" } } : {},
      states: { "vacuum.synthetic_b": states["vacuum.synthetic_b"] } };
  }, registered);
  await expect.poll(() => panel.evaluate(el => {
    const { robots, host } = el.getWorkspaceSnapshot();
    return !host.connected || robots.length === 1;
  })).toBe(true);
};

test("@safety a notification can leave a reloading robot for a ready robot", async ({ page }) => {
  const { panel, first, current } = await withSecondRobot(page);
  await panel.evaluate(el => {
    el.hass = { ...el.hass, entities: { "vacuum.synthetic_b": { platform: "matic_robot" } },
      states: { ...el.hass.states, "vacuum.synthetic_b": { state: "unavailable", attributes: {} } } };
    el.remove();
    document.body.append(el);
  });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().host.connected)).toBe(false);
  await notify(panel);
  await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await current()).toBe(first.entry_id);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a notification for the reloading robot waits without reading its cached gallery", async ({ page }) => {
  const { panel } = await withSecondRobot(page);
  await (await robotPicker(page)).selectOption("synthetic-entry");
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry?.entryId)).toBe("synthetic-entry");
  await hideFirst(panel);
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().host.connected)).toBe(false);
  await notify(panel);
  await expect(panel.getByRole("status").filter({ hasText: "Waiting for the robot" })).toBeVisible();
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
  await page.evaluate(() => window.__restoreFirst());
  await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety Back abandons a notification while its robot is loading", async ({ page }) => {
  const { panel, current, other } = await withSecondRobot(page);
  await hideFirst(panel);
  await notify(panel);
  const waiting = panel.getByRole("status").filter({ hasText: "Waiting for the robot" });
  await expect(waiting).toBeVisible();
  await page.evaluate(() => history.back());
  await expect.poll(() => address(page)).not.toContain("photo=");
  await expect(waiting).toHaveCount(0);
  await page.evaluate(() => window.__restoreFirst());
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().robots.length)).toBe(2);
  expect(await current()).toBe(other.entry_id);
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
});

test("@safety Back abandons a notification while the selected map is loading", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery: GALLERY });
  await page.evaluate(() => {
    window.__panelFixture.deferNextCatalog();
    document.body.append(window.__panelFixture.createPanel());
  });
  const panel = page.locator(panelTag);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  await notify(panel);
  const waiting = panel.getByRole("status").filter({ hasText: "Waiting for the robot" });
  await expect(waiting).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(waiting).toHaveCount(0);
  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.locator("matic-photo-gallery-v4")).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
});

test("@safety Back cancels a notification that the open gallery is still reading", async ({ page }) => {
  const panel = await mount(page, null);
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await panel.evaluate(el => {
    const fetch = el.hass.fetchWithAuth.bind(el.hass);
    el.hass = { ...el.hass, fetchWithAuth: async (path, ...args) => {
      if (path.endsWith("/photo_gallery/synthetic-entry")) await new Promise(resolve => { window.releaseGallery = resolve; });
      return fetch(path, ...args);
    } };
  });
  await openPhotos(panel);
  await expect.poll(() => page.evaluate(() => !!window.releaseGallery)).toBe(true);
  await notify(panel);
  const pending = () => panel.evaluate(el => el.getWorkspaceSnapshot().linkedPhoto?.photoId ?? null);
  await expect.poll(pending).toBe("q65");
  await page.evaluate(() => history.back());
  await expect.poll(pending).toBeNull();
  await page.evaluate(() => window.releaseGallery());
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".shot").first()).toBeVisible();
  await expect(gallery.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoReads ?? [])).not.toContain(`${ROUTE}/q65`);
});

for (const [path, status] of [["slam_entries", 401], ["slam_entries", 403], ["photo_gallery/synthetic-entry", 403]]) {
  test(`@safety a photo notification can retry denied access (${path}, ${status})`, async ({ page }) => {
    const { panelTag } = await installPanelFixture(page, { photoGallery: GALLERY });
    await page.evaluate(({ resource, status }) => {
      const panel = window.__panelFixture.createPanel();
      const fetch = panel.hass.fetchWithAuth.bind(panel.hass);
      panel.hass = { ...panel.hass, fetchWithAuth: async (path, ...args) =>
        path.endsWith(resource) && !window.allowCatalog ? new Response(null, { status }) : fetch(path, ...args) };
      history.replaceState(null, "", "/matic-map?entry=synthetic-entry&photo=q65");
      document.body.append(panel);
    }, { resource: path, status });
    const panel = page.locator(panelTag);
    const dialog = panel.getByRole("dialog", { name: "Matic Map" });
    await expect(dialog.getByRole("alert")).toContainText("administrator");
    expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
    await page.evaluate(() => { window.allowCatalog = true; });
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall · /);
    expect(await address(page)).toBe("/matic-map");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety a household photo notification explains access without opening the gallery", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { photoGallery: GALLERY });
  await page.evaluate(() => {
    const panel = window.__panelFixture.createPanel();
    const fetch = panel.hass.fetchWithAuth.bind(panel.hass);
    window.galleryReads = 0;
    panel.hass = { ...panel.hass, user: { id: "guest", is_admin: false }, fetchWithAuth: (path, ...args) => {
      if (path.includes("photo_gallery")) window.galleryReads++;
      return fetch(path, ...args);
    } };
    history.replaceState(null, "", "/matic-map?entry=synthetic-entry&photo=q65");
    document.body.append(panel);
  });
  const dialog = page.locator(panelTag).getByRole("dialog", { name: "Matic Map" });
  await expect(dialog.getByRole("alert")).toContainText("administrator");
  await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await address(page)).toBe("/matic-map");
  expect(await page.evaluate(() => window.galleryReads)).toBe(0);
});

test("@safety removing a notification target during catalog loading frees the other robot", async ({ page }) => {
  const { panel, other } = await withSecondRobot(page);
  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await notify(panel);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  const waiting = panel.getByRole("status").filter({ hasText: "Waiting for the robot" });
  await expect(waiting).toBeVisible();
  await page.evaluate(entry => window.__panelFixture.setCatalogEntries([entry]), other);
  await hideFirst(panel, false);
  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect(waiting).toHaveCount(0);
  await expect(panel.getByText(/Its robot is no longer connected/).first()).toBeVisible();
  await expect(panel.getByRole("button", { name: "Choose robot", exact: true })).toBeVisible();
  expect(await address(page)).toBe("/matic-map");
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
});

for (const chunk of ["activity-space", "photo-gallery"]) {
  test(`@safety retrying a failed ${chunk} import keeps the notified robot and photo`, async ({ page }) => {
    await page.route(new RegExp("/chunks/" + chunk + "-[A-Z0-9]+[.]js$"), route => route.abort(), { times: 1 });
    const { panel, fixture, first, current } = await withSecondRobot(page, "packaged");
    await panel.evaluate((el, entry) => {
      history.pushState(null, "", "/matic-map?keep=1&entry=" + entry + "&photo=q65");
      window.dispatchEvent(new Event("location-changed"));
      el.route = { prefix: "/matic-map", path: "" };
    }, first.entry_id);
    const retry = panel.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await Promise.all([page.waitForEvent("load"), retry.click()]);
    await fixture.remount();
    await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
    await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
    expect(await current()).toBe(first.entry_id);
    expect(await address(page)).toBe("/matic-map?keep=1");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("returning after a robot reload leaves a dismissed notification closed", async ({ page }) => {
  const { panel } = await withSecondRobot(page);
  await notify(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(gallery.getByRole("dialog")).toHaveCount(0);
  await hideFirst(panel, false);
  await expect(gallery).toHaveCount(0);
  await page.evaluate(() => window.__restoreFirst());
  await expect(gallery.locator(".shot").first()).toBeVisible();
  await expect(gallery.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoReads.filter(path => path.endsWith("/q65") && !path.includes("/preview/")))).toHaveLength(1);
});

test("a same-robot notification preserves map layers and host selection", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, {
    photoGallery: GALLERY, wifiSignal: { enabled: true, cell_size: 0.3048, cells: [] },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(panelTag);
  await panel.getByRole("button", { name: "Map options", exact: true }).click();
  await panel.locator("[data-layer-control=wifi]").click();
  const layers = () => panel.evaluate(el => {
    const { wifiSignal, selection } = el.getWorkspaceSnapshot();
    return [wifiSignal?.status, selection.entrySource];
  });
  await expect.poll(layers).toEqual(["ready", "host"]);
  await notify(panel);
  await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await layers()).toEqual(["ready", "host"]);
});

test("a notification switches from another robot before opening the photo", async ({ page }) => {
  const { panel, current, first } = await withSecondRobot(page);
  await notify(panel);
  await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await current()).toBe(first.entry_id);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety a notification waits for a registered robot without opening the other gallery", async ({ page }) => {
  const { panel, current, first, other } = await withSecondRobot(page);
  await hideFirst(panel);
  await notify(panel);
  await panel.evaluate(el => el.updateComplete);
  expect(await current()).toBe(other.entry_id);
  expect(await address(page)).toContain("photo=q65");
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
  await page.evaluate(() => window.__restoreFirst());
  await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
  expect(await current()).toBe(first.entry_id);
  expect(await address(page)).toBe("/matic-map");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const decision of ["Keep editing", "Discard"]) {
  test(`@safety a delayed photo notification protects a drawing on another robot (${decision})`, async ({ page }) => {
    const { panel, current, first, other } = await withSecondRobot(page);
    await hideFirst(panel);
    await beginUnsavedDrawing(panel);
    const draft = () => panel.evaluate(el => el.getWorkspaceSnapshot().areaDraft.dirty);
    await expect.poll(draft).toBe(true);
    await notify(panel);
    await expect(panel.getByRole("status").filter({ hasText: "Waiting for the robot" })).toBeVisible();
    await page.evaluate(() => window.__restoreFirst());
    const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
    await expect(dialog).toBeVisible();
    expect(await current()).toBe(other.entry_id);
    expect(await draft()).toBe(true);
    await dialog.getByRole("button", { name: decision, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    if (decision === "Keep editing") {
      expect(await draft()).toBe(true);
      expect(await current()).toBe(other.entry_id);
      expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
    } else {
      await expect(panel.locator("matic-photo-gallery-v4").getByRole("dialog")).toHaveAccessibleName(/^Hall/);
      expect(await current()).toBe(first.entry_id);
    }
    expect(await address(page)).not.toContain("photo=");
    expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  });
}

test("@safety Back after discarding a drawing abandons the photo while its catalog loads", async ({ page }) => {
  const { panel, current, first } = await withSecondRobot(page);
  await page.evaluate(() => history.pushState(history.state, "", "/matic-map?view=prior"));
  await beginUnsavedDrawing(panel);
  await page.evaluate(() => window.__panelFixture.deferNextCatalog());
  await notify(panel);
  const dialog = panel.getByRole("dialog", { name: "Unsaved changes" });
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingCatalogCount())).toBe(1);
  const waiting = panel.getByRole("status").filter({ hasText: "Waiting for the robot" });
  await expect(waiting).toBeVisible();
  await page.evaluate(() => history.back());
  await expect.poll(() => address(page)).not.toContain("photo=");
  await expect(waiting).toHaveCount(0);
  await page.evaluate(() => window.__panelFixture.releaseCatalog());
  await expect.poll(current).toBe(first.entry_id);
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  await expect(panel.locator("matic-photo-gallery-v4")).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoReads ?? [])).toEqual([]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("@safety cancelling a pending device link restores an open photo dialog", async ({ page }) => {
  const panel = await mount(page, "entry=synthetic-entry&photo=q65");
  const viewer = panel.locator("matic-photo-gallery-v4").getByRole("dialog");
  await expect(viewer).toHaveAccessibleName(/^Hall/);
  await panel.evaluate(el => {
    el.hass = { ...el.hass, entities: { "vacuum.starting": { platform: "matic_robot" } } };
    location.hash = "#robot/starting";
  });
  const cancel = panel.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(viewer).toBeVisible();
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(viewer).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

for (const traversal of ["direct", "normal", "delayed"]) {
  test(`retained Custom areas returns to Plans after Activity photos, ${traversal}`, async ({ page }) => {
    const panel = await mount(page, null);
    await expect(spaceTab(panel, "Plans")).toBeVisible();
    await panel.evaluate(el => {
      window.photoPops = [];
      window.addEventListener("popstate", () => {
        window.photoPops.push(new URLSearchParams(location.search).has("photo"));
        // Home Assistant hands the changed route to the mounted panel.
        el.route = { prefix: "/matic-map", path: "" };
      });
    });
    await openCustomAreas(panel);
    const back = panel.getByRole("button", { name: "Back to Plans" });
    await expect(back).toBeVisible();
    if (traversal !== "direct") {
      await spaceTab(panel, "Activity").click();
      await expect.poll(() => page.evaluate(() => window.photoPops.length)).toBe(1);
      const feed = panel.getByRole("region", { name: "Activity timeline" });
      await feed.locator(".photo-entry .ms-row").first().click();
      await expect(panel.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(panel.getByRole("dialog")).toHaveCount(0);
      await spaceTab(panel, "Plans").click();
      await expect(back).toBeVisible();
    }
    if (traversal === "delayed") await page.evaluate(() => {
      const go = history.go.bind(history);
      history.go = delta => { window.finishTraversal = () => go(delta); };
    });
    await back.click();
    if (traversal === "delayed") {
      await expect(panel.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
      await page.evaluate(() => window.finishTraversal());
    }
    await expect.poll(() => page.evaluate(() => window.photoPops.length)).toBe(traversal === "direct" ? 1 : 2);
    await expect(panel.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
    await expect(panel.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.photoPops)).not.toContain(true);
  });
}

test("partial bootstrap keeps photos usable through delayed map and room reads", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", photoGallery: GALLERY });
  await page.clock.install();
  await page.evaluate(() => {
    const f = window.__panelFixture;
    f.deferNextSceneRead();
    window.__photoControls = { revision:"preview", vacuum:"vacuum.synthetic", button:"button.snap",
      rooms:{}, tasks:{}, allowed:true, blocked:[], seconds:900, clear:null, wait:0, running:false };
    document.body.append(f.createPanel());
  });
  const panel = page.locator(panelTag);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.pendingSceneReadCount())).toBe(1);
  await page.clock.fastForward(9000);
  await spaceTab(panel, "Plans").click();
  await expect(panel.getByText("Loading rooms and plans…", { exact:true }).first()).toBeVisible();
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await expect(panel.locator(".shot").first()).toBeVisible();
  await expect(controls.getByRole("button", {name:"Try again"})).toHaveCount(0);
  await expect(controls.getByText(/The room map is needed to go to a spot/)).toBeVisible();
  await page.evaluate(() => {
    window.__photoControls.rooms = { r1:"Kitchen" };
  });
  await page.clock.fastForward(5000);
  await expect(controls.getByRole("button", { name: "Reload photo controls" })).toHaveCount(0);
  await expect(panel.locator(".shot").first()).toBeVisible();
  await page.clock.fastForward(12000);
  await page.evaluate(() => window.__panelFixture.releaseSceneRead());
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  await spaceTab(panel, "Plans").click();
  await expect(panel.getByText("Loading rooms and plans…", { exact:true })).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a hung photo library times out and recovers without reloading the panel", async ({ page }) => {
  const { panelTag } = await installPanelFixture(page, { moduleSource: "packaged", photoGallery: GALLERY });
  await page.clock.install();
  await page.evaluate(() => {
    const panel = window.__panelFixture.createPanel();
    const fetch = panel.hass.fetchWithAuth.bind(panel.hass);
    panel.hass = { ...panel.hass, fetchWithAuth: async (path,...args) => {
      if (path.endsWith("/photo_gallery/synthetic-entry") && !window.hungPhoto) {
        window.hungPhoto = true;
        return new Promise(resolve => {window.finishOldPhotoRead = () => resolve(new Response("{}", {status:503}));});
      }
      return fetch(path,...args);
    }};
    document.body.append(panel);
  });
  const panel = page.locator(panelTag);
  await openPhotos(panel);
  await expect.poll(() => page.evaluate(() => window.hungPhoto)).toBe(true);
  await page.clock.fastForward(15100);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.getByRole("alert")).toContainText("Couldn't load the photos.");
  await gallery.getByRole("button", { name:"Try again" }).click();
  await expect(gallery.locator(".shot").first()).toBeVisible();
  await page.evaluate(() => window.finishOldPhotoRead());
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
