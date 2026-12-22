import { expect, test } from "@playwright/test";

import { GALLERY, mountPanel, openPhotos, photoActions, shot } from "./map_studio_v4_photo_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// A photo check in Matic Map: choosing its stops, starting, following and stopping it, and what it brings back.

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
      { room: "Kitchen", analysis: { summary: "Door looks closed." } },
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
  await page.evaluate(() => Object.assign(window.__photoControls, { running: true,
    progress: { id: "tour-2", phase: "visiting", saved: 1, total: 2, current: "Hall", next: null, route: "Morning check",
      stops: [{ name: "Kitchen", state: "saved" }, { name: "Study", state: "missed" }, { name: "Hall", state: "now" }] } }));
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
    window.__finishTour({ robots: [{ entity_id: "vacuum.synthetic", photos: [{ room: "Kitchen", photo_id: "p2" }, { room: "Hall", photo_id: "p3", analysis_error: "photo_tour_ai_failed" }],
      missed: [{ room: "Study", reason: "photo_tour_no_arrival" }, { room: "Den", reason: "photo_tour_no_photo" }] }] });
  });
  await expect(controls.getByRole("heading", { name: "Check finished" })).toBeFocused();
  await expect(controls.locator(".result li")).toHaveText(["Study was missed. The robot couldn’t get there.",
    "Den was missed. No photo arrived.", "Hall: No answer from the AI task."]);
  await expect(controls.getByText("2 photos saved in a new album below. Check that the robot returns to the dock.")).toBeVisible();
  await expect(album).toHaveCount(0);
  await expect(controls).not.toHaveAttribute("live", "");
  await controls.getByRole("button", { name: "View photos" }).click();
  await expect(gallery.getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour"]);
});

test("a check that ends early keeps its photos on screen and says why it ended", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await page.evaluate(() => {
    window.__tourResponse = Promise.resolve({ robots: [{ entity_id: "vacuum.synthetic", missed: [],
      photos: [{ room: "Kitchen", photo_id: "p2" }], error: { reason: "photo_tour_robot_busy" } }] });
  });
  await controls.getByRole("button", { name: "Start check" }).click();
  await expect(controls.getByRole("heading", { name: "Check ended early" })).toBeFocused();
  await expect(controls.getByText(/The robot is busy with another task/)).toBeVisible();
  await controls.getByRole("button", { name: "View photos" }).click();
  await expect(page.locator("[data-test-panel=true]").getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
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
    window.__photoControls.progress = {id:"active", phase:"visiting", current:"Kitchen", next:null, saved:0, total:1, route:null, stops:[{name:"Kitchen",state:"now"}]};
  });
  await expect(controls.getByRole("progressbar")).toHaveAttribute("aria-valuenow","0");
  await expect(controls.getByRole("status")).toHaveText("Kitchen");
  await controls.getByRole("button", { name: "Stop check" }).click();
  await expect(controls.getByText("Check stopped.")).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour", "stop"]);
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

test("Start still says why it is off after the open save form loses its last stop", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Photo check" }).click();
  await controls.getByLabel("Add a stop").selectOption("r:r1");
  await controls.getByRole("button", { name: "Save check" }).click();
  await controls.getByRole("button", { name: "Remove stop 1" }).click();
  await expect(controls.getByRole("button", { name: "Start check" })).toBeDisabled();
  await expect(controls.getByText("Can’t start until you add a stop.")).toBeVisible();
});

test("Photos resumes a check, updates saved shots and refuses to stop a replacement check", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {
      revision:"v", vacuum:"vacuum.synthetic", button:"button.snap", rooms:{r1:"Kitchen"},
      tasks:{}, allowed:true, blocked:[], seconds:900, wait:0, running:true,
      progress:{id:"one",phase:"visiting",saved:1,total:3,current:"Kitchen",next:"Hall",
        route:null,stops:[{name:"Kitchen",state:"now"},{name:"Hall",state:"waiting"}]},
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
