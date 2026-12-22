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

for (const [width,height,colorScheme] of [[320,568,"light"],[568,320,"dark"],[1440,900,"dark"]]) test(`photo route audit ${width}`, async ({page}) => {
  await page.setViewportSize({width,height});
  await page.emulateMedia({colorScheme});
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"Photo check"});
  await check.press("Enter");
  const add=actions.getByLabel("Add a stop");
  await add.selectOption("r:r1"); await add.selectOption("r:r2");
  const route=actions.getByRole("list",{name:"Stops"});
  await route.getByRole("button",{name:/2. Hall/}).press("Enter");
  await actions.getByRole("button",{name:"Earlier"}).press("Enter");
  await actions.getByRole("button",{name:"Done"}).press("Enter");
  await expect(route.locator("bdi")).toHaveText(["Hall","Kitchen"]);
  await page.evaluate(() => { window.__tourResponse={robots:[{entity_id:"vacuum.synthetic",photos:[],error:{reason:"photo_tour_schedule_conflict"}}]}; });
  await actions.getByRole("button",{name:"Start check"}).press("Enter");
  await expect(actions.getByRole("alert")).toContainText("A scheduled clean starts soon");
  await expect(route.locator("bdi")).toHaveText(["Hall","Kitchen"]);
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await check.press("Enter");
  await expect(route.locator("bdi")).toHaveText(["Hall","Kitchen"]);
});

test("Photo Check keeps stops but never saves AI consent or question; Cancel discards", async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"Photo check"});
  await check.click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await actions.locator("summary").click();
  await actions.getByLabel("AI task").selectOption("ai_task.test");
  await actions.getByRole("textbox",{name:"Question"}).fill("Is the door closed?");
  await actions.getByRole("checkbox").check();
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveText("Kitchen");
  await actions.locator("summary").click();
  await expect(actions.getByLabel("AI task")).toHaveValue("");
  await actions.getByLabel("AI task").selectOption("ai_task.test");
  await expect(actions.getByRole("textbox",{name:"Question"})).toHaveValue("");
  await expect(actions.getByRole("checkbox")).not.toBeChecked();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  await actions.getByRole("button",{name:"Cancel"}).click();
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
});

for (const kind of ["saved", "last"]) test(`opening a ${kind} check never substitutes a parked draft`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:typeof name === "string"});
  const add = actions.getByLabel("Add a stop");
  await button("Photo check").click();
  await add.selectOption("r:r2");
  if (kind === "saved") {
    await button("Save check").click();
    await actions.getByLabel("Check name").fill("Hall check");
    await button("Save").click();
    await expect(actions.getByText("Check saved on this device.")).toBeVisible();
  } else {
    await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Hall"}]}]}; });
    await button("Start check").click();
    await expect(button(/^Run again/)).toBeVisible();
  }
  if (kind === "saved") await button("Cancel").click();
  await button("Photo check").click();
  await add.selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  if (kind === "saved") {
    await button(/^Saved checks/).click();
    await button(/^Hall check Hall/).click();
  } else {
    await button(/^Run again/).click();
  }
  await expect(actions.locator(".stop bdi")).toHaveText(["Hall"]);
  if (kind === "saved") await expect(button("Update check")).toBeVisible();
  await button("Cancel").click();
  await button("Photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(kind === "saved" ? 0 : 1);
});

test("Photo Check does not restore a stale settings revision", async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"Photo check"});
  await check.click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await page.evaluate(() => { window.__photoControls.revision = "new-map"; });
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
});

test("short landscape offers a keyboard and touch-sized shortcut to browse", async ({page}) => {
  await page.setViewportSize({width:568,height:320});
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const gallery=panel.locator("matic-photo-gallery-v4");
  const browse=gallery.getByRole("button",{name:"Browse",exact:true});
  await expect(browse).toBeInViewport();
  const rect=await browse.boundingBox();
  expect(rect?.height).toBeGreaterThanOrEqual(44);
  expect(rect?.width).toBeGreaterThanOrEqual(44);
  await browse.press("Enter");
  await expect(gallery.getByRole("combobox",{name:"Room or viewpoint"})).toBeFocused();
  await expect(gallery.getByRole("combobox",{name:"Room or viewpoint"})).toBeInViewport();
});

test("Browse follows the sheet, not the width of the window", async ({page}) => {
  // Home Assistant's docked sidebar leaves a 684px window a 428px panel, which keeps the sheet.
  await page.setViewportSize({width:684,height:360});
  const panel = await mountPanel(page,GALLERY);
  await panel.evaluate(element => { element.style.inlineSize = "428px"; });
  await openPhotos(panel);
  const browse = panel.locator("matic-photo-gallery-v4").getByRole("button",{name:"Browse",exact:true});
  await expect(panel.locator(".mobile-sheet")).toBeVisible();
  await expect(browse).toBeVisible();
  await panel.evaluate(element => { element.style.inlineSize = ""; });
  await expect(panel.locator(".mobile-sheet")).toHaveCount(0);
  await expect(browse).toBeHidden();
});

test("Browse prefers the filters even when a live album is first", async ({page}) => {
  await page.setViewportSize({width:568,height:320});
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  // Stage an album arriving before the photo controls refresh their mode.
  await gallery.locator("matic-photo-actions-v4").evaluate(actions =>
    actions.dispatchEvent(new CustomEvent("photo-tour-live",{detail:"tour-2"})));
  await expect(gallery.locator(".live-album .shot").first()).toBeVisible();
  await gallery.getByRole("button",{name:"Browse",exact:true}).press("Enter");
  await expect(gallery.getByRole("combobox",{name:"Room or viewpoint"})).toBeFocused();
});

for (const change of ["role", "connection", "robot connection", "robot selection", "robot", "map", "floor", "data mode", "user"]) test(`a temporary ${change} change invalidates a parked photo draft`, async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"Photo check"});
  await check.click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await panel.evaluate(async (element, change) => {
    const shell=element.shadowRoot.querySelector("matic-map-shell-v4");
    const state=element.getWorkspaceSnapshot();
    const entry={...state.resources.entry};
    const host={...state.host};
    if (change === "role") host.administrator=false;
    if (change === "connection") host.connected=false;
    if (change === "robot connection") host.robotConnected=false;
    if (change === "robot") entry.entryId="another-robot";
    if (change === "map") entry.mapSessionKey="b".repeat(64);
    const selection={...state.selection};
    if (change === "robot selection") selection.entryId="another-robot";
    if (change === "floor") selection.floorId="another-floor";
    const owner=change === "user" ? {...state.owner,userKey:"another-admin"} : state.owner;
    const dataMode=change === "data mode" ? "history" : state.dataMode;
    shell.state={...state, host, selection, owner, dataMode, resources:{...state.resources,entry}};
    await element.updateComplete;
    await shell.updateComplete;
    shell.state=state;
    await element.updateComplete;
    await shell.updateComplete;
  },change);
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
});

for (const link of ["robotConnected", "connected"]) test(`a transient ${link} drop keeps the active photo editor’s stops`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", {name:"Photo check"}).click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");

  const online = await panel.evaluate(async (element, link) => {
    const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
    const state = element.getWorkspaceSnapshot();
    shell.state = {...state, host:{...state.host, [link]:false}};
    await shell.updateComplete;
    return state.host[link];
  },link);
  expect(online).toBe(true);
  await expect(actions.locator(".stop bdi")).toHaveText(["Kitchen"]);
  if (link === "connected") await expect(actions.getByRole("button",{name:"Start check"})).toBeDisabled();
  await panel.evaluate(async element => {
    const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
    shell.state = element.getWorkspaceSnapshot();
    await shell.updateComplete;
  });
  await expect(actions.locator(".stop bdi")).toHaveText(["Kitchen"]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a resumed saved check updates the same named check", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:typeof name === "string"});
  const add = actions.getByLabel("Add a stop");
  await button("Photo check").click();
  await add.selectOption("r:r2");
  await button("Save check").click();
  await actions.getByLabel("Check name").fill("Hall check");
  await button("Save").click();
  await expect(actions.getByText("Check saved on this device.")).toBeVisible();
  await button("Cancel").click();
  await button(/^Saved checks/).click();
  await button(/^Hall check Hall/).click();
  await add.selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await button("Photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveText(["Hall", "Kitchen"]);
  await button("Update check").click();
  await expect(actions.getByLabel("Check name")).toHaveValue("Hall check");
  await button("Save").click();
  await expect(actions.getByText("Check saved on this device.")).toBeVisible();
  await button("Cancel").click();
  await button(/^Saved checks/).click();
  await expect(button(/^Hall check Hall, Kitchen/)).toHaveCount(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

const haLink = (panel, connected) => panel.evaluate(async (element, up) => {
  const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
  const state = element.getWorkspaceSnapshot();
  shell.state = {...state, host:{...state.host, connected:up}};
  await shell.updateComplete;
}, connected);

for (const failRead of [false, true]) test(`a disconnected Start preflight never launches a check (read failure: ${failRead})`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button",{name:"Photo check"}).click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => { window.__holdNextPhotoControls = true; });
  const start = actions.getByRole("button",{name:"Start check"});
  await start.click();
  await page.waitForFunction(() => !!window.__releasePhotoControls);
  await haLink(panel,false);
  await expect(start).toBeDisabled();
  await haLink(panel,true);
  await page.evaluate(fail => window.__releasePhotoControls(fail),failRead);
  await expect(actions.getByRole("alert")).toHaveText(/Not sent.*try again/i);
  await expect(actions.locator(".stop bdi")).toHaveText(["Kitchen"]);
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a sent Start with lost acknowledgment stays unconfirmed and is not replayed", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button",{name:"Photo check"}).click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    window.__tourResponse = new Promise((_, reject) => { window.__loseTourReply = () => reject(new Error("lost acknowledgment")); });
  });
  await actions.getByRole("button",{name:"Start check"}).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await haLink(panel,false);
  await haLink(panel,true);
  await page.evaluate(() => window.__loseTourReply());
  await expect(actions.getByRole("alert")).toHaveText(/can’t confirm/i);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.service))).toEqual(["run_photo_tour"]);
});

test("Stop is disabled offline and a disconnected Stop preflight does not send a command", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {revision:"preview",vacuum:"vacuum.synthetic",button:"button.snap",
      rooms:{r1:"Kitchen"},tasks:{},allowed:true,blocked:[],seconds:900,wait:0,running:true,
      progress:{id:"active",phase:"visiting",current:"Kitchen",next:null,saved:0,total:1}};
  });
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const stop = actions.getByRole("button",{name:"Stop check",exact:true});
  await haLink(panel,false);
  await expect(stop).toBeDisabled();
  await haLink(panel,true);
  await expect(stop).toBeEnabled();
  await page.evaluate(() => { window.__holdNextPhotoControls = true; });
  await stop.click();
  await page.waitForFunction(() => !!window.__releasePhotoControls);
  await haLink(panel,false);
  await haLink(panel,true);
  await page.evaluate(() => window.__releasePhotoControls());
  await expect(actions.getByRole("alert")).toHaveText(/Stop wasn’t confirmed/);
  await expect(stop).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Privacy Save is disabled offline and leaving privacy keeps only unsent check stops", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button",{name,exact:true});
  await button("Photo check").click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await actions.locator("summary").click();
  await actions.getByLabel("AI task").selectOption("ai_task.test");
  await actions.getByRole("textbox",{name:"Question"}).fill("Private draft question");
  await actions.getByRole("checkbox").check();
  await button("Photo privacy").click();
  await actions.getByLabel("Minutes between checks").fill("25");
  await haLink(panel,false);
  await expect(button("Save settings")).toBeDisabled();
  await haLink(panel,true);
  await expect(button("Save settings")).toBeEnabled();
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await button("Photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveText(["Kitchen"]);
  await actions.locator("summary").click();
  await expect(actions.getByLabel("AI task")).toHaveValue("");
  await actions.getByLabel("AI task").selectOption("ai_task.test");
  await expect(actions.getByRole("textbox",{name:"Question"})).toHaveValue("");
  await expect(actions.getByRole("checkbox")).not.toBeChecked();
  await button("Photo privacy").click();
  await expect(actions.getByLabel("Minutes between checks")).toHaveValue("15");
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
