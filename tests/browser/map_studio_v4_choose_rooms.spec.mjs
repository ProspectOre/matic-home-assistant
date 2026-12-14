// Choosing rooms (docs/redesign/cleaning.md): the map says "Choosing rooms"
// with Done, so the changed meaning of a tap is visible, and the composer
// leads with the count, one settings row and the rooms, with a direct Save as plan button.
import { chooseFrequency } from "./map_studio_v4_frequency.mjs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";

const GALLERY_TAG = "matic-map-studio-gallery-v0-4-0";

async function loadGallery(page, { scenario = "rooms", narrow = false, viewport = null } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  else if (narrow) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    window.__galleryModule = await import("/map_studio_v4-review/review.js");
  });
  await page.evaluate(async ({ tag, selectedScenario, selectedNarrow }) => {
    await customElements.whenDefined(tag);
    const gallery = document.createElement(tag);
    gallery.controls = false;
    gallery.scenario = selectedScenario;
    gallery.narrow = selectedNarrow;
    document.body.style.margin = "0";
    document.body.append(gallery);
  }, { tag: GALLERY_TAG, selectedScenario: scenario, selectedNarrow: narrow });
  return page.locator(GALLERY_TAG);
}

// The walkthrough stage frame fills the viewport, as the panel does in HA.
async function stage(page, hash, viewport) {
  await page.setViewportSize(viewport);
  await page.goto("about:blank");
  await page.goto(`/map-studio-v4-stage-frame#${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  return page.locator(GALLERY_TAG);
}

const snapshot = (page) => page.evaluate((tag) => document.querySelector(tag).getWorkspaceSnapshot(), GALLERY_TAG);
const patchState = (gallery, patch) => gallery.evaluate((element, applied) => {
  element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), ...applied });
}, patch);
const withSelection = async (page, gallery, selection) => {
  const state = await snapshot(page);
  await patchState(gallery, { selection: { ...state.selection, ...selection } });
};
const vacuum = (roomId) => ({ roomId, cleaningMode: "vacuum", coverageSetting: "standard" });
const threeRooms = { roomIds: ["room-a", "room-b", "room-c"], roomSettings: ["room-a", "room-b", "room-c"].map(vacuum) };

const canvas = (root) => root.locator("matic-map-canvas-v4");
const chip = (root) => canvas(root).getByRole("group", { name: "Choosing rooms", exact: true });
const done = (root) => chip(root).getByRole("button", { name: "Done", exact: true });
const panelOf = (gallery) => gallery.getByRole("complementary", { name: "Cleaning panel" });
const roomsGroup = (gallery) => gallery.getByRole("list", { name: "Rooms to clean", exact: true });
const roomBox = (gallery, name) => roomsGroup(gallery).getByRole("checkbox", { name: new RegExp(`^${name}( |$)`) });
const listHeader = (gallery) => gallery.locator(".list-header");
const settingsRow = (gallery) => gallery.getByRole("button", { name: /^Cleaning settings/ });
const settingsDialog = (gallery) => gallery.getByRole("dialog", { name: "Cleaning settings", exact: true });
const focusedText = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active ? `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.textContent.replace(/\s+/g, " ").trim()}` : null;
});
// The map's polite region: its description, then what a tap means.
const mapPolite = (root) => canvas(root).locator(".map-root > [aria-live=polite]");

for (const narrow of [false, true]) {
  test(`room mode has one exit on the open phone sheet and Done on the wide map${narrow ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow });
    await expect(chip(gallery)).toHaveCount(0);
    await expect(mapPolite(gallery)).not.toContainText("Choosing rooms");
    await mapPolite(gallery).evaluate((region) => {
      region.__spoken = [];
      new MutationObserver(() => region.__spoken.push(region.textContent.trim()))
        .observe(region, { childList: true, characterData: true, subtree: true });
    });
    await patchState(gallery, { workflow: "rooms" });
    if (narrow) {
      await expect(chip(gallery)).toBeHidden();
      await expect(gallery.getByRole("button", { name: "Back to Home" })).toBeVisible();
    } else {
      await expect(chip(gallery)).toContainText("Choosing rooms");
      await expect(done(gallery)).toBeVisible();
      const [box, map] = await Promise.all([chip(gallery).boundingBox(), canvas(gallery).boundingBox()]);
      expect(box.y).toBeLessThan(map.y + map.height / 3);
    }
    // Announced once on entry; choosing rooms says nothing more here.
    await expect(mapPolite(gallery)).toContainText("Choosing rooms");
    await withSelection(page, gallery, threeRooms);
    await expect(roomBox(gallery, "Kitchen")).toBeChecked();
    const spoken = await mapPolite(gallery).evaluate((region) => region.__spoken.filter((text) => text.includes("Choosing rooms")));
    expect(spoken).toHaveLength(1);
    // It replaces "{count} selected" and Clear.
    await expect(canvas(gallery).getByText(/selected/)).toHaveCount(0);
    await expect(canvas(gallery).getByRole("button", { name: "Clear" })).toHaveCount(0);
    if (narrow) {
      await gallery.getByRole("button", { name: "Collapse panel", exact: true }).press("Enter");
      await expect(done(gallery)).toBeVisible();
      const target = await done(gallery).boundingBox();
      expect(target.height).toBeGreaterThanOrEqual(44);
      expect(target.width).toBeGreaterThanOrEqual(44);
    }
  });
}


for (const width of [1024, 1100]) {
  test(`Choosing rooms chip keeps top-view controls reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const gallery = await loadGallery(page, { scenario: "rooms" });
    await gallery.evaluate(element => {
      const state = element.getWorkspaceSnapshot();
      element.replaceWorkspaceState({ ...state,
        selection: { ...state.selection, roomIds: ["room-a", "room-b"] } });
    });
    const chip = gallery.getByRole("group", { name: "Choosing rooms" });
    await expect(chip).toBeVisible();
    await expect(canvas(gallery).getByRole("img", { name: /^Live map for House/ })).toBeVisible();
    await expect(gallery.getByRole("toolbar", { name: "Map camera controls" })).toHaveCount(0);
    const chipBox = await chip.boundingBox();
    for (const control of [
      gallery.getByRole("combobox", { name: "Choose floor" }),
      gallery.getByRole("button", { name: "Map options", exact: true }),
      gallery.getByRole("button", { name: "Map options", exact: true }),
    ]) {
      const box = await control.boundingBox();
      expect(box.x < chipBox.x + chipBox.width && box.x + box.width > chipBox.x
        && box.y < chipBox.y + chipBox.height && box.y + box.height > chipBox.y).toBe(false);
    }
    await gallery.getByRole("button", { name: "Map options", exact: true }).click();
    const view = gallery.getByRole("group", { name: "View", exact: true });
    await expect(view.getByRole("button", { name: "3D view · choose rooms in 2D" })).toBeVisible();
    await view.getByRole("button", { name: "Fit map", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).taskCameras.top?.zoom).toBe(1);
    await chip.getByRole("button", { name: "Done", exact: true }).click();
    await expect(chip).toHaveCount(0);
    await gallery.evaluate((element) => element.setScenario("draw"));
    await expect(gallery.getByRole("toolbar", { name: "Map camera controls" })).toHaveCount(0);
    await expect(gallery.getByRole("toolbar", { name: "Draw area tools" })).toBeVisible();
  });
}
test("Done does what Back does (Review Focus 5)", async ({ page }) => {
  const rooms = [
    { id: "room-a", name: "Kitchen", center: [30, 40], boundary: [[0, 0], [50, 0], [50, 80], [0, 80]] },
    { id: "room-b", name: "Office", center: [70, 40], boundary: [[50, 0], [100, 0], [100, 80], [50, 80]] },
  ];
  const fixture = await installPanelFixture(page, {
    initialPlanCatalog: { rooms: rooms.map((room) => ({ room_id: room.id, name: room.name })), plans: [], selected_plan: null },
    scenePoint: { x: 50, y: 40, color: [185, 219, 224] },
    sceneRooms: rooms,
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  const leave = async (how) => {
    await page.evaluate(() => {
      document.body.replaceChildren();
      window.__roomsPanel = window.__panelFixture.createPanel();
      document.body.append(window.__roomsPanel);
    });
    const panel = page.locator(fixture.panelTag);
    await expect.poll(() => page.evaluate(() => window.__roomsPanel.getWorkspaceSnapshot().resources.scene.status)).toBe("ready");
    await panel.locator("matic-map-shell-v4").first().evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent",
      { detail: { type: "open-workflow", workflow: "rooms" }, bubbles: true, composed: true })));
    for (const name of ["Kitchen", "Office"]) await roomsGroup(panel).getByRole("checkbox", { name: new RegExp(`^${name}`) }).check();
    await expect(done(panel)).toBeVisible();
    const depth = () => page.evaluate(() => window.history.state?.maticMapLayer?.depth);
    await expect.poll(depth).toBe(1);
    const length = await page.evaluate(() => window.history.length);
    const defaults = await panel.evaluate((element) => {
      const { cleaningMode, coverageSetting } = element.getWorkspaceSnapshot().selection;
      return { cleaningMode, coverageSetting };
    });
    if (how === "Back") await panel.getByRole("button", { name: "Back to Home", exact: true }).click();
    else if (how === "browser back") await page.goBack();
    else await done(panel).click();
    await expect.poll(() => page.evaluate(() => window.__roomsPanel.getWorkspaceSnapshot().workflow)).toBe("none");
    await expect.poll(depth).toBe(0);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const { workflow, fullMap, dialog, notice, selection } = await page.evaluate(() => window.__roomsPanel.getWorkspaceSnapshot());
    return {
      state: {
        workflow, fullMap, dialog, notice, roomIds: selection.roomIds,
        roomSettings: selection.roomSettings, cleaningMode: selection.cleaningMode,
        coverageSetting: selection.coverageSetting, defaults,
      },
      focus: await focusedText(page),
      history: { depth: await depth(), stepsBack: length - await page.evaluate(() => window.history.length) },
      chip: await chip(panel).count(),
    };
  };
  const back = await leave("Back");
  const viaDone = await leave("Done");
  const browserBack = await leave("browser back");
  expect(viaDone).toEqual(back);
  expect(browserBack.state).toEqual(back.state);
  expect(back.state.roomIds).toEqual([]);
  expect(back.state.roomSettings).toEqual([]);
  expect(back.state.cleaningMode).toBe(back.state.defaults.cleaningMode);
  expect(back.state.coverageSetting).toBe(back.state.defaults.coverageSetting);
  expect(back.chip).toBe(0);

  const panel = page.locator(fixture.panelTag);
  await panel.locator("matic-map-shell-v4").first().evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent",
    { detail: { type: "open-workflow", workflow: "rooms" }, bubbles: true, composed: true })));
  await expect.poll(() => page.evaluate(() => window.__roomsPanel.getWorkspaceSnapshot().workflow)).toBe("rooms");
  for (const name of ["Kitchen", "Office"]) await expect(roomsGroup(panel).getByRole("checkbox", { name: new RegExp(`^${name}`) })).not.toBeChecked();
});

test("Done in the full map leaves Choose rooms and keeps the full map", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
  await patchState(gallery, { fullMap: true });
  await done(gallery).click();
  const state = await snapshot(page);
  expect(state.workflow).toBe("none");
  expect(state.fullMap).toBe(true);
  expect(state.selection.roomIds).toEqual([]);
});

for (const narrow of [false, true]) {
  test.describe(`the composer (narrow: ${narrow})`, () => {
    test(`the composer leads with the count and one settings row${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms", narrow });
      await withSelection(page, gallery, threeRooms);
      await expect(listHeader(gallery).getByRole("heading", { level: 3 })).toHaveText("3 rooms");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toBeVisible();
      await expect(settingsRow(gallery)).toHaveCount(1);
      await expect(settingsRow(gallery)).toContainText("Vacuum · Optimal");
      await expect(settingsRow(gallery)).toHaveAttribute("aria-haspopup", "dialog");
      // Rooms that use the whole-clean setting show only their names.
      for (const name of ["Kitchen", "Living room", "Office"]) await expect(roomBox(gallery, name)).toHaveAccessibleName(name);

      await settingsRow(gallery).click();
      const dialog = settingsDialog(gallery);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("combobox", { name: "Cleaning mode", exact: true })).toHaveValue("vacuum");
      await expect(dialog.getByRole("combobox", { name: "Vacuum coverage", exact: true })).toHaveValue("standard");
      await dialog.getByRole("combobox", { name: "Cleaning mode", exact: true }).selectOption("vacuum_and_mop");
      await expect.poll(async () => (await snapshot(page)).selection.cleaningMode).toBe("vacuum_and_mop");
      await expect(settingsRow(gallery)).toContainText("Vacuum and mop · Optimal");
      await expect(dialog.getByRole("combobox")).toHaveCount(2);
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toHaveCount(0);
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
      await expect(settingsRow(gallery)).toBeFocused();
      await kitchen.click();
      await expect(kitchen).toHaveAttribute("aria-expanded", "true");

      // A room with its own setting shows it on its row.
      await gallery.getByRole("button", { name: "Settings for Office", exact: true }).click();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Office" }).selectOption("mop");
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName("Office Mop");
      await expect(roomBox(gallery, "Living room")).toHaveAccessibleName("Living room");
      await expect(settingsRow(gallery)).toContainText("Vacuum and mop · Optimal");
    });

    test(`Escape closes the settings and returns to the row${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      await expect(settingsDialog(gallery)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(settingsDialog(gallery)).toHaveCount(0);
      await expect(settingsRow(gallery)).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
      await settingsRow(gallery).click();
      await settingsDialog(gallery).getByRole("button", { name: "Done", exact: true }).click();
      await expect(settingsDialog(gallery)).toHaveCount(0);
      await expect(settingsRow(gallery)).toBeFocused();
    });
  });
}

test("one-time settings show only changes for this clean @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await settingsRow(gallery).click();
  const dialog = settingsDialog(gallery);
  const toggle = dialog.getByRole("switch", { name: "Use shared routines" });
  await expect(dialog).toContainText("Heavy duty vacuum in Living room.");
  await dialog.screenshot({ path: info.outputPath("once.png"), scale: "css", animations: "disabled" });
  await toggle.click();
  await expect(toggle).toHaveAccessibleDescription(/Completed work still counts/);
  await expect(dialog).not.toContainText("Heavy duty vacuum in Living room.");
  await toggle.click();
  await expect(toggle).toBeChecked();
});

test("what wins is shown", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
  const rooms = roomsGroup(gallery).getByRole("checkbox");
  // Kitchen's schedule adds mopping to a vacuum clean; Living room's due
  // heavy duty pass is its effective setting.
  await expect(rooms).toHaveCount(4);
  await expect(rooms.nth(0)).toHaveAccessibleName("Kitchen Mop due");
  await expect(rooms.nth(1)).toHaveAccessibleName("Living room Vacuum · Heavy duty");
  await expect(rooms.nth(2)).toHaveAccessibleName("Office");
  await settingsRow(gallery).click();
  const why = "Also mopping Kitchen.";
  await expect(settingsDialog(gallery)).toContainText(why);
  // Without room schedules nothing is added.
  await settingsDialog(gallery).getByRole("switch", { name: "Use shared routines" }).click();
  await expect.poll(async () => (await snapshot(page)).selection.useRoomSchedule).toBe(false);
  await expect(settingsDialog(gallery)).not.toContainText(why);
  await expect(rooms.nth(0)).toHaveAccessibleName("Kitchen");
  await settingsDialog(gallery).getByRole("switch", { name: "Use shared routines" }).click();
  // A clean that already mops has nothing added.
  await settingsDialog(gallery).getByRole("combobox", { name: "Cleaning mode", exact: true }).selectOption("vacuum_and_mop");
  await expect(settingsDialog(gallery)).not.toContainText(why);
  await expect(rooms.nth(0)).not.toHaveAccessibleName(/Mop due/);
});

test("room selection refreshes the gallery preview", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready" });
  await patchState(gallery, {
    workflow: "rooms",
    selection: { ...(await snapshot(page)).selection, roomIds: [], roomSettings: [] },
  });
  const available = await page.evaluate(() => document.querySelector("matic-map-studio-gallery-v0-4-0")
    .getWorkspaceSnapshot().resources.plans.value.rooms.map(({ roomId }) => roomId));
  const send = (detail) => gallery.locator("matic-map-shell-v4").evaluate((shell, value) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail: value, bubbles: true, composed: true }),
  ), detail);
  const previewRooms = async () => page.evaluate(() => document.querySelector("matic-map-studio-gallery-v0-4-0")
    .getWorkspaceSnapshot().manualRoomPreview.value.preview.rooms.map(({ roomId }) => roomId));

  await send({ type: "toggle-room", roomId: available[0] });
  await expect.poll(previewRooms).toEqual([available[0]]);
  await send({ type: "select-all-rooms" });
  await expect.poll(previewRooms).toEqual(available);
  await send({ type: "toggle-room", roomId: available[0] });
  await expect.poll(previewRooms).toEqual(available.slice(1));
});

test("Plan search preserves selected rooms and order on a 20-room floor @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await listHeader(gallery).getByRole("button", { name: "Save as plan" }).click();
  const before = (await snapshot(page)).planDraft.rooms.map(room => room.roomId);
  await gallery.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const names = [...Array.from({ length: 13 }, (_, i) => "Room " + i), "Guest bath", "Guest suite", "Guest bedroom"];
    const rooms = [...plans.value.rooms, ...names.map((name, i) => ({
      ...plans.value.rooms[0], roomId: "extra-" + i, name,
    }))];
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...plans, value: { ...plans.value, rooms } },
    } });
  });
  const editor = gallery.locator('[data-plan-edit-group="rooms"]');
  await editor.locator(":scope > summary").click();
  const search = editor.getByRole("searchbox", { name: "Find a room" });
  await search.fill("guest");
  await expect(editor.getByText("Selected (4) · Vacuum · Optimal")).toBeVisible();
  await expect(editor.getByRole("checkbox")).toHaveCount(3);
  await panelOf(gallery).screenshot({ path: info.outputPath("twenty.png"), scale: "css", animations: "disabled" });
  await editor.getByText("Guest bedroom", { exact: true }).click();
  await expect(editor.getByRole("checkbox", { name: "Include Guest bedroom" })).toBeChecked();
  await expect(editor.getByText("Selected (5)")).toBeVisible();
  await search.fill("zzzz");
  await expect(editor.getByText("No matching rooms")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(editor.locator('[aria-labelledby="edit-rooms"]').getByRole("checkbox", { name: /^Include / })).toHaveCount(20);
  expect((await snapshot(page)).planDraft.rooms.map(room => room.roomId)).toEqual([...before, "extra-15"]);
  await gallery.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    const rooms = state.resources.plans.value.rooms.map(({ roomId }) => ({ ...state.planDraft.rooms[0], roomId }));
    element.replaceWorkspaceState({ ...state, planDraft: { ...state.planDraft, rooms, runBehavior: "ordered" } });
  });
  const order = gallery.locator('[data-plan-edit-group="cleaning-order"]');
  await order.locator(":scope > summary").click();
  const guest = order.getByRole("combobox", { name: "Position for Guest bedroom" });
  await expect(guest).toHaveValue("20");
  await guest.selectOption("1");
  await expect(guest).toHaveValue("1");
  await expect(guest).toBeInViewport();
  expect((await snapshot(page)).planDraft.rooms.map(room => room.roomId)).toEqual([
    "extra-15", ...before, ...Array.from({ length: 15 }, (_, i) => "extra-" + i),
  ]);
});

test("Skip occupied rooms explains sensor limits when enabled @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await listHeader(gallery).getByRole("button", { name: "Save as plan" }).click();
  await gallery.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    const { plans } = state.resources;
    const occupancyChoices = ["Kitchen ceiling", "Kitchen table", "Living room", "Bedroom"].map((name, index) => ({
      name, entityId: "binary_sensor.test_" + index, roomIds: [["room-a"], ["room-a"], ["room-b"], ["room-d"]][index], available: true,
    }));
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...plans, value: { ...plans.value, occupancyChoices } },
    } });
  });
  await expect(gallery.getByRole("switch", { name: /dock/i })).toHaveCount(0);
  const skip = gallery.getByRole("switch", { name: "Skip occupied rooms" });
  await skip.click();
  expect((await snapshot(page)).planDraft.returnToBase).toBe(true);
  await expect(skip).toBeChecked();
  await expect(skip).toHaveAccessibleDescription("Checks for people when the clean starts.");
  const rows = gallery.locator(".sensor-rooms");
  await expect(rows.locator("summary small")).toHaveText(["2 sensors", "1 sensor", "No sensor", "1 sensor"]);
  await gallery.locator('.plan-occupancy').evaluate(el => el.scrollIntoView({ block: "start" }));
  await panelOf(gallery).screenshot({ path: info.outputPath("skip-occupied.png"), scale: "css", animations: "disabled" });
  await rows.locator("summary").first().click();
  const auto = rows.getByRole("radio", { name: /^Automatic/ });
  await expect(auto).toBeChecked();
  await gallery.locator(".plan-occupancy").evaluate(el => el.scrollIntoView({ block: "start" }));
  await panelOf(gallery).screenshot({ path: info.outputPath("kitchen-sensors.png"), scale: "css", animations: "disabled" });
  await rows.getByRole("radio", { name: "Kitchen ceiling" }).click();
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({ "room-a": "binary_sensor.test_0" });
  const availability = status => gallery.evaluate((element, status) => {
    const state = element.getWorkspaceSnapshot();
    const plans = structuredClone(state.resources.plans);
    const choices = plans.value.occupancyChoices;
    if (status === "missing") choices.shift();
    else choices[0].available = status === "ready";
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans } });
  }, status);
  const kitchen = rows.locator("details").first();
  await availability("offline");
  await expect(kitchen.locator("summary small")).toHaveText("Unavailable");
  await expect(kitchen.getByText("Matic may clean this room even if someone’s here.")).toBeVisible();
  await expect(kitchen.getByRole("radio", { name: /Kitchen ceiling/ })).toBeChecked();
  await auto.click();
  await expect(kitchen.locator("summary small")).toHaveText("1 of 2 available");
  await expect(kitchen.getByRole("status")).toHaveCount(0);
  await availability("ready");
  await expect(kitchen.locator("summary small")).toHaveText("2 sensors");
  await rows.getByRole("radio", { name: "Kitchen ceiling" }).click();
  await availability("missing");
  await expect(kitchen.getByRole("radio", { name: "Saved sensor" })).toBeChecked();
  await expect(kitchen).not.toContainText("binary_sensor");
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({ "room-a": "binary_sensor.test_0" });
  await rows.getByRole("radio", { name: "Kitchen table" }).click();
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({ "room-a": "binary_sensor.test_1" });
  const picker = rows.getByRole("combobox", { name: "Sensor for Kitchen" });
  await expect(picker.locator('option[value="binary_sensor.test_2"]')).toHaveText("Living room");
  await picker.selectOption("binary_sensor.test_2");
  await expect(kitchen.getByText("Skip Kitchen if this sensor detects someone.")).toBeVisible();
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({ "room-a": "binary_sensor.test_2" });
  await auto.click();
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({});
  await rows.locator("summary").nth(2).click();
  const office = rows.locator("details").nth(2);
  await expect(office.getByRole("combobox", { name: "Sensor for Office" })).toHaveAccessibleDescription("Matic won’t check for people in this room.");
  await expect(office.getByText("Choose a sensor", { exact: true }).first()).toBeVisible();
  await gallery.locator(".plan-occupancy").evaluate(el => el.scrollIntoView({ block: "start" }));
  await panelOf(gallery).screenshot({ path: info.outputPath("office-sensor.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate(element => {
    const state = element.getWorkspaceSnapshot();
    const plans = structuredClone(state.resources.plans);
    for (const choice of plans.value.occupancyChoices) choice.name = "Presence";
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans } });
  });
  await expect(office.locator("select option")).toHaveText([
    "Choose a sensor", "Kitchen · Presence", "Living room · Presence", "Bedroom · Presence",
  ]);
  await office.getByRole("combobox", { name: "Sensor for Office" }).selectOption("binary_sensor.test_1");
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({ "room-c": "binary_sensor.test_1" });
  await expect(office.getByRole("radio", { name: /Kitchen · Presence/ })).toBeChecked();
  await expect(office.getByText("Skip Office if this sensor detects someone.")).toBeVisible();
  await office.evaluate(el => el.scrollIntoView({ block: "nearest" }));
  await panelOf(gallery).screenshot({ path: info.outputPath("other-room-sensor.png"), scale: "css", animations: "disabled" });
  await office.getByRole("radio", { name: /^Automatic/ }).click();
  await expect(office.locator("summary")).toBeFocused();
  await expect(office.locator("summary small")).toHaveText("No sensor");
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({});
  const setChoices = choices => gallery.evaluate((element, choices) => {
    const state = element.getWorkspaceSnapshot();
    const { plans } = state.resources;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      plans: { ...plans, value: { ...plans.value, occupancyChoices: choices } },
    } });
  }, choices);
  await office.getByRole("combobox").selectOption("binary_sensor.test_1");
  await setChoices([]);
  await expect(rows.locator("summary")).toHaveCount(1);
  await expect(rows.locator("summary")).toContainText("Office");
  await expect(rows.getByRole("radio", { name: "Saved sensor" })).toBeChecked();
  await rows.getByRole("radio", { name: /^Automatic/ }).click();
  await expect(rows).toHaveCount(0);
  await expect(skip).toBeFocused();
  await expect(skip).toHaveAccessibleDescription("No sensors found. Rooms will still be cleaned. Add an occupancy or presence sensor to a room in Home Assistant.");
  await setChoices(null);
  await expect(skip).toHaveAccessibleDescription("Sensor list unavailable. Only rooms reporting occupancy are skipped. Check each room’s sensors in Home Assistant.");
  await expect(rows).toHaveCount(0);
  await setChoices([{ name: "Desk", entityId: "binary_sensor.desk", roomIds: ["room-c"], available: true }]);
  await expect(rows.locator("summary").nth(2)).toContainText("1 sensor");
  expect((await snapshot(page)).planDraft.occupancySensors).toEqual({});
  await skip.click();
  expect((await snapshot(page)).planDraft.occupancyAware).toBe(false);
});

test("Saved order on a phone keeps room settings attached after a move @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await listHeader(gallery).getByRole("button", { name: "Save as plan" }).click();
  const order = gallery.locator('[data-plan-edit-group="cleaning-order"]');
  await order.locator(":scope > summary").click();
  await order.getByRole("radio", { name: "Saved order" }).click();
  const before = (await snapshot(page)).planDraft.rooms;
  const bedroom = order.getByRole("combobox", { name: "Position for Bedroom" });
  await expect(bedroom).toHaveValue("4");
  await order.evaluate(element => element.scrollIntoView({ block: "center" }));
  await panelOf(gallery).screenshot({ path: info.outputPath("saved-order.png"), scale: "css", animations: "disabled" });
  await bedroom.selectOption("1");
  await expect(bedroom).toHaveValue("1");
  await expect(bedroom).toBeFocused();
  expect((await snapshot(page)).planDraft.rooms).toEqual([before[3], ...before.slice(0, 3)]);
  await bedroom.selectOption("4");
  await expect(bedroom).toHaveValue("4");
  expect((await snapshot(page)).planDraft.rooms).toEqual(before);
  await order.evaluate(element => element.scrollIntoView({ block: "center" }));
  const handles = order.locator(".order-grip");
  const from = await handles.last().boundingBox();
  const to = await handles.first().boundingBox();
  for (const cancel of [true, false]) {
    await page.mouse.move(from.x + 22, from.y + 24);
    await page.mouse.down();
    await page.mouse.move(to.x + 22, to.y + 24, { steps: 8 });
    await expect(order.locator("[data-dragging]")).toHaveCount(1);
    expect((await snapshot(page)).planDraft.rooms).toEqual(before);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(bedroom).toHaveValue(cancel ? "4" : "1");
  }
  expect((await snapshot(page)).planDraft.rooms).toEqual([before[3], ...before.slice(0, 3)]);
});

test("Save as plan returns to the original room selection on discard @mobile", async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  const save = listHeader(gallery).getByRole("button", { name: "Save as plan" });
  const before = (await snapshot(page)).selection;
  await panelOf(gallery).screenshot({ path: info.outputPath("save-as-plan.png"), scale: "css", animations: "disabled" });
  await save.click();
  await expect(gallery.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(gallery.getByRole("heading", { name: "New plan", exact: true })).toBeVisible();
  await expect(gallery.getByText("Kitchen, Living room, and 2 more", { exact: true })).toBeVisible();
  await panelOf(gallery).screenshot({ path: info.outputPath("new-plan.png"), scale: "css", animations: "disabled" });
  const orderHeader = gallery.locator('[data-plan-edit-group="cleaning-order"] > summary');
  await orderHeader.click();
  const order = gallery.getByRole("radiogroup", { name: "Cleaning order" });
  await expect(orderHeader).toHaveAccessibleName("Cleaning order");
  await expect(order).toHaveAccessibleDescription("Each run starts with the rooms that have waited longest.");
  await expect(order.getByRole("radio", { name: "Smart Order" })).toBeChecked();
  await panelOf(gallery).screenshot({ path: info.outputPath("smart-order.png"), scale: "css", animations: "disabled" });
  await orderHeader.click();
  await expect(orderHeader).toHaveAccessibleName("Cleaning order Smart Order");
  await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
  const editor = gallery.locator('[data-plan-edit-group="rooms"]');
  await expect(editor.getByText("4 rooms · Vacuum · Optimal", { exact: true })).toBeVisible();
  await expect(editor.locator("[data-room-disclosure]").getByText("Vacuum · Optimal", { exact: true })).toHaveCount(0);
  await expect(editor.getByRole("searchbox")).toHaveCount(0);
  await panelOf(gallery).screenshot({ path: info.outputPath("plan-rooms.png"), scale: "css", animations: "disabled" });
  const kitchen = editor.getByRole("button", { name: "Settings for Kitchen" });
  await kitchen.click();
  const frequency = editor.locator(".frequency-choice > summary");
  await expect(frequency).toBeInViewport({ ratio: 1 });
  await expect(editor.getByText("Which cleans count?")).toHaveCount(0);
  await panelOf(gallery).screenshot({ path: info.outputPath("kitchen.png"), scale: "css", animations: "disabled" });
  const stop = editor.getByRole("switch", { name: "Smart Stop for Kitchen" });
  await stop.click();
  await expect(editor.getByRole("slider", { name: "Minimum share of estimated cleaning time for Kitchen" })).toBeVisible();
  await expect(editor.locator("#room-stop-detail")).toBeInViewport({ ratio: 1 });
  await panelOf(gallery).screenshot({ path: info.outputPath("kitchen-stop.png"), scale: "css", animations: "disabled" });
  await stop.click();
  await editor.getByRole("button", { name: "Settings for Bedroom" }).click();
  await expect(frequency).toBeInViewport({ ratio: 1 });
  await frequency.click();
  await expect(editor.locator(".frequency-choice")).toBeInViewport({ ratio: 1 });
  await expect(editor.getByRole("radio", { name: "Shared across plans" })).toHaveAccessibleDescription("Count cleans from all plans using this routine.");
  await panelOf(gallery).screenshot({ path: info.outputPath("frequency.png"), scale: "css", animations: "disabled" });
  await expect(editor.getByRole("radio")).toHaveCount(2);
  await expect(editor.getByRole("radio", { name: "This plan only" })).toBeChecked();
  await editor.getByText("Mop every few cleans", { exact: true }).click();
  await expect(editor.getByRole("spinbutton", { name: "Mop every 2 cleans" })).toBeInViewport({ ratio: 1 });
  await editor.getByText("Vary vacuum coverage", { exact: true }).click();
  await expect(editor.getByRole("spinbutton", { name: "Heavy duty vacuum every 2 cleans" })).toBeInViewport({ ratio: 1 });
  expect((await snapshot(page)).planDraft.rooms[3].cadence).toMatchObject({ scope: "plan", mopEveryN: 2 });
  expect((await snapshot(page)).planDraft.rooms.map(room => room.cleaningMode)).toEqual(["vacuum", "vacuum", "vacuum", "vacuum"]);
  await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
  await gallery.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(save).toBeVisible();
  expect((await snapshot(page)).selection).toMatchObject({ roomIds: before.roomIds, roomSettings: before.roomSettings });
});

test("Save as plan carries room settings including Smart Stop into a new plan", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms", viewport: { width: 1024, height: 768 } });
  await withSelection(page, gallery, {
    roomIds: ["room-c", "room-a"],
    roomSettings: [{ roomId: "room-c", cleaningMode: "mop", coverageSetting: "standard", smartStop: true, smartStopThreshold: 72 }, vacuum("room-a")],
  });
  await page.evaluate(() => {
    window.__intents = [];
    document.addEventListener("matic-workspace-intent", (event) => window.__intents.push(event.detail), true);
  });
  await listHeader(gallery).getByRole("button", { name: "Save as plan", exact: true }).click();
  const rooms = [
    { roomId: "room-c", cleaningMode: "mop", coverageSetting: "standard", smartStop: true, smartStopThreshold: 72 },
    { roomId: "room-a", cleaningMode: "vacuum", coverageSetting: "standard" },
  ];
  // The map's own camera reports aside.
  expect(await page.evaluate(() => window.__intents.filter((intent) => intent.type !== "set-camera"))).toEqual([
    { type: "select-plan", planId: null, origin: "rooms" },
    { type: "patch-plan-draft", patch: { rooms } },
  ]);
  const state = await snapshot(page);
  expect(state.workflow).toBe("plan");
  expect(state.planView).toBe("edit");
  expect(state.selection.planId).toBe(null);
  expect(state.planDraft.rooms).toEqual(rooms);
});

for (const [name, viewport, mobile] of [
  ["a 320 px phone", { width: 320, height: 640 }, true],
  ["400% zoom", { width: 320, height: 256 }, false],
]) {
  test(`${name}: the chip, the header and Clean 3 rooms fit${mobile ? " @mobile" : ""}`, async ({ page }) => {
    const gallery = await stage(page, "steps=rooms", viewport);
    await withSelection(page, gallery, threeRooms);
    const clean = panelOf(gallery).getByRole("button", { name: "Clean 3 rooms", exact: true });
    const fits = async (target) => {
      const box = await target.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
    };
    if (await chip(gallery).isVisible()) await fits(chip(gallery));
    await fits(clean);
    // The header shows once the sheet is up from peek.
    const expand = gallery.getByRole("button", { name: "Expand panel", exact: true });
    for (let step = 0; step < 2 && !(await listHeader(gallery).isVisible()); step += 1) await expand.press("Enter");
    await listHeader(gallery).scrollIntoViewIfNeeded();
    await fits(listHeader(gallery));
    await fits(listHeader(gallery).getByRole("button", { name: "Save as plan", exact: true }));
    // Neither the page nor the panel's scroller scrolls sideways.
    for (const body of await panelOf(gallery).locator(".sheet-body, .workflow-body").all()) {
      expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    }
    expect(await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Back at peek, Done is in reach above the sheet.
    const collapse = panelOf(gallery).getByRole("button", { name: "Collapse panel", exact: true });
    for (let step = 0; step < 2 && await collapse.isVisible() && await collapse.isEnabled(); step += 1) await collapse.press("Enter");
    await fits(chip(gallery));
    await done(gallery).click();
    expect((await snapshot(page)).workflow).toBe("none");
  });
}

test("the chip, the composer and its settings pass axe", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", viewport: { width: 1024, height: 768 } });
  const serious = async () => (await new AxeBuilder({ page }).include(GALLERY_TAG).analyze()).violations
    .filter(({ impact }) => impact === "serious" || impact === "critical");
  expect(await serious()).toEqual([]);
  await settingsRow(gallery).click();
  await expect(settingsDialog(gallery)).toBeVisible();
  // The modal fades in; axe reads colours once it has.
  await settingsDialog(gallery).evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  expect(await serious()).toEqual([]);
});

test("the room selector leaves the fitted map clear on a small phone @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await expect(chip(gallery)).toBeHidden();
  await gallery.getByRole("button", { name: "Collapse panel", exact: true }).press("Enter");
  const controls = chip(gallery);
  const scene = canvas(gallery).locator(".scene-window");
  await expect(controls).toBeVisible();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const [selection, map, floor, tools] = await Promise.all([
      controls.boundingBox(), scene.boundingBox(),
      gallery.getByRole("combobox", { name: "Choose floor" }).boundingBox(),
      gallery.getByRole("button", { name: "Map options", exact: true }).boundingBox(),
    ]);
    expect(selection.y + selection.height).toBeLessThanOrEqual(map.y);
    expect(selection.x).toBeGreaterThanOrEqual(floor.x + floor.width);
    expect(selection.x + selection.width).toBeLessThanOrEqual(tools.x);
  }
});

test("fixed mode leaves shared defaults alone when the cleaning mode changes", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "plan-cadence-shared" });
  const schedule = gallery.getByRole("group", { name: "Cleaning routine for Kitchen" });
  await chooseFrequency(schedule, "This plan only");
  await schedule.getByRole("switch", { name: "Mop every few cleans" }).click();
  await schedule.getByRole("switch", { name: "Vary vacuum coverage" }).click();
  await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("mop");
  await schedule.locator(".frequency-choice > summary").click();
  await expect(schedule.getByRole("radio", { name: "Shared across plans" })).toHaveAttribute("aria-disabled", "true");
  await chooseFrequency(schedule, "This plan only");
  await expect(schedule.getByRole("switch", { name: "Vary vacuum coverage" })).not.toBeChecked();
  await expect(schedule.getByRole("switch", { name: "Mop every few cleans" })).not.toBeChecked();
});

for (const width of [320, 390]) test(`room editor adapts to available width at ${width}px @mobile`, async ({ page }, info) => {
  const gallery = await loadGallery(page, { scenario: "plan-cadence-shared", narrow: true, viewport: { width, height: 844 } });
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  const heading = gallery.locator(".mobile-sheet .panel-heading");
  await expect(heading).toBeInViewport({ ratio: 1 });
  const row = gallery.locator('li:has(> [data-room-disclosure="room-a"])');
  await gallery.getByRole("switch", { name: "Smart Stop for Kitchen" }).click();
  await expect(row.getByRole("slider")).toBeVisible();
  await expect(row.locator(".ms-row__detail")).toHaveCount(0);
  const frequency = row.locator(".frequency-choice > summary");
  await expect(frequency).toHaveAccessibleName("Cleaning routine Shared across plans");
  const picker = await frequency.boundingBox();
  const menu = await row.getByRole("button", { name: "More for Kitchen" }).boundingBox();
  expect(picker.height).toBeGreaterThanOrEqual(44);
  expect(picker.x + picker.width).toBeLessThanOrEqual(menu.x);
  const fields = row.locator(".room-mode select");
  const tops = await fields.evaluateAll(items => items.map(item => item.offsetTop));
  expect(tops[0] === tops[1]).toBe(width === 390);
  await row.evaluate(el => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: info.outputPath(`editor-${width}.png`), scale: "css", animations: "disabled" });
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
