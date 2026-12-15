import { expect, test } from "@playwright/test";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

async function mount(page, active = false) {
  const {panelTag} = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{id:"room-a", name:"Kitchen",center:[50,40],boundary:[[0,0],[100,0],[100,80],[0,80]]}],
    initialPlanCatalog:{rooms:[{room_id:"room-a",name:"Kitchen",boundary:[[0,0],[5,0],[5,5]]}],plans:[],selected_plan:null},
    initialRobotStates:{"vacuum.synthetic":{state:active?"cleaning":"idle",attributes:{matic_entry_id:"synthetic-entry"}}},
  });
  await page.evaluate(() => {
    const f = window.__panelFixture, panel = f.createPanel(), h = panel.hass;
    window.reads = [];
    panel.hass = {...h, fetchWithAuth: (url,init) => {
      window.reads.push([url,init?.method ?? "GET"]);
      return h.fetchWithAuth(url,init);
    }};
    document.body.append(panel);
  });
  return page.locator(panelTag);
}

test("packaged Follow restores the rooms preset and projection after Ride along", async ({page}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  const panel = await mount(page,true);
  const map = panel.locator("matic-map-canvas-v4");
  const select = async name => {
    await map.getByRole("button",{name:"Map options",exact:true}).click();
    await map.getByRole("button",{name,exact:true}).click();
  };
  const camera = () => map.evaluate(el=>el.rendererController.camera.orthographic);
  const follow = map.locator("[data-follow-map]");
  await select("2D rooms");
  await expect.poll(camera).toBe(true);
  await page.evaluate(()=>window.__panelFixture.pushPose([1,1],{heading:0}));
  await follow.click();
  await select("3D");
  await expect(follow).toHaveText("Ride along");
  await expect.poll(camera).toBe(false);
  await follow.click();
  await expect.poll(camera).toBe(true);
  await map.getByRole("button",{name:"Map options",exact:true}).click();
  await expect(map.getByRole("button",{name:"2D rooms",exact:true})).toHaveAttribute("aria-pressed","true");
});

for (const outcome of ["accepted","lost","rejected"]) test("packaged room start stays guarded until robot confirmation — "+outcome,async ({page})=>{
  await page.clock.install();
  const panel = await mount(page);
  await panel.getByRole("button",{name:"Choose rooms",exact:true}).click();
  await panel.getByRole("checkbox",{name:"Kitchen"}).click();
  await page.evaluate(kind=>{
    if(kind==="lost")window.__panelFixture.deferNextService();
    if(kind==="rejected")window.__panelFixture.failNextService("clean_room_sequence");
  },outcome);
  await panel.getByRole("button",{name:"Clean 1 room",exact:true}).click();
  const starts = () => page.evaluate(()=>window.__panelFixture.serviceCalls.filter(c=>c.service==="clean_room_sequence").length);
  await expect.poll(starts).toBe(1);
  if(outcome!=="rejected") {
    await expect(panel.getByRole("button",{name:"Starting",exact:true})).toBeDisabled();
    await page.clock.fastForward(22000);
  }
  await expect(panel.getByRole("button",{name:"Check robot status"})).toBeVisible();
  expect(await starts()).toBe(1);
});

test("packaged saved map times out and offers read-only recovery",async ({page})=>{
  await page.clock.install();
  const panel=await mount(page);
  await panel.getByRole("combobox",{name:"Choose floor"}).selectOption({label:"Loft"});
  const pending=()=>page.evaluate(()=>window.__panelFixture.pendingHistoryScenes.length);
  await expect.poll(pending).toBe(1);
  await page.clock.fastForward(16000);
  await expect(panel.getByText("Saved map unavailable",{exact:true}).first()).toBeVisible();
  await expect(panel.getByText(/operation could not be confirmed/)).toHaveCount(0);
  await panel.getByRole("button",{name:"Refresh",exact:true}).first().click();
  await expect.poll(pending).toBe(2);
  await page.evaluate(()=>window.__panelFixture.pendingHistoryScenes.pop()());
  await expect.poll(()=>panel.evaluate(el=>el.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
  expect(await page.evaluate(()=>window.reads.filter(([,method])=>method!=="GET"))).toEqual([]);
  expect(await page.evaluate(()=>window.__panelFixture.serviceCalls)).toEqual([]);
});

test("packaged unconfirmed start survives reload and needs a newer robot report", async ({page}) => {
  await page.clock.install();
  const panel = await mount(page);
  await panel.getByRole("button", {name:"Choose rooms", exact:true}).click();
  await panel.getByRole("checkbox", {name:"Kitchen"}).click();
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await panel.getByRole("button", {name:"Clean 1 room", exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await page.reload();
  const restored = await mount(page);
  const check = restored.getByRole("button", {name:"Check robot status"});
  await expect(check).toBeVisible();
  await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  await page.clock.fastForward(25000);
  const report = secondsAgo => restored.evaluate((el, seconds) => {
    const h = el.hass, id = "vacuum.synthetic";
    el.hass = {...h,states:{...h.states,[id]:{...h.states[id],last_reported:new Date(Date.now()-seconds*1000).toISOString()}}};
  },secondsAgo);
  await check.click();
  await expect(restored.getByText(/No new robot status/).first()).toBeVisible();
  await report(120);
  await check.click();
  await expect(check).toBeVisible();
  // A delayed activity frame from before the command cannot clear its guard.
  await restored.evaluate(el => {
    const h = el.hass, id = "vacuum.synthetic";
    for (const state of ["cleaning", "idle"]) {
      el.hass = {...h, states: {...h.states, [id]: {...h.states[id], state}}};
    }
  });
  await check.click();
  await expect(check).toBeVisible();
  await report(1);
  await check.click();
  await expect(check).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("packaged unresolved start blocks another tab and survives closing the sender @safety", async ({page, context}) => {
  const other = await context.newPage();
  const second = await mount(other);
  const first = await mount(page);
  const clean = panel => panel.getByRole("button", { name: "Clean everything", exact: true });
  await expect(clean(second)).toBeEnabled();
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await clean(first).click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(1);
  await page.close();
  if (await clean(second).isEnabled()) await clean(second).click();
  await expect(second.getByRole("button", { name: "Check robot status" })).toBeVisible();
  expect(await other.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  const reopened = await context.newPage();
  const restored = await mount(reopened);
  await expect(restored.getByRole("button", { name: "Check robot status" })).toBeVisible();
  await expect(clean(restored)).toBeDisabled();
  expect(await reopened.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});
