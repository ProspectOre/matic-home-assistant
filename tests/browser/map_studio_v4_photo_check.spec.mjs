import { expect, test } from "@playwright/test";

import { GALLERY, mountPanel, openPhotos, photoActions, shot } from "./map_studio_v4_photo_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// A photo check in Matic Map: choosing its stops, starting, following and stopping it, and what it brings back.

test("check excludes private rooms and other floors, bounds turns and requires explicit AI consent", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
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
      { room: "Kitchen", analysis: { summary: "Door looks closed." } },
    ] }] } };
  });
  await run.click();
  await expect(controls.locator(".result li")).toHaveText("Kitchen Door looks closed.");
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([{
    domain: "matic_robot", service: "run_photo_tour", target: { entity_id: "vacuum.synthetic" },
    data: { stops: [{ room: "r1" }, { viewpoint: "v1", look_around: 4 }], report_failures: true,
      question: "Is the back door closed?", ai_task_entity_id: "ai_task.test" },
  }]);
});

test("a finished check drops a photo that is deleted, and closes with its last one", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  const ids = GALLERY.albums.find(({ photos }) => photos.length > 1).photos.slice(0, 2).map(({ photo_id: id }) => id);
  await page.evaluate((photos) => {
    window.__tourResponse = { robots: [{ entity_id: "vacuum.synthetic", photos: photos.map((id, index) => ({ room: `Stop ${index + 1}`, photo_id: id })) }] };
  }, ids);
  await controls.getByRole("button", { name: "Start check" }).click();
  const rows = controls.locator(".result li");
  await expect(rows).toHaveText(["Stop 1", "Stop 2"]);
  const viewer = page.getByRole("dialog");
  for (const left of [["Stop 2"], []]) {
    await rows.first().getByRole("button").click();
    await viewer.getByRole("button", { name: "Delete photo" }).click();
    await viewer.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(rows).toHaveText(left);
    const close = viewer.getByRole("button", { name: "Close", exact: true });
    if (await close.isVisible()) await close.click();
  }
  await expect(controls.getByRole("heading", { name: "Check finished" })).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoDeletes)).toEqual(ids);
});

for (const then of ["the check finishes", "the check ends early", "Photos is opened again"]) test(`a photo deleted from a running check stays out once ${then}`, async ({ page }) => {
  const early = then === "the check ends early";
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  const [gone, kept] = GALLERY.albums.find(({ photos }) => photos.length > 1).photos.map(({ photo_id: id }) => id);
  await page.evaluate(([first, second, ended]) => {
    window.__tourResponse = new Promise((resolve) => {
      window.__finishCheck = () => resolve({ robots: [{ entity_id: "vacuum.synthetic", ...(ended
        ? { error: { reason: "photo_tour_robot_busy" }, photos: [{ room: "Kitchen", photo_id: first }] }
        : { photos: [{ room: "Kitchen", photo_id: first }, { room: "Hall", photo_id: second }] }) }] });
    });
    // The controls are read once more before the start, so the check shows as running just after it.
    const calls = window.__panelFixture.serviceCalls;
    const poll = setInterval(() => {
      if (!calls.length) return;
      clearInterval(poll);
      Object.assign(window.__photoControls, { running: true, progress: { id: "active", phase: "visiting", current: "Hall", next: null, saved: 1, total: 2,
        route: null, stops: [{ name: "Kitchen", state: "saved", photos: [first] }, { name: "Hall", state: "now", photos: [] }] } });
    }, 10);
  }, [gone, kept, early]);
  await controls.getByRole("button", { name: "Start check" }).click();
  const live = controls.locator(".live .thumb");
  await live.click();
  const viewer = page.getByRole("dialog");
  await viewer.getByRole("button", { name: "Delete photo" }).click();
  await viewer.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(live).toHaveCount(0);
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  if (then === "Photos is opened again") {
    const panel = page.locator("[data-test-panel=true]");
    await spaceTab(panel, "Home").click();
    await openPhotos(panel);
    await expect(controls.locator(".live .stops li")).toHaveCount(2);
    await expect(live).toHaveCount(0);
    expect(await page.evaluate(() => window.__photoDeletes)).toEqual([gone]);
    return;
  }
  await page.evaluate(() => { Object.assign(window.__photoControls, { running: false, progress: null }); window.__finishCheck(); });
  if (early) await expect(controls.getByRole("heading", { name: "Check ended early" })).toBeFocused();
  await expect(controls.locator(".result li")).toHaveText(early ? [] : ["Hall"]);
  expect(await page.evaluate(() => window.__photoDeletes)).toEqual([gone]);
});

test("Start says why it is off until the stops and any AI question are ready", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  const start = controls.getByRole("button", { name: "Start check" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Can't start until you add a stop.");
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await expect(start).toBeEnabled();
  await expect(start).toHaveAccessibleDescription("");
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  await expect(start).toHaveAccessibleDescription("Can't start until you write a question for the AI task.");
  await controls.getByRole("textbox", { name: "Question" }).fill("Is the door closed?");
  await expect(start).toHaveAccessibleDescription("Can't start until you allow sharing photos with the AI task.");
  await controls.getByRole("checkbox").check();
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a check started here tracks each stop, puts each photo in its stop and keeps them in the result", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("[data-test-panel=true]");
  const gallery = panel.locator("matic-photo-gallery-v4");
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await page.evaluate(() => {
    window.__tourResponse = new Promise(resolve => { window.__finishTour = resolve; });
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  const stops = controls.locator(".live li");
  await page.evaluate(() => Object.assign(window.__photoControls, { running: true,
    progress: { id: "tour-2", phase: "visiting", saved: 1, total: 2, current: "Hall", next: null, route: "Morning check",
      stops: [{ name: "Kitchen", state: "saved", photos: ["p2"] }, { name: "Study", state: "missed", photos: [] }, { name: "Hall", state: "now", photos: [] }] } }));
  await expect(stops).toHaveText(["Kitchen Saved", "Study Missed", "3 Hall Now"]);
  await expect(controls.locator(".live .label")).toContainText("Morning check");
  await expect(stops.nth(2)).toHaveAttribute("aria-current", "step");
  // A check that ends early finishes with a stop unsaved, and only the saved one is marked.
  await page.evaluate(() => {
    window.__photoControls.progress.phase = "requesting_dock";
    window.__photoControls.progress.stops[2].state = "waiting";
  });
  await expect(stops.nth(2)).toHaveText("3 Hall");
  await expect(stops.nth(2)).not.toHaveAttribute("aria-current", "step");
  await expect(controls).toHaveAttribute("live", "");
  expect(await controls.evaluate(el => getComputedStyle(el).position)).toBe("sticky");
  // The card holds the check's photos, so its album is not repeated below.
  await expect(gallery.locator(".shot")).toHaveCount(1);
  await expect(stops.nth(0).locator("img")).toBeVisible();
  const thumb = controls.getByRole("button", { name: "Open the photo of Kitchen" });
  await thumb.click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
  await gallery.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(thumb).toBeFocused();
  await page.evaluate(() => {
    Object.assign(window.__photoControls, { running: false, progress: null });
    window.__finishTour({ robots: [{ entity_id: "vacuum.synthetic", photos: [{ room: "Kitchen", photo_id: "p2" }, { room: "Hall", photo_id: "p3", analysis_error: "photo_tour_ai_failed" }],
      missed: [{ room: "Study", reason: "photo_tour_no_arrival" }, { room: "Den", reason: "photo_tour_no_photo" }] }] });
  });
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  await expect(controls.locator(".result li")).toHaveText(["Kitchen", "Hall No answer from the AI task.",
    "Study The robot couldn't get there.", "Den No photo arrived."]);
  await expect(controls.locator(".result .label")).toHaveText("2 photos");
  await expect(gallery.locator(".shot")).toHaveCount(1);
  await expect(controls).not.toHaveAttribute("live", "");
  await controls.getByRole("button", { name: "Open the photo of Hall" }).click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Hall · /);
  await gallery.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  // Dismissing the result puts its album back among the others.
  await controls.getByRole("button", { name: "Dismiss message" }).click();
  await expect(gallery.locator(".shot")).toHaveCount(3);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour"]);
});

test("a check that ends early keeps its photos on screen and says why it ended", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    window.__tourResponse = Promise.resolve({ robots: [{ entity_id: "vacuum.synthetic", missed: [],
      photos: [{ room: "Kitchen", photo_id: "p2" }], error: { reason: "photo_tour_robot_busy" } }] });
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByRole("heading", { name: "Check ended early" })).toBeFocused();
  await expect(controls.getByText(/The robot is busy with another task/)).toBeVisible();
  await controls.getByRole("button", { name: "Open the photo of Kitchen" }).click();
  await expect(page.locator("[data-test-panel=true]").getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
});

test("Stop check remains available during the service wait and never repeats the check", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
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
    window.__photoControls.progress = {id:"active", phase:"visiting", current:"Kitchen", next:null, saved:0, total:1, route:null, stops:[{name:"Kitchen",state:"now", photos: [] }]};
  });
  await expect(controls.getByRole("progressbar")).toHaveAttribute("aria-valuenow","0");
  await expect(controls.getByRole("status")).toHaveText("Kitchen");
  await controls.getByRole("button", { name: "Stop check" }).click();
  await expect(controls.getByText("Check stopped.")).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour", "stop"]);
});

test("check caps a twelve-photo route and unlocking a stop restores the picker", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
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
  await controls.getByRole("button", { name: "Back to Photos" }).click();
  await expect(controls.getByRole("button", { name: "New photo check" })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("browser Back takes the arrow's step through Photos, and leaves no dead entry behind", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("matic-map-panel-v0-4-0");
  const start = controls.getByRole("button", { name: "New photo check" });
  const heading = (name) => controls.getByRole("heading", { name, exact: true });
  const workflow = () => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow);
  const entry = () => page.evaluate(() => [history.length, history.state?.maticPage ?? 0]);
  await start.click();
  await expect(heading("Photo check")).toBeVisible();
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await expect(heading("Photo privacy")).toBeVisible();
  await page.goBack();
  await expect(heading("Photo check")).toBeVisible();
  await page.goBack();
  await expect(start).toBeVisible();
  expect(await workflow()).toBe("photos");
  // The arrow takes the entry with it.
  await start.click();
  await controls.getByRole("button", { name: "Back to Photos" }).click();
  await expect.poll(async () => (await entry())[1]).toBe(0);
  // So does another space.
  await start.click();
  await expect.poll(async () => (await entry())[1]).toBe(1);
  await spaceTab(panel, "Plans").click();
  await expect.poll(async () => (await entry())[1]).toBe(0);
  expect(await workflow()).toBe("plans");
});

test("the Photos tab leaves every page of Photos at once", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("matic-map-panel-v0-4-0");
  const start = controls.getByRole("button", { name: "New photo check" });
  await start.click();
  await controls.getByRole("button", { name: "Photo privacy" }).click();
  await expect(controls.getByRole("heading", { name: "Photo privacy", exact: true })).toBeVisible();
  await spaceTab(panel, "Photos").click();
  await expect(start).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.maticPage ?? 0)).toBe(0);
});

test("browser Back leaves Photos while a check from the builder runs", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => { window.__tourResponse = new Promise(() => {}); });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls).toHaveAttribute("live", "");
  await expect.poll(() => page.evaluate(() => history.state?.maticPage ?? 0)).toBe(0);
  // Escape isn't kept from the rest of the page either.
  await page.evaluate(() => window.addEventListener("keydown", (event) => { window.__escaped = event.key; }, { once: true }));
  await controls.getByRole("button", { name: "Stop check" }).press("Escape");
  expect(await page.evaluate(() => window.__escaped)).toBe("Escape");
  // As from Photos' first page: the entry before Matic Map.
  await page.goBack();
  await expect(page).toHaveURL("about:blank");
});

test("Start still says why it is off after the open save form loses its last stop", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByRole("button", { name: "Save route" }).click();
  await controls.getByRole("button", { name: "Remove stop 1" }).click();
  await expect(controls.getByRole("button", { name: "Start check" })).toBeDisabled();
  await expect(controls.getByText("Can't start until you add a stop.")).toBeVisible();
});

test("Photos resumes a check, updates saved shots and refuses to stop a replacement check", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {
      revision:"v", vacuum:"vacuum.synthetic", button:"button.snap", rooms:{r1:"Kitchen"},
      tasks:{}, allowed:true, blocked:[], seconds:900, wait:0, running:true,
      progress:{id:"one",phase:"visiting",saved:1,total:3,current:"Kitchen",next:"Hall",
        route:null,stops:[{name:"Kitchen",state:"now", photos: [] },{name:"Hall",state:"waiting", photos: [] }]},
    };
  });
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const progress = actions.getByRole("progressbar", {name:"Photos saved"});
  await expect(progress).toHaveAttribute("aria-valuenow","1");
  await expect(actions.locator(".live li")).toHaveText(["1 Kitchen Now", "2 Hall"]);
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

const save = async (controls, name) => {
  await controls.getByRole("button", { name: "Save route" }).click();
  await controls.getByLabel("Route name").fill(name);
  await controls.getByRole("button", { name: "Save", exact: true }).click();
  await expect(controls.getByText(/^Route saved\./)).toBeVisible();
};

test("a route is saved in Home Assistant without the AI question, then renamed, changed and deleted", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("New photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("v:v1");
  await controls.getByLabel("Photos at this viewpoint").selectOption("3");
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  await controls.getByRole("textbox", {name:"Question",exact:true}).fill("Private question");
  await controls.getByRole("checkbox").check();
  await save(controls, "Morning check");
  const routes = "/api/matic_robot/photo_gallery/synthetic-entry/routes";
  expect(await page.evaluate(() => window.__routeWrites)).toEqual([{ method: "POST", path: routes,
    body: { name: "Morning check", stops: [{ room: "r1" }, { viewpoint: "v1", look_around: 3 }] } }]);
  // Nothing changed since, so there is nothing to save again.
  await expect(button("Update route")).toHaveCount(0);
  await button("Rename").click();
  await controls.getByLabel("Route name").fill("Front rooms");
  await button("Save").click();
  await expect(controls.getByText("Route updated.")).toBeVisible();
  await expect(controls.getByRole("heading", { name: "Front rooms" })).toBeVisible();
  await button("Back to Photos").click();
  await expect(controls.locator(".saved-route")).toHaveText(/Front rooms\s*Kitchen, Back door\s*Start/);

  await button("Edit Front rooms").click();
  await expect(controls.getByLabel("Photos at this viewpoint")).toHaveValue("3");
  await button("Remove stop 2").click();
  await button("Update route").click();
  await button("Save").click();
  await expect(controls.getByText("Route updated.")).toBeVisible();
  await button("Delete route").click();
  await expect(button("Keep")).toBeFocused();
  await button("Delete route").click();
  await expect(controls.getByText("Front rooms was deleted.")).toBeVisible();
  await expect(controls.locator(".saved-route")).toHaveCount(0);
  expect((await page.evaluate(() => window.__routeWrites)).slice(1)).toEqual([
    { method: "PUT", path: `${routes}/route-1`, body: { name: "Front rooms", stops: [{ room: "r1" }, { viewpoint: "v1", look_around: 3 }] } },
    { method: "PUT", path: `${routes}/route-1`, body: { name: "Front rooms", stops: [{ room: "r1" }] } },
    { method: "DELETE", path: `${routes}/route-1`, body: null },
  ]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Start on a saved route runs it by its ID and leaves no last check behind", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("New photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await save(controls, "Morning check");
  await button("Back to Photos").click();
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]}; });
  await button("Start Morning check").click();
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  await expect(button(/^Run again/)).toHaveCount(0);
  // Opened and started unchanged, it is still the same route.
  await button("Edit Morning check").click();
  await button("Start check").click();
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.data)))
    .toEqual(Array(2).fill({ route: "route-1", report_failures: true }));
});

test("Run again reopens the last unsaved check and never repeats AI consent", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("New photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("v:v1");
  await controls.getByLabel("Photos at this viewpoint").selectOption("3");
  await controls.locator("summary").click();
  await controls.getByLabel("AI task").selectOption("ai_task.test");
  await controls.getByRole("textbox", {name:"Question",exact:true}).fill("Private question");
  await controls.getByRole("checkbox").check();
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]}; });
  await button("Start check").click();
  await expect(button(/^Run again/)).toBeVisible();
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:photo-check:")).map(k => localStorage[k]));
  expect(stored).toEqual([JSON.stringify([{ room: "r1" }, { viewpoint: "v1", look_around: 3 }])]);
  await button(/^Run again/).click();
  await expect(controls.getByText("4 of 12 photos")).toBeVisible();
  await controls.locator("summary").click();
  await expect(controls.getByLabel("AI task")).toHaveValue("");
  await expect(controls.getByRole("textbox", {name:"Question",exact:true})).toHaveCount(0);
  await button("Back to Photos").click();
  // Another person, or another map, has no last check here.
  const owner = await controls.evaluate(el => el.userKey);
  await controls.evaluate(el => {el.userKey="another-user";});
  await expect(button("New photo check")).toBeVisible();
  await expect(button(/^Run again/)).toHaveCount(0);
  await controls.evaluate((el, key) => { el.userKey=key; },owner);
  await expect(button(/^Run again/)).toBeVisible();
  await button("Remove Last check").click();
  await expect(button(/^Run again/)).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toHaveLength(1);
});

test("a browser that can't remember the last check says so after the check", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "New photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]};
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByText(/couldn't remember the route/)).toBeVisible();
});

test("a newly private stop blocks a saved route until it is removed", async ({page}) => {
  const controls = await photoActions(page);
  const panel = page.locator("[data-test-panel]");
  const button = name => controls.getByRole("button", {name,exact:typeof name === "string"});
  await button("New photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await save(controls, "Evening");
  await spaceTab(panel,"Home").click();
  await page.evaluate(() => {window.__photoControls.blocked = ["r1","r3"];});
  await openPhotos(panel);
  await expect(controls.locator(".saved-route")).toContainText("Review unavailable stops");
  await expect(button("Start Evening")).toBeDisabled();
  await button("Edit Evening").click();
  await expect(button("Start check")).toBeDisabled();
  await expect(controls.getByRole("alert")).toContainText("Remove unavailable stops");
  await button("Remove stop 1").click();
  await expect(button("Start check")).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a refused save keeps the stops and name, and a route deleted elsewhere can be saved again", async ({page}) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("New photo check").click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await button("Save route").click();
  await controls.getByLabel("Route name").fill("Evening");
  await page.evaluate(() => { window.__routeReply = { status: 400, body: { error: "photo_route_name_taken" } }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Another route already has this name. Choose another name.");
  await expect(controls.getByLabel("Route name")).toHaveValue("Evening");
  await page.evaluate(() => { window.__routeReply = { status: 503 }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Couldn't save the route. Check the connection and try again.");
  // Home Assistant is reloading the robot. The route was never saved, so it can't have been deleted.
  await page.evaluate(() => { window.__routeReply = { status: 404 }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Couldn't save the route. Check the connection and try again.");
  await page.evaluate(() => { window.__routeReply = null; });
  await button("Save").click();
  await expect(controls.getByText(/^Route saved\./)).toBeVisible();

  await controls.getByLabel("Add a stop").selectOption("r:r2");
  await page.evaluate(() => { window.__photoGalleryReply.routes = []; });
  await button("Update route").click();
  await button("Save").click();
  await expect(controls.getByRole("alert")).toContainText("This route was deleted in Home Assistant.");
  await button("Save").click();
  await expect(controls.getByText(/^Route saved\./)).toBeVisible();
  expect((await page.evaluate(() => window.__routeWrites)).at(-1)).toMatchObject({ method: "POST", body: { stops: [{ room: "r1" }, { room: "r2" }] } });
});

test("a route saved on another floor can't be opened or started, only deleted", async ({page}) => {
  const other = { route_id: "up", name: "Upstairs", mission_id: 8,
    stops: [{ label: "Landing", room_id: "r9", viewpoint_id: "v2", spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [other] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await expect(controls.locator(".saved-route")).toContainText("On another floor");
  await expect(controls.getByRole("button", { name: "Edit Upstairs" })).toBeDisabled();
  await expect(controls.getByRole("button", { name: "Start Upstairs" })).toHaveCount(0);
  const remove = controls.getByRole("button", { name: "Delete Upstairs" });
  await remove.click();
  await expect(controls.getByRole("button", { name: "Keep" })).toBeFocused();
  await controls.getByRole("button", { name: "Keep" }).click();
  await expect(controls.locator(".saved-route")).toHaveCount(1);
  await remove.click();
  await controls.getByRole("button", { name: "Delete route" }).click();
  await expect(controls.getByText("Upstairs was deleted.")).toBeVisible();
  await expect(controls.locator(".saved-route")).toHaveCount(0);
  expect((await page.evaluate(() => window.__routeWrites)).map(({ method }) => method)).toEqual(["DELETE"]);
});

for (const [when, change] of [["photo checks are off", { allowed: false }], ["one of its rooms is off", { blocked: ["r1"] }]]) test(`a saved route can be deleted while ${when}`, async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "r1", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await page.evaluate((changed) => { window.__photoControls = { revision: "v", vacuum: "vacuum.synthetic", button: "button.snap", rooms: { r1: "Kitchen", r2: "Hall" },
    tasks: {}, allowed: true, blocked: [], seconds: 900, wait: 0, running: false, progress: null, ...changed }; }, change);
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await controls.getByRole("button", { name: "Edit Evening" }).click();
  await expect(controls.getByRole("button", { name: "Rename" })).toHaveCount(0);
  await controls.getByRole("button", { name: "Delete route" }).click();
  await controls.locator(".confirm-delete").getByRole("button", { name: "Delete route" }).click();
  await expect(controls.getByText("Evening was deleted.")).toBeVisible();
});

test("removing the last stop while renaming a route keeps Delete", async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "r1", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await controls.getByRole("button", { name: "Edit Evening" }).click();
  await controls.getByRole("button", { name: "Rename" }).click();
  await expect(controls.getByRole("button", { name: "Delete route" })).toHaveCount(0);
  await controls.getByRole("button", { name: /^Remove/ }).click();
  await expect(controls.getByRole("button", { name: "Delete route" })).toBeVisible();
});

test("Compare skips a look-around photo that faced another way", async ({ page }) => {
  const check = (id, at, turn, heading) => ({ ...shot(id, at), pose: { x: 1, y: 2, heading, mission_id: 7 },
    check: { stop: "Kitchen", index: 0, turn, route: "Evening", route_id: "door" } });
  const panel = await mountPanel(page, { ...GALLERY, albums: [
    { album: "four", photos: [check("n1", "2026-12-03T08:00:00Z", 1, 1.57)] },
    { album: "two", photos: [check("m1", "2026-12-02T08:00:00Z", 1, 3.14)] },
    { album: "old", photos: [check("o1", "2026-12-01T08:00:00Z", 1, 1.57)] },
  ] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figure").first()).toContainText("Dec 1, 2026");
});

test("a route waits for the map without claiming to be on another floor", async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "r1", viewpoint_id: null, spot: null, look_around: 1 }] };
  // The gallery read a map that Matic Map no longer shows, then no map at all.
  for (const map of [{ map_session_key: "b".repeat(64), mission_id: 7 }, null]) {
    const panel = await mountPanel(page, { ...GALLERY, map, routes: [route] });
    await openPhotos(panel);
    const controls = panel.locator("matic-photo-actions-v4");
    await expect(controls.locator(".saved-route")).toContainText("The robot's map is unavailable.");
    await expect(controls.getByRole("button", { name: "Start Evening" })).toBeDisabled();
    await expect(controls.getByRole("button", { name: "Delete Evening" })).toHaveCount(0);
  }
});

test("Start sends nothing when the route changed or was deleted in Home Assistant since it was shown", async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "r1", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await page.evaluate((gallery) => {
    window.__photoControls = { revision: "v", vacuum: "vacuum.synthetic", button: "button.snap", rooms: { r1: "Kitchen", r2: "Hall" },
      tasks: {}, allowed: true, blocked: [], seconds: 900, wait: 0, running: false, progress: null };
    window.__photoGalleryReply = gallery;
  }, { ...GALLERY, routes: [route] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  const start = controls.getByRole("button", { name: "Start Evening" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => { Object.assign(window.__photoGalleryReply.routes[0].stops[0], { label: "Hall", room_id: "r2" }); });
  await start.click();
  await expect(controls.getByRole("alert")).toContainText("This route changed in Home Assistant, so the check didn't start.");
  await expect(controls.locator(".saved-route .review")).toContainText("Hall");
  await page.evaluate(() => { window.__photoGalleryReply.routes = []; });
  await start.click();
  await expect(controls.getByRole("alert")).toHaveText("This route was deleted, so the check didn't start.");
  await expect(controls.locator(".saved-route")).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Compare tells two stops in one room apart", async ({ page }) => {
  const check = (id, at, index, x) => ({ ...shot(id, at), pose: { x, y: 2, heading: 0.5, mission_id: 7 },
    check: { stop: "Kitchen", index, turn: 0, route: "Evening", route_id: "door" } });
  const panel = await mountPanel(page, { ...GALLERY, albums: [
    { album: "new", photos: [check("n2", "2026-12-02T08:01:00Z", 1, 5), check("n1", "2026-12-02T08:00:00Z", 0, 1)] },
    { album: "old", photos: [check("o2", "2026-12-01T08:01:00Z", 1, 5), check("o1", "2026-12-01T08:00:00Z", 0, 1)] },
  ] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await gallery.locator(".shot").first().click();
  const viewer = gallery.getByRole("dialog");
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figure").first()).toContainText("Dec 1, 2026");
});

test("a route shows its latest photo, its album has its name and Compare finds the same stop", async ({ page }) => {
  const route = { route_id: "door", name: "Is the door shut", mission_id: 7,
    stops: [{ label: "Back door", room_id: "r1", viewpoint_id: "v1", spot: null, look_around: 1 }] };
  const check = (id, at, turn, extra) => ({ ...shot(id, at), ...extra, check: { stop: "Back door", index: 0, turn, route: "Is the door shut", route_id: "door" } });
  // The robot stood elsewhere the day before, so only the stop says these show the same thing.
  const before = { pose: { x: 5, y: 5, heading: 2, mission_id: 7 } };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route], albums: [
    { album: "new", photos: [check("n2", "2026-12-02T08:01:00Z", 1), check("n1", "2026-12-02T08:00:00Z", 0)] },
    { album: "old", photos: [check("o2", "2026-12-01T08:01:00Z", 1, before), check("o1", "2026-12-01T08:00:00Z", 0, before)] },
  ] });
  await openPhotos(panel);
  const gallery = panel.locator("matic-photo-gallery-v4");
  await expect(gallery.locator(".album-title")).toHaveText(["Is the door shut", "Is the door shut"]);
  await expect(gallery.locator(".caption bdi").first()).toHaveText("Back door");
  await gallery.getByLabel("Room or viewpoint").selectOption("Back door");
  await expect(gallery.locator(".shot")).toHaveCount(4);
  await panel.getByRole("button", { name: /^Open the latest photo from Is the door shut, / }).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer).toHaveAccessibleName(/^Back door, Kitchen · /);
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figure").first()).toContainText("Dec 1, 2026");
});
