import { expect, test } from "@playwright/test";

import { START, addSpot, GALLERY, mountPanel, openPhotos, photoActions, shot } from "./map_studio_v4_photo_fixture.mjs";
import { spaceTab } from "./map_studio_v4_space_nav.mjs";

// A photo trip in Matic Map: choosing its spots, starting, following and stopping it, and what it brings back.

// A room as a spot, whose place and camera angle map_studio_v4_photo_route.spec.mjs checks.
const kitchen = expect.objectContaining({ room: "room_1111111111111111", pose: expect.any(Object) });
const hall = expect.objectContaining({ room: "room_2222222222222222" });

test("check excludes private rooms and other floors, bounds turns and requires explicit AI consent", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await expect(controls.getByLabel("Or choose a room").locator("option")).toHaveText(["Or choose a room", "Kitchen", "Hall", "Back door"]);
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Back door");
  await controls.locator("summary").click();
  await controls.getByLabel("Photos at this spot").selectOption("4");
  await expect(controls.getByRole("button", { name: "Take 5 photos" })).toBeEnabled();
  await controls.getByLabel("Ask AI about each photo").selectOption("ai_task.test");
  const run = controls.getByRole("button", { name: START });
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
  await expect(controls.getByRole("heading", { name: "Trip finished" })).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([{
    domain: "matic_robot", service: "run_photo_tour", target: { entity_id: "vacuum.synthetic" },
    data: { stops: [kitchen, { viewpoint: "v1", look_around: 4 }], report_failures: true,
      question: "Is the back door closed?", ai_task_entity_id: "ai_task.test" },
  }]);
});

test("a finished check drops a photo that is deleted, and closes with its last one", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  const ids = GALLERY.albums.find(({ photos }) => photos.length > 1).photos.slice(0, 2).map(({ photo_id: id }) => id);
  await page.evaluate((photos) => {
    window.__tourResponse = { robots: [{ entity_id: "vacuum.synthetic", photos: photos.map((id, index) => ({ room: `Stop ${index + 1}`, photo_id: id })) }] };
  }, ids);
  await controls.getByRole("button", { name: START }).click();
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
  await expect(controls.getByRole("heading", { name: "Trip finished" })).toHaveCount(0);
  expect(await page.evaluate(() => window.__photoDeletes)).toEqual(ids);
});

for (const then of ["the check finishes", "the check ends early", "Photos is opened again"]) test(`a photo deleted from a running check stays out once ${then}`, async ({ page }) => {
  const early = then === "the check ends early";
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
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
  await controls.getByRole("button", { name: START }).click();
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
  if (early) await expect(controls.getByRole("heading", { name: "Trip ended early" })).toBeFocused();
  await expect(controls.locator(".result li")).toHaveText(early ? [] : ["Hall"]);
  expect(await page.evaluate(() => window.__photoDeletes)).toEqual([gone]);
});

test("Start says why it is off until the stops and any AI question are ready", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  const start = controls.getByRole("button", { name: START });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Tap the map where the robot should go.");
  await addSpot(controls, "Kitchen");
  await expect(start).toBeEnabled();
  await expect(start).toHaveAccessibleDescription("The robot goes there, takes the photo, then docks.");
  await controls.locator("summary").click();
  await controls.getByLabel("Ask AI about each photo").selectOption("ai_task.test");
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
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Hall");
  await page.evaluate(() => {
    window.__tourResponse = new Promise(resolve => { window.__finishTour = resolve; });
  });
  await controls.getByRole("button", { name: START }).click();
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
  await expect(controls.getByRole("heading", { name: "Trip finished" })).toBeFocused();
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
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await page.evaluate(() => {
    window.__tourResponse = Promise.resolve({ robots: [{ entity_id: "vacuum.synthetic", missed: [],
      photos: [{ room: "Kitchen", photo_id: "p2" }], error: { reason: "photo_tour_robot_busy" } }] });
  });
  await controls.getByRole("button", { name: START }).click();
  await expect(controls.getByRole("heading", { name: "Trip ended early" })).toBeFocused();
  await expect(controls.getByText(/The robot is busy with another task/)).toBeVisible();
  await controls.getByRole("button", { name: "Open the photo of Kitchen" }).click();
  await expect(page.locator("[data-test-panel=true]").getByRole("dialog")).toHaveAccessibleName(/^Kitchen · /);
});

test("Stop trip remains available during the service wait and never repeats the check", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await page.evaluate(() => {
    window.__tourResponse = new Promise(resolve => {
      window.__finishTour = () => {
        window.__photoControls.running = false;
        resolve({ robots: [{ entity_id: "vacuum.synthetic", error: { reason: "photo_tour_stopped" }, photos: [] }] });
      };
    });
  });
  await controls.getByRole("button", { name: START }).click();
  await expect(controls.getByRole("button", { name: "Stop trip" })).toBeVisible();
  await page.evaluate(() => {
    window.__photoControls.running = true;
    window.__photoControls.progress = {id:"active", phase:"visiting", current:"Kitchen", next:null, saved:0, total:1, route:null, stops:[{name:"Kitchen",state:"now", photos: [] }]};
  });
  await expect(controls.getByRole("progressbar")).toHaveAttribute("aria-valuenow","0");
  await expect(controls.getByRole("status")).toHaveText("Kitchen");
  await controls.getByRole("button", { name: "Stop trip" }).click();
  await expect(controls.getByText("Trip stopped.")).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(c => c.service))).toEqual(["run_photo_tour", "stop"]);
});

test("a trip stops at twelve photos, and removing a spot makes room for another", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  for (let i = 0; i < 3; i++) {
    await addSpot(controls, "Back door");
    if (!i) await controls.locator("summary").click();
    await controls.getByLabel("Photos at this spot").selectOption("4");
  }
  await expect(controls.getByRole("button", { name: "Take 12 photos" })).toBeEnabled();
  await expect(controls.getByRole("button", { name: "Add another spot" })).toHaveCount(0);
  await controls.getByRole("button", { name: "Remove spot 2" }).click();
  await expect(controls.getByRole("button", { name: "Take 8 photos" })).toBeEnabled();
  await expect(controls.getByLabel("Or choose a room")).toBeVisible();
  await controls.getByRole("button", { name: "Back to Photos" }).click();
  await expect(controls.getByRole("button", { name: "Choose a spot" })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

/** While photo trips are off, the trip's page leads to Photo privacy. */
const turnTripsOff = async (page) => {
  await page.evaluate(() => { window.__photoControls.allowed = false; });
  const panel = page.locator("[data-test-panel=true]");
  await spaceTab(panel, "Home").click();
  await openPhotos(panel);
};

test("browser Back takes the arrow's step through Photos, and leaves no dead entry behind", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("matic-map-panel-v0-4-0");
  const start = controls.getByRole("button", { name: "Choose a spot" });
  const heading = (name) => controls.getByRole("heading", { name, exact: true });
  const workflow = () => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow);
  const entry = () => page.evaluate(() => [history.length, history.state?.maticPage ?? 0]);
  await turnTripsOff(page);
  await start.click();
  await expect(heading("New photo")).toBeVisible();
  await controls.getByRole("button", { name: "Set up photo trips" }).click();
  await expect(heading("Photo privacy")).toBeVisible();
  await page.goBack();
  await expect(heading("New photo")).toBeVisible();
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

// PRO-425: leaving Photos steps back over its closed page, and that step used to land on the next page opened.
for (const [gone, leave] of [["another space", (panel) => spaceTab(panel, "Home").click()], ["the arrow", (panel) => panel.getByRole("button", { name: "Back to Photos" }).click()]]) {
  test(`a page opened while the last one's step back (${gone}) is under way stays open`, async ({ page }) => {
    const controls = await photoActions(page);
    const panel = page.locator("[data-test-panel=true]");
    const start = controls.getByRole("button", { name: "Choose a spot" });
    const depth = () => page.evaluate(() => history.state?.maticPage ?? 0);
    await start.click();
    await expect.poll(depth).toBe(1);
    // A slow browser: the step back lands only once the next page is open.
    await page.evaluate(() => {
      const go = history.go.bind(history);
      history.go = (by) => { history.go = go; window.__stepBack = () => go(by); };
    });
    await leave(panel);
    await expect.poll(() => page.evaluate(() => typeof window.__stepBack)).toBe("function");
    if (gone === "another space") await openPhotos(panel);
    await start.click();
    const back = controls.getByRole("button", { name: "Back to Photos" });
    await expect(back).toBeVisible();
    await page.evaluate(() => window.__stepBack());
    // The new page takes its own entry after the step, so Back closes it and nothing else.
    await expect.poll(depth).toBe(1);
    await expect(back).toBeVisible();
    await page.goBack();
    await expect(start).toBeVisible();
    await expect.poll(depth).toBe(0);
    await expect(panel.getByRole("heading", { level: 2, name: "Photos" })).toBeVisible();
  });
}

test("the Photos tab leaves every page of Photos at once", async ({ page }) => {
  const controls = await photoActions(page);
  const panel = page.locator("matic-map-panel-v0-4-0");
  const start = controls.getByRole("button", { name: "Choose a spot" });
  await turnTripsOff(page);
  await start.click();
  await controls.getByRole("button", { name: "Set up photo trips" }).click();
  await expect(controls.getByRole("heading", { name: "Photo privacy", exact: true })).toBeVisible();
  await spaceTab(panel, "Photos").click();
  await expect(start).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.maticPage ?? 0)).toBe(0);
});

test("browser Back leaves Photos while a check from the builder runs", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await page.evaluate(() => { window.__tourResponse = new Promise(() => {}); });
  await controls.getByRole("button", { name: START }).click();
  await expect(controls).toHaveAttribute("live", "");
  await expect.poll(() => page.evaluate(() => history.state?.maticPage ?? 0)).toBe(0);
  // Escape isn't kept from the rest of the page either.
  await page.evaluate(() => window.addEventListener("keydown", (event) => { window.__escaped = event.key; }, { once: true }));
  await controls.getByRole("button", { name: "Stop trip" }).press("Escape");
  expect(await page.evaluate(() => window.__escaped)).toBe("Escape");
  // As from Photos' first page: the entry before Matic Map.
  await page.goBack();
  await expect(page).toHaveURL("about:blank");
});

test("Start still says why it is off after the open save form loses its last stop", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await controls.getByRole("button", { name: "Save" }).click();
  await controls.getByRole("button", { name: "Remove spot 1" }).click();
  await expect(controls.getByRole("button", { name: START })).toBeDisabled();
  await expect(controls.getByText("Tap the map where the robot should go.")).toBeVisible();
});

test("Photos resumes a check, updates saved shots and refuses to stop a replacement check", async ({ page }) => {
  const panel = await mountPanel(page, GALLERY);
  await page.evaluate(() => {
    window.__photoControls = {
      revision:"v", vacuum:"vacuum.synthetic", button:"button.snap", rooms:{room_1111111111111111:"Kitchen"},
      tasks:{}, allowed:true, blocked:[], seconds:900, clear:null, wait:0, running:true,
      progress:{id:"one",phase:"visiting",saved:1,total:3,current:"Kitchen",next:"Hall",
        route:null,stops:[{name:"Kitchen",state:"now", photos: [] },{name:"Hall",state:"waiting", photos: [] }]},
    };
  });
  await openPhotos(panel);
  const actions = panel.locator("matic-photo-actions-v4");
  const progress = actions.getByRole("progressbar", {name:"Photos saved"});
  await expect(progress).toHaveAttribute("aria-valuenow","1");
  await expect(actions.locator(".live li")).toHaveText(["1 Kitchen Now", "2 Hall"]);
  await expect(actions.getByRole("button", { name: "Take photo now" })).toHaveCount(0);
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
  await actions.getByRole("button", {name:"Stop trip"}).click();
  await expect(actions.getByText(/The trip changed/)).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

/** A saved trip's row; the gallery's saved spots have their own. */
const row = (controls, name) => controls.locator(".saved-route").filter({ hasText: name });

const save = async (controls, name) => {
  await controls.getByRole("button", { name: "Save", exact: true }).click();
  await controls.getByRole("textbox", { name: "Trip name" }).fill(name);
  await controls.getByRole("button", { name: "Save", exact: true }).click();
  await expect(controls.getByText(/^Trip saved\./)).toBeVisible();
};

test("a route is saved in Home Assistant without the AI question, then renamed, changed and deleted", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Choose a spot").click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Back door");
  await controls.locator("summary").click();
  await controls.getByLabel("Photos at this spot").selectOption("3");
  await controls.getByLabel("Ask AI about each photo").selectOption("ai_task.test");
  await controls.getByRole("textbox", {name:"Question",exact:true}).fill("Private question");
  await controls.getByRole("checkbox").check();
  await save(controls, "Morning check");
  const routes = "/api/matic_robot/photo_gallery/synthetic-entry/routes";
  expect(await page.evaluate(() => window.__routeWrites)).toEqual([{ method: "POST", path: routes,
    body: { name: "Morning check", stops: [kitchen, { viewpoint: "v1", look_around: 3 }] } }]);
  // Nothing changed since, so there is nothing to save again.
  await expect(button("Save")).toHaveCount(0);
  await button("Rename").click();
  await controls.getByRole("textbox", { name: "Trip name" }).fill("Front rooms");
  await button("Save").click();
  await expect(controls.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(controls.getByRole("heading", { name: "Front rooms" })).toBeVisible();
  await button("Back to Photos").click();
  await expect(row(controls, "Front rooms")).toHaveText(/Front rooms\s*Kitchen, Back door\s*Start/);

  await button("Edit Front rooms").click();
  await expect(button("Take 4 photos")).toBeEnabled();
  await button("2. Back door 3 photos").click();
  await controls.locator("summary").click();
  await expect(controls.getByLabel("Photos at this spot")).toHaveValue("3");
  await button("Remove spot 2").click();
  await button("Save").click();
  await button("Save").click();
  await expect(controls.getByText("Saved.", { exact: true })).toBeVisible();
  await button("Delete").click();
  await expect(button("Keep")).toBeFocused();
  await button("Delete").click();
  await expect(controls.getByText("Front rooms was deleted.")).toBeVisible();
  await expect(row(controls, "Front rooms")).toHaveCount(0);
  expect((await page.evaluate(() => window.__routeWrites)).slice(1)).toEqual([
    { method: "PUT", path: `${routes}/route-1`, body: { name: "Front rooms", stops: [kitchen, { viewpoint: "v1", look_around: 3 }] } },
    { method: "PUT", path: `${routes}/route-1`, body: { name: "Front rooms", stops: [kitchen] } },
    { method: "DELETE", path: `${routes}/route-1`, body: null },
  ]);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("Start on a saved trip runs it by its ID and leaves no last trip behind", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Choose a spot").click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Hall");
  await save(controls, "Morning check");
  await button("Back to Photos").click();
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]}; });
  await button("Start Morning check").click();
  await expect(controls.getByRole("heading", { name: "Trip finished" })).toBeFocused();
  await expect(button(/^Run again/)).toHaveCount(0);
  // Opened and started unchanged, it is still the same route.
  await button("Edit Morning check").click();
  await button(START).click();
  await expect(controls.getByRole("heading", { name: "Trip finished" })).toBeFocused();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.map(call => call.data)))
    .toEqual(Array(2).fill({ route: "route-1", report_failures: true }));
});

test("Run again reopens the last unsaved check and never repeats AI consent", async ({ page }) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Choose a spot").click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Back door");
  await controls.locator("summary").click();
  await controls.getByLabel("Photos at this spot").selectOption("3");
  await controls.getByLabel("Ask AI about each photo").selectOption("ai_task.test");
  await controls.getByRole("textbox", {name:"Question",exact:true}).fill("Private question");
  await controls.getByRole("checkbox").check();
  await page.evaluate(() => { window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]}; });
  await button(START).click();
  await expect(button(/^Run again/)).toBeVisible();
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("matic:photo-check:")).map(k => localStorage[k]));
  expect(stored.map((stops) => JSON.parse(stops))).toEqual([[kitchen, { viewpoint: "v1", look_around: 3 }]]);
  await button(/^Run again/).click();
  await expect(button("Take 4 photos")).toBeEnabled();
  await controls.locator("summary").click();
  await expect(controls.getByLabel("Ask AI about each photo")).toHaveValue("");
  await expect(controls.getByRole("textbox", {name:"Question",exact:true})).toHaveCount(0);
  await button("Back to Photos").click();
  // Another person, or another map, has no last check here.
  const owner = await controls.evaluate(el => el.userKey);
  await controls.evaluate(el => {el.userKey="another-user";});
  await expect(button("Choose a spot")).toBeVisible();
  await expect(button(/^Run again/)).toHaveCount(0);
  await controls.evaluate((el, key) => { el.userKey=key; },owner);
  await expect(button(/^Run again/)).toBeVisible();
  await button("Remove Last trip").click();
  await expect(button(/^Run again/)).toHaveCount(0);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toHaveLength(1);
});

test("a browser that can't remember the last check says so after the check", async ({ page }) => {
  const controls = await photoActions(page);
  await controls.getByRole("button", { name: "Choose a spot" }).click();
  await addSpot(controls, "Kitchen");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    window.__tourResponse = {robots:[{entity_id:"vacuum.synthetic",photos:[{room:"Kitchen"}]}]};
  });
  await controls.getByRole("button", { name: START }).click();
  await expect(controls.getByText(/couldn't remember the trip/)).toBeVisible();
});

test("a newly private stop blocks a saved route until it is removed", async ({page}) => {
  const controls = await photoActions(page);
  const panel = page.locator("[data-test-panel]");
  const button = name => controls.getByRole("button", {name,exact:typeof name === "string"});
  await button("Choose a spot").click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Hall");
  await save(controls, "Evening");
  await spaceTab(panel,"Home").click();
  await page.evaluate(() => {window.__photoControls.blocked = ["room_1111111111111111","room_3333333333333333"];});
  await openPhotos(panel);
  await expect(row(controls, "Evening")).toContainText("A spot is unavailable");
  await expect(button("Start Evening")).toBeDisabled();
  await button("Edit Evening").click();
  await expect(button(START)).toBeDisabled();
  await expect(controls.getByRole("alert")).toContainText("Remove unavailable spots");
  await button("Remove spot 1").click();
  await expect(button(START)).toBeEnabled();
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls)).toEqual([]);
});

test("a refused save keeps the stops and name, and a route deleted elsewhere can be saved again", async ({page}) => {
  const controls = await photoActions(page);
  const button = name => controls.getByRole("button", {name, exact:typeof name === "string"});
  await button("Choose a spot").click();
  await addSpot(controls, "Kitchen");
  await addSpot(controls, "Back door");
  await button("Save").click();
  await controls.getByRole("textbox", { name: "Trip name" }).fill("Evening");
  await page.evaluate(() => { window.__routeReply = { status: 400, body: { error: "photo_route_name_taken" } }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Another trip already has this name. Choose another name.");
  await expect(controls.getByRole("textbox", { name: "Trip name" })).toHaveValue("Evening");
  await page.evaluate(() => { window.__routeReply = { status: 503 }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Couldn't save. Check the connection and try again.");
  // Home Assistant is reloading the robot. The route was never saved, so it can't have been deleted.
  await page.evaluate(() => { window.__routeReply = { status: 404 }; });
  await button("Save").click();
  await expect(controls.getByRole("alert")).toHaveText("Couldn't save. Check the connection and try again.");
  await page.evaluate(() => { window.__routeReply = null; });
  await button("Save").click();
  await expect(controls.getByText(/^Trip saved\./)).toBeVisible();

  await addSpot(controls, "Hall");
  await page.evaluate(() => { window.__photoGalleryReply.routes = []; });
  await button("Save").click();
  await button("Save").click();
  await expect(controls.getByRole("alert")).toContainText("This was deleted in Home Assistant.");
  await button("Save").click();
  await expect(controls.getByText(/^Trip saved\./)).toBeVisible();
  expect((await page.evaluate(() => window.__routeWrites)).at(-1)).toMatchObject({ method: "POST", body: { stops: [kitchen, expect.objectContaining({ viewpoint: "v1" }), hall] } });
});

test("a route saved on another floor can't be opened or started, only deleted", async ({page}) => {
  const other = { route_id: "up", name: "Upstairs", mission_id: 8,
    stops: [{ label: "Landing", room_id: "room_9999999999999999", viewpoint_id: "v2", spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [other] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await expect(row(controls, "Upstairs")).toContainText("On another floor");
  await expect(controls.getByRole("button", { name: "Edit Upstairs" })).toBeDisabled();
  await expect(controls.getByRole("button", { name: "Start Upstairs" })).toHaveCount(0);
  const remove = controls.getByRole("button", { name: "Delete Upstairs" });
  await remove.click();
  await expect(controls.getByRole("button", { name: "Keep" })).toBeFocused();
  await controls.getByRole("button", { name: "Keep" }).click();
  await expect(row(controls, "Upstairs")).toHaveCount(1);
  await remove.click();
  await controls.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(controls.getByText("Upstairs was deleted.")).toBeVisible();
  await expect(row(controls, "Upstairs")).toHaveCount(0);
  expect((await page.evaluate(() => window.__routeWrites)).map(({ method }) => method)).toEqual(["DELETE"]);
});

for (const [when, change] of [["photo checks are off", { allowed: false }], ["one of its rooms is off", { blocked: ["room_1111111111111111"] }]]) test(`a saved trip can be deleted while ${when}`, async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "room_1111111111111111", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await page.evaluate((changed) => { window.__photoControls = { revision: "v", vacuum: "vacuum.synthetic", button: "button.snap", rooms: { room_1111111111111111: "Kitchen", room_2222222222222222: "Hall" },
    tasks: {}, allowed: true, blocked: [], seconds: 900, clear: null, wait: 0, running: false, progress: null, ...changed }; }, change);
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await controls.getByRole("button", { name: "Edit Evening" }).click();
  // Its name can change while trips are off, but not while one of its spots can't be used.
  await expect(controls.getByRole("button", { name: "Rename" })).toHaveCount(change.blocked ? 0 : 1);
  await controls.getByRole("button", { name: "Delete", exact: true }).click();
  await controls.locator(".confirm-delete").getByRole("button", { name: "Delete" }).click();
  await expect(controls.getByText("Evening was deleted.")).toBeVisible();
});

test("removing the last stop while renaming a route keeps Delete", async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "room_1111111111111111", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  await controls.getByRole("button", { name: "Edit Evening" }).click();
  await controls.getByRole("button", { name: "Rename" }).click();
  await expect(controls.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await controls.getByRole("button", { name: /^Remove/ }).click();
  await expect(controls.getByRole("button", { name: "Delete" })).toBeVisible();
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
    stops: [{ label: "Kitchen", room_id: "room_1111111111111111", viewpoint_id: null, spot: null, look_around: 1 }] };
  // The gallery read a map that Matic Map no longer shows, then no map at all.
  for (const map of [{ map_session_key: "b".repeat(64), mission_id: 7 }, null]) {
    const panel = await mountPanel(page, { ...GALLERY, map, routes: [route] });
    await openPhotos(panel);
    const controls = panel.locator("matic-photo-actions-v4");
    await expect(row(controls, "Evening")).toContainText("The robot's map is unavailable.");
    await expect(controls.getByRole("button", { name: "Start Evening" })).toBeDisabled();
    await expect(controls.getByRole("button", { name: "Delete Evening" })).toHaveCount(0);
  }
});

test("Start sends nothing when the route changed or was deleted in Home Assistant since it was shown", async ({ page }) => {
  const route = { route_id: "door", name: "Evening", mission_id: 7,
    stops: [{ label: "Kitchen", room_id: "room_1111111111111111", viewpoint_id: null, spot: null, look_around: 1 }] };
  const panel = await mountPanel(page, { ...GALLERY, routes: [route] });
  await page.evaluate((gallery) => {
    window.__photoControls = { revision: "v", vacuum: "vacuum.synthetic", button: "button.snap", rooms: { room_1111111111111111: "Kitchen", room_2222222222222222: "Hall" },
      tasks: {}, allowed: true, blocked: [], seconds: 900, clear: null, wait: 0, running: false, progress: null };
    window.__photoGalleryReply = gallery;
  }, { ...GALLERY, routes: [route] });
  await openPhotos(panel);
  const controls = panel.locator("matic-photo-actions-v4");
  const start = controls.getByRole("button", { name: "Start Evening" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => { Object.assign(window.__photoGalleryReply.routes[0].stops[0], { label: "Hall", room_id: "room_2222222222222222" }); });
  await start.click();
  await expect(controls.getByRole("alert")).toContainText("This trip changed in Home Assistant, so it didn't start.");
  await expect(row(controls, "Evening").locator(".review")).toContainText("Hall");
  await page.evaluate(() => { window.__photoGalleryReply.routes = []; });
  await start.click();
  await expect(controls.getByRole("alert")).toHaveText("This was deleted, so the robot didn't start.");
  await expect(row(controls, "Evening")).toHaveCount(0);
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
    stops: [{ label: "Back door", room_id: "room_1111111111111111", viewpoint_id: "v1", spot: null, look_around: 1 }] };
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
  await gallery.getByLabel("Room or spot").selectOption("Back door");
  await expect(gallery.locator(".shot")).toHaveCount(4);
  await panel.getByRole("button", { name: /^Open the latest photo from Is the door shut, / }).click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer).toHaveAccessibleName(/^Back door, Kitchen · /);
  await viewer.getByRole("button", { name: "Compare with earlier" }).click();
  await expect(viewer.locator("figure").first()).toContainText("Dec 1, 2026");
});
