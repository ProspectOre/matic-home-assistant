import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { GALLERY, mountPanel, openPhotos } from "./map_studio_v4_photo_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// Photos in Matic Map: albums newest first with sharp thumbnails, a
// full-screen viewer that steps through every photo by button, arrow key or
// swipe, and a read that fetches nothing but this robot's photo routes.

for (const [width,height,colorScheme] of [[320,568,"light"],[568,320,"dark"],[1440,900,"dark"]]) test(`photo route audit ${width}`, async ({page}) => {
  await page.setViewportSize({width,height});
  await page.emulateMedia({colorScheme});
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"New photo check"});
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

test("leaving Photos as soon as a check is refused keeps its stops", async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"New photo check"});
  await check.click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  // The photo list is read again after the answer, here until the page closes.
  await panel.evaluate(element => {
    window.__tourResponse={robots:[{entity_id:"vacuum.synthetic",photos:[],error:{reason:"photo_tour_schedule_conflict"}}]};
    const { hass }=element, read=hass.fetchWithAuth;
    let held=false;
    hass.fetchWithAuth=(path,options) => {
      if (held || path!=="/api/matic_robot/photo_gallery/synthetic-entry") return read(path,options);
      held=true;
      return new Promise(() => {});
    };
  });
  await actions.getByRole("button",{name:"Start check"}).click();
  await expect(actions.getByRole("alert")).toContainText("A scheduled clean starts soon");
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveText("Kitchen");
});

test("Photo Check keeps stops but never saves AI consent or question; leaving Photos drops a closed check", async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"New photo check"});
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
  await actions.getByRole("button", { name: "Back to Photos" }).click();
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveText("Kitchen");
  await actions.locator("summary").click();
  await expect(actions.getByLabel("AI task")).toHaveValue("");
  await actions.getByRole("button", { name: "Back to Photos" }).click();
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await check.click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
});

for (const kind of ["saved", "last"]) test(`opening a ${kind === "saved" ? "saved route" : "last check"} never substitutes a parked draft`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:typeof name === "string"});
  const add = actions.getByLabel("Add a stop");
  await button("New photo check").click();
  await add.selectOption("r:r2");
  if (kind === "saved") {
    await button("Save route").click();
    await actions.getByLabel("Route name").fill("Hall check");
    await button("Save").click();
    await expect(actions.getByText(/^Route (saved|updated)\./)).toBeVisible();
  } else {
    await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Hall"}]}]}; });
    await button("Start check").click();
    await expect(button(/^Run again/)).toBeVisible();
  }
  if (kind === "saved") await button("Back to Photos").click();
  await button("New photo check").click();
  await add.selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  if (kind === "saved") {
    await button("Edit Hall check").click();
  } else {
    await button(/^Run again/).click();
  }
  await expect(actions.locator(".stop bdi")).toHaveText(["Hall"]);
  if (kind === "saved") await expect(button("Rename")).toBeVisible();
  await button("Back to Photos").click();
  await button("New photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(kind === "saved" ? 0 : 1);
});

test("a closed check keeps its picked stops until it starts", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:true});
  const stops = actions.locator(".stop bdi");
  await button("New photo check").click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await actions.getByLabel("Add a stop").selectOption("r:r2");
  await button("Back to Photos").click();
  // A dropped connection says nothing about the stops.
  await haLink(panel,false);
  await haLink(panel,true);
  await button("New photo check").click();
  await expect(stops).toHaveText(["Kitchen","Hall"]);
  await button("Remove stop 1").click();
  await button("Back to Photos").click();
  await button("New photo check").click();
  await expect(stops).toHaveText(["Hall"]);
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Hall"}]}]}; });
  await button("Start check").click();
  await expect(actions.getByRole("heading", {name:"Check finished"})).toBeFocused();
  await button("New photo check").click();
  await expect(stops).toHaveCount(0);
});

for (const change of ["floor", "robot"]) test(`another ${change} drops a closed check's stops`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:true});
  await button("New photo check").click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await button("Back to Photos").click();
  await panel.evaluate(async (element, change) => {
    const shell = element.shadowRoot.querySelector("matic-map-shell-v4");
    const state = element.getWorkspaceSnapshot();
    const selection = {...state.selection, ...change === "floor" ? {floorId:"another-floor"} : {entryId:"another-robot"}};
    shell.state = {...state, selection};
    await shell.updateComplete;
    shell.state = state;
    await shell.updateComplete;
  },change);
  await button("New photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveCount(0);
});

test("Photo Check does not restore a stale settings revision", async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"New photo check"});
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

for (const change of ["role", "connection", "robot connection", "robot selection", "robot", "map", "floor", "data mode", "user"]) test(`a temporary ${change} change invalidates a parked photo draft`, async ({page}) => {
  const panel=await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions=panel.locator("matic-photo-actions-v4");
  const check=actions.getByRole("button",{name:"New photo check"});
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

for (const link of ["robotConnected", "connected"]) test(`a transient ${link} drop keeps the active photo editor's stops`, async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  await actions.getByRole("button", {name:"New photo check"}).click();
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

test("a resumed route updates the same saved route", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button", {name, exact:typeof name === "string"});
  const add = actions.getByLabel("Add a stop");
  await button("New photo check").click();
  await add.selectOption("r:r2");
  await button("Save route").click();
  await actions.getByLabel("Route name").fill("Hall check");
  await button("Save").click();
  await expect(actions.getByText(/^Route (saved|updated)\./)).toBeVisible();
  await button("Back to Photos").click();
  await button("Edit Hall check").click();
  await add.selectOption("r:r1");
  await spaceTab(panel,"Home").click();
  await openPhotos(panel);
  await button("New photo check").click();
  await expect(actions.locator(".stop bdi")).toHaveText(["Hall", "Kitchen"]);
  await button("Update route").click();
  await expect(actions.getByLabel("Route name")).toHaveValue("Hall check");
  await button("Save").click();
  await expect(actions.getByText(/^Route (saved|updated)\./)).toBeVisible();
  await button("Back to Photos").click();
  await expect(actions.locator(".saved-route")).toHaveText(/Hall check\s*Hall, Kitchen/);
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
  await actions.getByRole("button",{name:"New photo check"}).click();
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
  await actions.getByRole("button",{name:"New photo check"}).click();
  await actions.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    window.__tourResponse = new Promise((_, reject) => { window.__loseTourReply = () => reject(new Error("lost acknowledgment")); });
  });
  await actions.getByRole("button",{name:"Start check"}).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await haLink(panel,false);
  await haLink(panel,true);
  await page.evaluate(() => window.__loseTourReply());
  await expect(actions.getByRole("alert")).toHaveText(/can't confirm/i);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.service))).toEqual(["run_photo_tour"]);
});

test("Stop is disabled offline and a disconnected Stop preflight does not send a command", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {revision:"preview",vacuum:"vacuum.synthetic",button:"button.snap",
      rooms:{r1:"Kitchen"},tasks:{},allowed:true,blocked:[],seconds:900,wait:0,running:true,
      progress:{id:"active",phase:"visiting",current:"Kitchen",next:null,saved:0,total:1,route:null,stops:[]}};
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
  await expect(actions.getByRole("alert")).toHaveText(/Stop wasn't confirmed/);
  await expect(stop).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Privacy Save is disabled offline and leaving privacy keeps only unsent check stops", async ({page}) => {
  const panel = await mountPanel(page,GALLERY);
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const button = name => actions.getByRole("button",{name,exact:true});
  await button("New photo check").click();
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
  await button("New photo check").click();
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
