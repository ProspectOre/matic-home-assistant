import { expect, test } from "@playwright/test";
import { installPanelFixture, openQueueChanges, reportCurrentVacuum } from "./map_studio_v4_panel_fixture.mjs";

async function mount(page, active = false) {
  const {panelTag} = await installPanelFixture(page, {
    moduleSource: "packaged",
    sceneRooms: [{id:"room-a", name:"Kitchen",center:[50,40],boundary:[[0,0],[100,0],[100,80],[0,80]]}],
    initialPlanCatalog:{rooms:[{room_id:"room-a",name:"Kitchen",boundary:[[0,0],[5,0],[5,5]]}],plans:[],selected_plan:null},
    initialRobotStates:{"vacuum.synthetic":{state:active==="paused"?"paused":active?"cleaning":"idle",attributes:{matic_entry_id:"synthetic-entry"}}},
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

test("packaged Ride along restores the rooms preset and projection", async ({page}) => {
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
  await expect(follow).toHaveAccessibleName("Ride along");
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed","true");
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
    await expect(panel.locator(".now-bar").first()).toContainText("Starting");
    await expect(panel.getByRole("button",{name:"Starting",exact:true})).toHaveCount(0);
    await expect(button(panel, "Stop cleaning")).toBeEnabled();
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
  await expect(panel.locator("#rooms-description")).toHaveText("Waiting for the robot to begin.");
  await page.reload();
  const restored = await mount(page);
  const check = restored.getByRole("button", {name:"Check robot status"});
  // Each click starts an asynchronous catalog and status refresh. Finish it
  // before injecting the next robot report so it cannot consume a later frame.
  const recheck = async () => {
    await check.click();
    await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().rechecking)).toBe(false);
  };
  await expect(check).toBeVisible();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");
  await expect(restored.locator("[data-notice-toast]")).toBeHidden();
  const guidance = restored.locator("[data-notice-slot]");
  await expect(guidance).toBeVisible();
  await expect(guidance).toHaveText("Check the robot before sending another command.");
  await expect(guidance.locator("button")).toHaveCount(0);
  await expect(restored.getByRole("button", {name:/^(Clean everything|Choose rooms|Clean an area|Last clean.*|Repeat.*)$/})).toHaveCount(0);
  await expect(button(restored,"Stop cleaning")).toBeEnabled();
  await restored.evaluate(el => el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(
    new CustomEvent("matic-workspace-action", {detail:{id:"clean-everything"}, bubbles:true, composed:true})));
  await expect.poll(() => command(restored)).toBe("failed");
  expect(await calls(page)).toEqual([]);
  await expect(restored.locator('[role="alert"].ms-sr-only').first()).toContainText("Command unconfirmed");
  await expect(restored).not.toContainText("You can start a new clean when");
  await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  await page.clock.fastForward(25000);
  const report = secondsAgo => restored.evaluate((el, seconds) => {
    const h = el.hass, id = "vacuum.synthetic";
    el.hass = {...h,states:{...h.states,[id]:{...h.states[id],last_reported:new Date(Date.now()-seconds*1000).toISOString()}}};
  },secondsAgo);
  await recheck();
  await expect(restored.getByText(/No new robot status/).first()).toBeVisible();
  await report(120);
  await recheck();
  await expect(check).toBeVisible();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");
  await expect(restored).not.toContainText("You can start a new clean when");
  // A delayed activity frame from before the command cannot clear its guard.
  await restored.evaluate(el => {
    const h = el.hass, id = "vacuum.synthetic";
    for (const state of ["cleaning", "idle"]) {
      el.hass = {...h, states: {...h.states, [id]: {...h.states[id], state}}};
    }
  });
  await recheck();
  await expect(check).toBeVisible();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");
  await expect(restored).not.toContainText("You can start a new clean when");
  await report(1);
  await recheck();
  await expect(check).toHaveCount(0);
  await expect.poll(() => command(restored)).toBe("idle");
  await expect(restored.locator('[role="alert"].ms-sr-only').first()).toBeEmpty();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("packaged status recheck reads the selected robot when its HA report stays stale @safety", async ({page}) => {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.reload();
  const restored = await mount(page);
  const check = button(restored, "Check robot status");
  await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  const endpoint = "/api/matic_robot/motion_status/synthetic-entry";
  await restored.evaluate((el, target) => {
    const h = el.hass;
    window.statusReads = [];
    el.hass = { ...h, fetchWithAuth: (url, init) => {
      if (url !== target) return h.fetchWithAuth(url, init);
      window.statusReads.push([url, init?.method ?? "GET"]);
      return new Promise(resolve => { window.statusReply = quiet => resolve(Response.json({quiet})); });
    }};
  }, endpoint);
  await check.click();
  await expect(restored.getByText(/No new robot status/).first()).toBeVisible();
  expect(await page.evaluate(() => window.statusReads)).toEqual([]);

  await page.clock.fastForward(25000);
  await check.click();
  await expect.poll(() => page.evaluate(() => window.statusReads.length)).toBe(1);
  await page.evaluate(() => window.statusReply(false));
  await expect(check).toBeEnabled();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");

  await check.click();
  await expect.poll(() => page.evaluate(() => window.statusReads.length)).toBe(2);
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith("matic.start."));
    localStorage.setItem(key, String(Date.now()));
    window.statusReply(true);
  });
  await expect(check).toBeEnabled();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");

  await page.clock.fastForward(25000);
  await check.click();
  await expect.poll(() => page.evaluate(() => window.statusReads.length)).toBe(3);
  await expect(check).toBeDisabled();
  await expect(check).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => window.statusReply(true));
  await expect(check).toHaveCount(0);
  const feedback = restored.locator("[data-notice-toast]").getByText("Command hold cleared.");
  await expect(feedback).toBeVisible();
  await expect(restored.locator("[data-notice-slot]")).toHaveCount(0);
  await page.clock.fastForward(15000);
  await expect(feedback).toHaveCount(0);
  expect(await page.evaluate(() => window.statusReads)).toEqual(Array(3).fill([endpoint, "GET"]));
  expect(await calls(page)).toEqual([]);
});

// Age command evidence without manufacturing timeouts in real module fetches.
const advanceEvidenceTime = async (page, ms) =>
  page.clock.setSystemTime(await page.evaluate(ms => Date.now() + ms, ms));

test("verified status retires an old claim but never a newer Stop @safety", async ({page}) => {
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.reload();
  const restored = await mount(page);
  await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  await advanceEvidenceTime(page, 25_000);
  const check = button(restored, "Check robot status");
  await restored.evaluate(el => {
    const h = el.hass;
    el.hass = { ...h, fetchWithAuth: (url, init) => {
      if (!url.startsWith("/api/matic_robot/motion_status/")) return h.fetchWithAuth(url, init);
      return new Promise(resolve => { window.statusReply = () => resolve(Response.json({quiet: true})); });
    }};
  });
  await check.click();
  await expect.poll(() => page.evaluate(() => !!window.statusReply)).toBe(true);
  await page.evaluate(() => {
    localStorage.setItem("matic.stop.synthetic-entry", String(Date.now()));
    window.statusReply();
    delete window.statusReply;
  });
  await expect(check).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem("matic.stop.synthetic-entry"))).not.toBeNull();
  expect(await calls(page)).toEqual([]);

  await advanceEvidenceTime(page, 25_000);
  await check.click();
  await expect.poll(() => page.evaluate(() => !!window.statusReply)).toBe(true);
  await page.evaluate(() => window.statusReply());
  await expect.poll(() => restored.evaluate(el => {
    const { command, rechecking, coherence } = el.getWorkspaceSnapshot();
    return [command, rechecking, coherence];
  })).toEqual(["idle", false, "current"]);
  await expect(check).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("matic.stop.synthetic-entry"))).toBeNull();
  await button(restored, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
});

for (const outcome of ["quiet", "settled claim", "recent claim", "busy", "unavailable", "too slow", "newer Stop", "competing claim", "left Rooms"]) {
  test("packaged room Start checks a long-docked robot before dispatch: " + outcome + " @safety", async ({page}) => {
    const panel = await mount(page);
    await panel.evaluate(el => {
      const hass = el.hass, id = "vacuum.synthetic";
      window.statusReads = 0;
      el.hass = { ...hass, states: { ...hass.states, [id]: { ...hass.states[id], state: "docked",
        last_reported: new Date(Date.now() - 20 * 60_000).toISOString() } }, fetchWithAuth: (url, init) => {
        if (url !== "/api/matic_robot/motion_status/synthetic-entry") return hass.fetchWithAuth(url, init);
        window.statusReads++;
        return new Promise(resolve => { window.statusReply = (quiet, status = 200) =>
          resolve(Response.json({quiet}, {status})); });
      }};
    });
    await button(panel, "Choose rooms").click();
    await panel.getByRole("checkbox", {name:"Kitchen",exact:true}).check();
    const setClaim = age => page.evaluate(age => new Promise((resolve, reject) => {
      const open = indexedDB.open("matic.motion", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("claims");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction("claims", "readwrite");
        tx.onabort = () => { db.close(); reject(tx.error); };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.objectStore("claims").put({at: Date.now() - age, activity: "docked"}, "synthetic-entry");
      };
    }), age);
    if (outcome === "settled claim") await setClaim(120_000);
    if (outcome === "recent claim") await setClaim(0);
    await button(panel, "Clean 1 room").click();
    if (outcome === "recent claim") {
      await expect.poll(() => command(panel)).toBe("failed");
      expect(await page.evaluate(() => window.statusReads)).toBe(0);
      expect(await calls(page)).toEqual([]);
      return;
    }
    await expect.poll(() => page.evaluate(() => window.statusReads), {timeout:2000}).toBe(1);
    expect(await calls(page)).toEqual([]);
    if (outcome === "left Rooms") {
      await page.keyboard.press("Escape");
      await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().workflow)).toBe("none");
    }
    if (outcome === "competing claim") await setClaim(0);
    if (outcome !== "too slow") await page.evaluate(outcome => {
      if (outcome === "newer Stop") localStorage.setItem("matic.stop.synthetic-entry", String(Date.now() + 1));
      window.statusReply(outcome !== "busy", outcome === "unavailable" ? 503 : 200);
    }, outcome);
    if (outcome === "quiet" || outcome === "settled claim") {
      await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
    } else {
      // Leaving the page or a late answer only ends this tap; the others say the robot may be busy.
      await expect.poll(() => command(panel)).toBe(["left Rooms", "too slow"].includes(outcome) ? "idle" : "failed");
      if (["busy", "unavailable"].includes(outcome)) {
        await expect(panel.locator("[data-notice-toast]")).toContainText("Command not sent. Check the robot before sending another.");
        await expect(button(panel, "Check robot status")).toBeEnabled();
      }
      expect(await calls(page)).toEqual([]);
    }
    expect(await page.evaluate(() => window.statusReads)).toBe(1);
  });
}

for (const result of ["quiet", "busy", "newer Stop", "newer claim"]) {
  test("packaged delayed Start refreshes old quiet proof and respects " + result + " @safety", async ({page}) => {
    await page.clock.install();
    const panel = await mount(page);
    await page.evaluate(() => window.__panelFixture.deferNextService());
    await button(panel, "Clean everything").click();
    await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
    await page.reload();
    const restored = await mount(page);
    await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
    await advanceEvidenceTime(page, 25_000);
    await restored.evaluate(el => {
      const hass = el.hass;
      window.statusReads = 0;
      const id = "vacuum.synthetic";
      el.hass = { ...hass, states: { ...hass.states, [id]: { ...hass.states[id],
        last_reported: new Date(Date.now() - 120_000).toISOString() } }, fetchWithAuth: (url, init) => {
        if (!url.startsWith("/api/matic_robot/motion_status/")) return hass.fetchWithAuth(url, init);
        window.statusReads++;
        if (window.statusReads === 1) return Promise.resolve(Response.json({quiet: true}));
        return new Promise(resolve => { window.statusReply = quiet => resolve(Response.json({quiet})); });
      }};
    });
    const check = button(restored, "Check robot status");
    await check.click();
    await expect.poll(() => restored.evaluate(el => {
      const { command, rechecking, coherence } = el.getWorkspaceSnapshot();
      return [command, rechecking, coherence, window.statusReads];
    })).toEqual(["idle", false, "current", 1]);
    await expect(check).toHaveCount(0);
    await advanceEvidenceTime(page, 90_001);
    if (result === "newer claim") {
      await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open("matic.motion", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result, tx = db.transaction("claims", "readwrite");
          tx.onabort = () => { db.close(); reject(tx.error); };
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.objectStore("claims").put({ at: Date.now(), activity: "idle" }, "synthetic-entry");
        };
      }));
    }
    await button(restored, "Clean everything").click();
    if (result === "newer claim") {
      await expect(check).toBeVisible();
      expect(await page.evaluate(() => window.statusReads)).toBe(1);
      expect(await calls(page)).toEqual([]);
      return;
    }
    await expect.poll(() => page.evaluate(() => window.statusReads)).toBe(2);
    expect(await calls(page)).toEqual([]);
    await page.evaluate(outcome => {
      if (outcome === "newer Stop") localStorage.setItem("matic.stop.synthetic-entry", String(Date.now()));
      window.statusReply(outcome !== "busy");
    }, result);
    if (result === "quiet") {
      await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
      const report = state => restored.evaluate((el, state) => {
        const h = el.hass, id = "vacuum.synthetic";
        el.hass = { ...h, states: { ...h.states, [id]: { ...h.states[id], state,
          last_reported: new Date().toISOString() } } };
      }, state);
      await advanceEvidenceTime(page, 1_000);
      await report("cleaning");
      await expect.poll(() => command(restored)).toBe("idle");
      await advanceEvidenceTime(page, 22_000);
      await report("idle");
      // After another command and a fresh HA report, the old proof cannot
      // turn a normal Start into a new (unanswered) robot status read.
      await button(restored, "Clean everything").click();
      await expect.poll(() => calls(page)).toEqual(["clean_room_sequence", "clean_room_sequence"]);
      expect(await page.evaluate(() => window.statusReads)).toBe(2);
    } else {
      await expect(check).toBeVisible();
      expect(await calls(page)).toEqual([]);
    }
  });
}

test("a failed recovery chunk leaves the command hold in place @safety", async ({page}) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/map_studio_v4/chunks/motion-status-*.js", route => route.abort());
  await page.clock.install();
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.reload();
  const restored = await mount(page);
  await expect.poll(() => restored.evaluate(el => el.getWorkspaceSnapshot().coherence)).toBe("current");
  await page.clock.fastForward(25000);
  const blocked = page.waitForEvent("requestfailed", { predicate: request => request.url().includes("/motion-status-") });
  const check = button(restored, "Check robot status");
  await check.click();
  await blocked;
  await expect(check).toBeEnabled();
  await expect(restored.locator(".now-bar").first()).toContainText("Command unconfirmed");
  expect(await calls(page)).toEqual([]);
  expect(errors).toEqual([]);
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
  await expect(clean(second)).toHaveCount(0);
  await directMotion(second,"clean-everything");
  await expect(second.getByRole("button", { name: "Check robot status" })).toBeVisible();
  expect(await other.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
  const reopened = await context.newPage();
  const restored = await mount(reopened);
  await expect(restored.getByRole("button", { name: "Check robot status" })).toBeVisible();
  await expect(clean(restored)).toHaveCount(0);
  expect(await restored.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBe(true);
  expect(await reopened.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

// Hold real read/write transactions behind one transaction in a separate tab.
// Both panels must reach admission before either is allowed to dispatch.
async function barrier(context) {
  const gate = await context.newPage();
  await gate.goto("/");
  await gate.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("matic.motion", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("claims");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("claims", "readwrite");
      const keep = () => {
        if (!window.release) tx.objectStore("claims").get("hold").onsuccess = keep;
      };
      keep();
      resolve();
    };
  }));
  return () => gate.close();
}

const calls = page => page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service));
const button = (panel, name) => panel.getByRole("button", { name, exact: true });
const command = panel => panel.evaluate(el => el.getWorkspaceSnapshot().command);

for (const [active, action, service] of [[false, "Clean everything", "clean_room_sequence"], [true, "Pause", "pause"], ["paused", "Resume", "send_command"]]) test("packaged simultaneous tabs send only one " + action + " @safety", async ({page,context}) => {
  const pages = [page, await context.newPage()];
  const panels = await Promise.all(pages.map(tab => mount(tab, active)));
  const release = await barrier(context);
  await Promise.all(panels.map(panel => button(panel,action).click()));
  await expect.poll(() => Promise.all(panels.map(command))).toEqual(["starting","starting"]);
  expect(await Promise.all(pages.map(calls))).toEqual([[],[]]);
  await release();
  await expect.poll(async () => (await Promise.all(panels.map(command))).sort()).toEqual(["failed","starting"]);
  await expect.poll(async () => (await Promise.all(pages.map(calls))).flat()).toEqual([service]);
});

test("packaged Stop overtakes an unsent Start while another tab holds admission @safety", async ({page,context}) => {
  const panel = await mount(page);
  const release = await barrier(context);
  await button(panel,"Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await button(panel,"Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await release();
  await page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open("matic.motion");
    open.onsuccess = () => {
      const tx = open.result.transaction("claims", "readwrite");
      tx.objectStore("claims").get("hold");
      tx.oncomplete = resolve.bind(null,true);
    };
  }));
  expect(await calls(page)).toEqual(["stop_intelligent_cleaning"]);
  expect(await command(panel)).toBe("settling");
  await page.reload();
  const restored = await mount(page);
  await expect(button(restored,"Clean everything")).toHaveCount(0);
  expect(await restored.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBe(true);
  await expect(button(restored,"Check robot status")).toBeVisible();
  expect(await calls(page)).toEqual([]);
});

for (const reply of ["late","lost","reload"]) test("packaged Stop after dispatch preserves intent with " + reply + " Start reply @safety", async ({page}) => {
  await page.clock.install();
  let panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(panel,"Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  if (reply === "reload") {
    await page.reload();
    panel = await mount(page);
    await expect(button(panel,"Check robot status")).toBeVisible();
  }
  await button(panel,"Stop cleaning").click();
  const expected = reply === "reload" ? ["stop_intelligent_cleaning"] : ["clean_room_sequence","stop_intelligent_cleaning"];
  await expect.poll(() => calls(page)).toEqual(expected);
  if (reply === "late") await page.evaluate(() => window.__panelFixture.releaseService());
  await expect.poll(() => command(panel)).toBe("settling");
  await page.clock.fastForward(22000);
  expect(await calls(page)).toEqual(expected);
  await expect(button(panel,"Clean everything")).toHaveCount(0);
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBe(true);
  await page.reload();
  panel = await mount(page);
  await expect(button(panel,"Check robot status")).toBeVisible();
  await expect(button(panel,"Clean everything")).toHaveCount(0);
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBe(true);
  expect(await calls(page)).toEqual([]);
});

test("packaged Stop in another tab cancels a Start waiting for admission @safety", async ({page, context}) => {
  const panel = await mount(page);
  const observer = await context.newPage();
  const active = await mount(observer,true);
  const release = await barrier(context);
  await button(panel,"Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await button(active,"Stop cleaning").click();
  await expect.poll(() => calls(observer)).toEqual(["stop_intelligent_cleaning"]);
  await release();
  await expect.poll(() => command(panel)).toBe("failed");
  expect(await calls(page)).toEqual([]);
});

test("packaged admission timeout says nothing was sent and sends only the next tap @safety", async ({page, context}) => {
  const panel = await mount(page);
  const release = await barrier(context);
  await page.bringToFront();
  const active = () => panel.evaluate(el => el.getWorkspaceSnapshot().pageActive);
  await expect.poll(active).toBe(true);
  await button(panel,"Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await expect.poll(() => command(panel), {timeout:7000}).toBe("idle");
  await expect(panel.locator("[data-notice-toast]")).toContainText("Command not sent. Try again.");
  await expect(panel.locator(".now-bar").first()).not.toContainText("Command unconfirmed");
  await expect(button(panel,"Check robot status")).toHaveCount(0);
  expect(await panel.evaluate(el => el.getWorkspaceSnapshot().unconfirmedStart)).toBeFalsy();
  expect(await calls(page)).toEqual([]);
  await release();
  // The separate IndexedDB tab may have changed the panel’s visibility.
  // Tap again only after normal foreground reads are admitted again.
  await page.bringToFront();
  await expect.poll(active).toBe(true);
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
});

test("a tap whose admission code loads too slowly is not sent, then or later @safety", async ({page}) => {
  let load;
  const held = new Promise(resolve => { load = resolve; });
  await page.route("**/map_studio_v4/chunks/motion-reservation-*.js", async route => { await held; await route.continue(); });
  const panel = await mount(page);
  await button(panel,"Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await expect.poll(() => command(panel), {timeout:7000}).toBe("idle");
  await expect(panel.locator("[data-notice-toast]")).toContainText("Command not sent. Try again.");
  const loaded = page.waitForResponse(/motion-reservation-/);
  load();
  await (await loaded).finished();
  expect(await calls(page)).toEqual([]);
  await button(panel,"Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
});

test("packaged a floor change cancels a Start during admission @safety", async ({page, context}) => {
  const panel = await mount(page);
  const release = await barrier(context);
  await button(panel, "Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await panel.evaluate(async el => {
    const {entries} = await (await el.hass.fetchWithAuth("/api/matic_robot/slam_entries")).json();
    window.__panelFixture.setCatalogEntries(entries.map(entry => ({
      ...entry, selected_floor_ordinal: 2, map_floor_ordinal: 2,
    })));
    el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(new CustomEvent("matic-workspace-action", {
      detail: {id:"recheck-status"}, bubbles:true, composed:true,
    }));
  });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().resources.entry?.mapFloorOrdinal)).toBe(2);
  await release();
  await expect.poll(() => command(panel)).not.toBe("starting");
  expect(await calls(page)).toEqual([]);
});

test("packaged stale idle in a second tab cannot override a lost Stop after 15 seconds @safety", async ({page,context}) => {
  const other = await context.newPage();
  await other.clock.install();
  const idle = await mount(other);
  const active = await mount(page,true);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(active,"Stop cleaning").click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  await other.clock.fastForward(25000);
  await expect(button(idle,"Clean everything")).toHaveCount(0);
  await directMotion(idle,"clean-everything");
  await expect(button(idle,"Check robot status")).toBeVisible();
  await button(idle,"Check robot status").click();
  await expect(idle.getByText(/No new robot status/).first()).toBeVisible();
  expect(await calls(other)).toEqual([]);
  await other.clock.fastForward(22000);
  await idle.evaluate(el => {
    const states = structuredClone(el.hass.states);
    states["vacuum.synthetic"].last_reported = new Date().toISOString();
    el.hass = {...el.hass,states};
  });
  await button(idle,"Check robot status").click();
  await expect(button(idle,"Clean everything")).toBeEnabled();
  expect(await calls(other)).toEqual([]);
});

test.describe("narrow touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("packaged narrow room settings keep their room name visible @mobile", async ({page}) => {
    const panel = await mount(page);
    await button(panel,"Choose rooms").tap();
    await panel.getByRole("checkbox",{name:"Kitchen"}).check();
    await button(panel,"Settings for Kitchen").tap();
    const name = panel.locator(".room-identity .ms-row__title").filter({hasText:"Kitchen"}).first();
    await expect(name).toBeInViewport({ratio:0.95});
    const mode = panel.getByRole("combobox",{name:"Cleaning mode for Kitchen"});
    await mode.focus();
    await expect(name).toBeInViewport({ratio:0.95});
    await page.screenshot({path:test.info().outputPath("kitchen-open.png")});
  });
});

// The tab that loses remembers the winner's claim as a start it can't confirm.
// A slow winner sees that mark before its own admission returns, and hears of
// it before its claim commits when the storage event is quick.
for (const [name, heard, later, sent] of [
  ["keeps its claim when the tab that lost marks it first", false, 0, true],
  ["keeps its claim when it hears of that mark before the claim commits", true, 0, true],
  ["yields to another start's mark before the claim commits", true, 1, false],
]) test(`packaged Start ${name} @safety`, async ({page}) => {
  const panel = await mount(page);
  await page.evaluate(([heard, later]) => {
    const { userKey, entryKey } = document.body.lastElementChild.getWorkspaceSnapshot().owner;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (claim, robot) {
      if (this.name === "claims") {
        const key = "matic.start." + JSON.stringify([userKey, entryKey]), newValue = String(claim.at + later);
        localStorage.setItem(key, newValue);
        if (heard) window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      }
      return put.call(this, claim, robot);
    };
  }, [heard, later]);
  await button(panel, "Clean everything").click();
  await expect.poll(() => command(panel)).toBe(sent ? "starting" : "failed");
  await expect.poll(() => calls(page)).toEqual(sent ? ["clean_room_sequence"] : []);
});

for (const [left, right] of [[true,"paused"], [false,true]]) {
  test("packaged conflicting stale tabs serialize " + (left ? "Pause versus Resume" : "Start versus Pause") + " @safety", async ({page,context}) => {
    const other = await context.newPage();
    const a = await mount(page,left), b = await mount(other,right);
    const release = await barrier(context);
    await Promise.all([button(a,left ? "Pause" : "Clean everything").click(),button(b,left ? "Resume" : "Pause").click()]);
    await expect.poll(() => Promise.all([command(a),command(b)])).toEqual(["starting","starting"]);
    await release();
    await expect.poll(async () => (await Promise.all([command(a),command(b)])).sort()).toEqual(["failed","starting"]);
    expect([...(await calls(page)),...(await calls(other))]).toHaveLength(1);
  });
}

for (const reply of ["accepted","delayed","lost"]) test("packaged stale Resume after " + reply + " Pause needs a new report even after reload @safety", async ({page,context}) => {
  const other = await context.newPage();
  await other.clock.install();
  const active = await mount(page,true);
  let paused = await mount(other,"paused");
  if (reply !== "accepted") await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(active,"Pause").click();
  await expect.poll(() => calls(page)).toEqual(["pause"]);
  await other.clock.fastForward(30000);
  await expect(button(paused,"Resume")).toBeDisabled();
  await directMotion(paused,"resume");
  await expect.poll(() => command(paused)).toBe("failed");
  expect(await calls(other)).toEqual([]);
  if (reply === "delayed") await page.evaluate(() => window.__panelFixture.releaseService());
  await other.reload();
  paused = await mount(other,"paused");
  await expect.poll(() => command(paused)).toBe("failed");
  expect(await calls(other)).toEqual([]);
  await paused.evaluate(el => {
    const states = structuredClone(el.hass.states);
    states["vacuum.synthetic"].last_reported = new Date().toISOString();
    el.hass = {...el.hass,states};
  });
  await expect(button(paused,"Resume")).toBeEnabled();
  await button(paused,"Resume").click();
  await expect.poll(() => calls(other)).toEqual(["send_command"]);
  expect(await calls(page)).toEqual(["pause"]);
});

test("packaged changed run cancels a waiting Pause without consuming a claim @safety", async ({page,context}) => {
  await page.clock.install();
  const panel = await mount(page,true);
  const run = () => panel.evaluate(el => el.getWorkspaceSnapshot().resources.queue.value?.runId);
  await expect.poll(run).toBe(null);
  const release = await barrier(context);
  await button(panel,"Pause").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await page.evaluate(() => {
    window.__queueReply = { entry_id:"synthetic-entry",run_id:"next-run",source:"robot",current_room_id:"room-a",areas:[],
      steps:[{name:"Kitchen",id:"room-a",kind:"room",position:"current",source:"robot",cleaning_mode:null,coverage_setting:null}] };
  });
  await page.clock.fastForward(2100);
  await expect.poll(run).toBe("next-run");
  await release();
  await expect.poll(() => command(panel)).toBe("idle");
  expect(await calls(page)).toEqual([]);
  await button(panel,"Pause").click();
  await expect.poll(() => calls(page)).toEqual(["pause"]);
});

test("packaged robot replacement retires a waiting Start @safety", async ({page,context}) => {
  const panel = await mount(page);
  const release = await barrier(context);
  await button(panel,"Clean everything").click();
  await expect.poll(() => command(panel)).toBe("starting");
  await panel.evaluate(el => {
    el.hass = {...el.hass,states:{"vacuum.second":{state:"idle",attributes:{matic_entry_id:"synthetic-entry-b"}}}};
  });
  await expect.poll(() => panel.evaluate(el => el.getWorkspaceSnapshot().selection.entryId)).not.toBe("synthetic-entry");
  await release();
  await expect.poll(() => command(panel)).not.toBe("starting");
  expect(await calls(page)).toEqual([]);
});

for (const [action, activity, service] of [["Pause", true, "pause"], ["Resume", "paused", "send_command"]]) {
  test("packaged failed storage leaves no unsent " + action + " claim @safety", async ({page}) => {
    const panel = await mount(page, activity);
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith("matic.toggle.")) {
          Storage.prototype.setItem = original;
          throw new DOMException("Full", "QuotaExceededError");
        }
        return original.call(this, key, value);
      };
    });
    await button(panel, action).click();
    await expect.poll(() => command(panel)).toBe("idle");
    expect(await calls(page)).toEqual([]);
    await button(panel, action).click();
    await expect.poll(() => calls(page)).toEqual([service]);
  });

  test("packaged lost " + action + " locks immediately on reload before any retry @safety", async ({page}) => {
    await page.clock.install();
    const panel = await mount(page, activity);
    await page.evaluate(() => window.__panelFixture.deferNextService());
    await button(panel, action).click();
    await expect.poll(() => calls(page)).toEqual([service]);
    await page.reload();
    const restored = await mount(page, activity);
    await expect(button(restored, action)).toBeDisabled();
    await expect(button(restored, "Stop cleaning")).toBeEnabled();
    await button(restored, "Check robot status").click();
    await expect(restored.locator("[data-notice-slot]")).toContainText(
      "No new robot status. Check the robot before sending another command.");
    await expect(button(restored, "Stop cleaning")).toBeEnabled();
    await page.clock.fastForward(25000);
    await expect(button(restored, action)).toBeDisabled();
    await restored.evaluate(el => {
      const states = structuredClone(el.hass.states);
      states["vacuum.synthetic"].last_reported = new Date().toISOString();
      el.hass = {...el.hass, states};
    });
    await expect(button(restored, action)).toBeEnabled();
    expect(await calls(page)).toEqual([]);
  });
}

test("packaged view preference survives page hide before the camera save timer", async ({page}) => {
  await page.clock.install();
  const panel = await mount(page);
  await panel.locator("[data-map-menu]").click();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await button(panel,"2D rooms").evaluate(el => el.click());
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("matic-map-studio:v4:synthetic-admin")));
  expect(saved).toMatchObject({ view: "top", appearance: "rooms" });
  expect(await calls(page)).toEqual([]);
});

test("packaged narrow recovery keeps only status and Stop after reload @mobile @safety", async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.emulateMedia({colorScheme: "dark"});
  const panel = await mount(page);
  await page.evaluate(() => window.__panelFixture.deferNextService());
  await button(panel, "Clean everything").click();
  await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
  await page.reload();
  const restored = await mount(page);
  const check = button(restored, "Check robot status");
  const stop = button(restored, "Stop cleaning");
  await expect(check).toBeEnabled();
  await expect(stop).toBeEnabled();
  await expect(check).toBeInViewport({ratio: 0.99});
  await expect(stop).toBeInViewport({ratio: 0.99});
  await expect(restored.locator(".clean-bar, [data-notice-slot] button")).toHaveCount(0);
  await expect(restored.locator("[data-notice-toast]")).toBeHidden();
  await expect(restored.locator("[data-notice-slot]")).toHaveText("Check the robot before sending another command.");
  await page.screenshot({path:test.info().outputPath("command-recovery.png")});
  await check.click();
  await expect(restored.locator("[data-notice-slot]")).toContainText("No new robot status");
  await expect(restored.locator(".clean-bar")).toHaveCount(0);
  await restored.locator("[data-notice-slot] button").click();
  await expect(restored.locator("[data-notice-slot]")).toHaveText("Check the robot before sending another command.");
  await expect(restored.locator(".clean-bar")).toHaveCount(0);
  await expect(check).toBeEnabled();
  await expect(stop).toBeEnabled();
  expect(await calls(page)).toEqual([]);
  await stop.click();
  await expect.poll(() => calls(page)).toEqual(["stop_intelligent_cleaning"]);
  // The robot stands idle, so all that Stop can still do is send it home.
  await expect(restored.locator(".now-bar").first()).toContainText("Returning to the dock");
  await expect(restored.locator(".clean-bar")).toHaveCount(0);
});

for (const activity of ["cleaning", "paused"]) {
  test(`unconfirmed Stop keeps ${activity} read-only across dismissal and reload @safety`, async ({page}) => {
    await page.clock.install();
    const home = await mount(page);
    await button(home, "Clean everything").click();
    await expect.poll(() => calls(page)).toEqual(["clean_room_sequence"]);
    await expect(home.locator(".clean-bar")).toHaveCount(0);
    await button(home,"Stop cleaning").click();
    await expect.poll(() => calls(page)).toEqual(["clean_room_sequence","stop_intelligent_cleaning"]);
    await expect(home.locator(".clean-bar")).toHaveCount(0);
    await page.clock.fastForward(22000);
    await expect(button(home, "Check robot status")).toBeEnabled();
    await page.reload();
    const panel = await mount(page, activity);
    const check = button(panel, "Check robot status");
    await expect(check).toBeEnabled();
    await expect(panel.locator(".now-bar").first()).toContainText("Command unconfirmed");
    await expect(button(panel, "Stop cleaning")).toBeEnabled();
    await check.click();
    await panel.locator("[data-notice-slot] button").click();
    await expect(panel.locator("[data-notice-slot]")).toHaveText("Check the robot before sending another command.");
    if (activity === "cleaning") {
      await expect(panel.locator(".queue [data-queue-kind]")).toHaveCount(2);
      await panel.locator(".queue [data-queue-kind]").first().click();
      await expect(panel.locator(".queue :is(button,select,input)")).toHaveCount(0);
    }
    await panel.evaluate(el => {
      const shell = el.shadowRoot.querySelector("matic-map-shell-v4");
      const s = el.getWorkspaceSnapshot();
      const scope = { ownerUserKey: s.owner?.userKey ?? null, ownerEntryKey: s.owner?.entryKey ?? null,
        entryId: s.selection.entryId, floorId: s.selection.floorId, generation: s.generation,
        catalog: s.resources.plans.value, revision: s.queueScopeRevision };
      for (const change of ["skip_room","clean_room_next","clean_room_again"]) {
        const detail = {id:"change-queue",change,kind:"room",targetId:"room-a",name:"Kitchen",
          cleaningMode:"mop",coverageSetting:"quick",scope};
        shell.dispatchEvent(new CustomEvent("matic-workspace-action",{detail,bubbles:true,composed:true}));
      }
      for (const id of ["pause","resume","clean-everything"])
        shell.dispatchEvent(new CustomEvent("matic-workspace-action", {detail:{id}, bubbles:true, composed:true}));
    });
    await page.clock.fastForward(3000);
    await expect(check).toBeEnabled();
    expect(await calls(page)).toEqual([]);
    await reportCurrentVacuum(panel);
    await expect(check).toHaveCount(0);
    if (activity === "cleaning") {
      await openQueueChanges(panel);
      await expect(panel.locator(".queue select").first()).toBeEnabled();
    }
    expect(await calls(page)).toEqual([]);
  });
}

async function directMotion(panel, id) {
  await panel.evaluate((el, id) => el.shadowRoot.querySelector("matic-map-shell-v4").dispatchEvent(
    new CustomEvent("matic-workspace-action", {detail:{id}, bubbles:true, composed:true})), id);
}

for (const stop of [false,true]) test("packaged pre-opened queue locks proactively after another tab sends " + (stop ? "Stop" : "Start") + " @safety", async ({page, context}) => {
  const panel = await mount(page,true);
  await openQueueChanges(panel);
  const skip = panel.locator(".queue").getByRole("button", {name:/^Skip/}).first();
  await expect(skip).toBeEnabled();
  const other = await context.newPage();
  const sender = await mount(other,stop);
  await other.evaluate(() => window.__panelFixture.deferNextService());
  await button(sender,stop ? "Stop cleaning" : "Clean everything").click();
  await expect.poll(() => calls(other)).toEqual([stop ? "stop_intelligent_cleaning" : "clean_room_sequence"]);
  await expect(button(panel,"Check robot status")).toBeEnabled();
  await expect(button(panel,"Pause")).toBeDisabled();
  await expect(button(panel,"Stop cleaning")).toBeEnabled();
  await expect(panel.locator(".queue select")).toHaveCount(0);
  await expect(skip).toHaveCount(0);
  await directMotion(panel,"pause");
  expect(await calls(page)).toEqual([]);
  await other.close();
  await expect(button(panel,"Pause")).toBeDisabled();
  await reportCurrentVacuum(panel);
  await expect(skip).toBeEnabled();
  expect(await calls(page)).toEqual([]);
});

test("packaged stale queue editor blocks Skip even if storage events are delayed @safety", async ({page, context}) => {
  await page.addInitScript(() => window.addEventListener("storage", e => e.stopImmediatePropagation(), true));
  const panel = await mount(page,true);
  await openQueueChanges(panel);
  const skip = panel.locator(".queue").getByRole("button", {name:/^Skip/}).first();
  await expect(skip).toBeEnabled();
  const other = await context.newPage();
  const sender = await mount(other,true);
  await other.evaluate(() => window.__panelFixture.deferNextService());
  await button(sender,"Stop cleaning").click();
  await expect.poll(() => calls(other)).toEqual(["stop_intelligent_cleaning"]);
  await expect(skip).toBeEnabled();
  await skip.click();
  await expect(button(panel,"Check robot status")).toBeEnabled();
  await expect(panel.locator(".queue select")).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
});

for (const delayed of [false, true]) test(`packaged Go to room requires fresh arrival at the requested room after ${delayed ? "timeout" : "dispatch"} @safety`, async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Kitchen" }).click();
  await page.evaluate(() => window.__panelFixture.deferNextServiceResponse());
  await panel.getByRole("button", { name: "Go to room", exact: true }).click();
  const calls = () => page.evaluate(() => window.__panelFixture.serviceCalls.filter(c => c.service === "go_to_room").length);
  await expect.poll(calls).toBe(1);
  const report = (room, age = 0) => panel.evaluate((element, { room, age }) => {
    const h = element.hass, now = new Date().toISOString();
    element.hass = { ...h, states: { ...h.states,
      "vacuum.synthetic": { ...h.states["vacuum.synthetic"], state: "idle", last_reported: now },
      "sensor.synthetic_current_room": { state: room, last_reported: new Date(Date.now() - age).toISOString(),
        attributes: { matic_entry_id: "synthetic-entry", matic_metric: "current_area" } },
    } };
  }, { room, age });
  const snapshot = () => panel.evaluate(element => element.getWorkspaceSnapshot());
  if (delayed) await page.clock.fastForward(120_000);
  // In the timeout case the room reading is newer than dispatch but stale.
  await report("the Kitchen", delayed ? 95_000 : 60_000);
  await expect.poll(snapshot).toMatchObject({ currentArea: "the Kitchen", unconfirmedStart: true });
  await report("Office");
  await expect.poll(snapshot).toMatchObject({ currentArea: "Office", unconfirmedStart: true });
  await report("the Kitchen");
  await expect.poll(snapshot).toMatchObject({ currentArea: "the Kitchen", command: "idle", unconfirmedStart: false });
  await page.evaluate(() => window.__panelFixture.rejectService());
  await page.clock.fastForward(22_000);
  await expect.poll(snapshot).toMatchObject({ command: "idle", unconfirmedStart: false });
  expect(await calls()).toBe(1);
});
