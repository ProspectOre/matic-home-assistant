import { expect, test } from "@playwright/test";
import { loadGallery, panelOf, patchState, snapshot } from "./map_studio_v4_gallery.mjs";
import { canvasOf, viewButton } from "./map_studio_v4_map_surface_fixture.mjs";
import { chooseRooms, focusedText, roomsGroup } from "./map_studio_v4_home_fixture.mjs";

// View and Layers stay with the map; Map display and numeric zoom live in
// Robot settings, as defined in docs/redesign/settings.md.

const viewPanel = (gallery) => canvasOf(gallery).getByRole("group", { name: "Map view" });

const openView = async (gallery) => {
  await viewButton(gallery).click();
  await expect(viewPanel(gallery)).toBeVisible();
  return viewPanel(gallery);
};

const detailsButton = (gallery) => gallery.getByRole("button", { name: "Map display", exact: true });

const detailsMenu = (gallery) => gallery.getByRole("menu", { name: "Map display" });

const snapshotFor = (gallery) => gallery.evaluate((element) => element.getWorkspaceSnapshot());

const openOptions = async (gallery) => {
  if ((await snapshotFor(gallery)).workflow !== "robot") await gallery.locator(".robot-name").click();
  await detailsButton(gallery).click();
  await expect(detailsMenu(gallery)).toBeVisible();
  return detailsMenu(gallery);
};

test.describe("View, Layers and robot map settings", () => {
  test("View offers three choices and keeps map help in its menu @mobile", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    const view = await openView(gallery);
    await expect(view.getByRole("button", { name: "3D", exact: true })).toBeVisible();
    await expect(view.getByRole("button", { name: "2D photo", exact: true })).toBeVisible();
    await expect(view.getByRole("button", { name: "2D rooms", exact: true })).toBeVisible();
    await view.getByRole("button", { name: "Map controls", exact: true }).click();
    const help = gallery.getByRole("dialog", { name: "How to move the map" });
    await expect(help.locator("dt")).toHaveText(["Touch"]);
    await expect(help).toContainText("Drag to move the map · pinch to zoom · twist two fingers to rotate");
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
  });

  test("Map display is in Robot settings and detail changes keep the menu open", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", viewport: { width: 1180, height: 760 } });
    const menu = await openOptions(gallery);
    await expect(menu.getByRole("group", { name: "Map detail" })).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: "Auto detail" })).toHaveAttribute("aria-checked", "true");
    await expect(menu.getByRole("group", { name: "Map display" })).toHaveCount(0);
    await menu.getByRole("menuitemradio", { name: "Efficient" }).click();
    await expect.poll(async () => (await snapshotFor(gallery)).quality).toBe("efficient");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(detailsButton(gallery)).toBeFocused();
  });

  test("View and Layers are absent when there is no admitted scene", async ({ page }) => {
    for (const scenario of ["empty", "access", "transition"]) {
      const gallery = await loadGallery(page, { scenario });
      await expect(gallery.getByRole("combobox", { name: "Choose floor" })).toHaveCount(0);
      await expect(viewButton(gallery)).toHaveCount(0);
      await expect(canvasOf(gallery).getByRole("button", { name: "Layers", exact: true })).toHaveCount(0);
    }
  });

  test("Escape closes View before leaving Rooms", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
    await chooseRooms(gallery).click();
    await expect(gallery.getByRole("heading", { level: 2, name: "Choose rooms" })).toBeVisible();
    const menu = await openView(gallery);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    expect((await snapshot(page)).workflow).toBe("rooms");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
  });
  test("the multi-robot header at 320 keeps a 44 px robot name and an unclipped title (R24)", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "multi-robot", viewport: { width: 320, height: 844 } });
    const robot = gallery.locator(".robot-name");
    await expect(robot).toBeVisible();
    expect((await robot.boundingBox()).height).toBeGreaterThanOrEqual(44);
    const title = gallery.getByRole("heading", { level: 1, name: "Matic Map" });
    expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const bar = gallery.locator(".app-bar");
    expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(robot.locator("bdi")).toHaveCSS("text-overflow", "ellipsis");
  });
});

const roomBox = (gallery, name) => roomsGroup(gallery).getByRole("checkbox", { name: new RegExp(`^${name}( |$)`) });

const primary = (gallery) => gallery.getByRole("button", { name: /^Clean( \d+)? rooms?$/ });

const primaryReason = (gallery) => gallery.locator("#primary-reason");

const settingsRow = (gallery) => gallery.getByRole("button", { name: /^Cleaning settings/ });

const checkLines = (gallery) => gallery.locator(".check-lines .line");

const description = (gallery) => gallery.getByRole("region", { name: "Choose rooms", exact: true }).locator("p").first();

const listHeader = (gallery) => gallery.locator(".list-header");

// Playwright refuses selectOption on an aria-disabled select, so a held
// select is changed the way a browser would report it.
const forceSelect = (select, value) => select.evaluate((element, next) => {
  element.value = next;
  element.dispatchEvent(new Event("change", { bubbles: true }));
}, value);

const plansResource = (gallery, patch) => gallery.evaluate((element, applied) => {
  const state = element.getWorkspaceSnapshot();
  element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans, ...applied } } });
}, patch);

const roomPreview = (gallery, patch) => gallery.evaluate((element, applied) => {
  const state = element.getWorkspaceSnapshot();
  element.replaceWorkspaceState({ ...state, manualRoomPreview: { ...state.manualRoomPreview, ...applied } });
}, patch);

for (const narrow of [true, false]) {
  test.describe(`the Rooms view (narrow: ${narrow})`, () => {
    test(`starts with no selection: header, collapsed settings, plain rows and a disabled Clean (R1)${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms", narrow });
      await expect(description(gallery)).toHaveText("Choose rooms on the map or in the list.");
      await expect(gallery.getByRole("heading", { level: 3, name: "Rooms to clean" })).toBeVisible();
      await expect(listHeader(gallery).getByText(/\d+ selected/)).toHaveCount(0);
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum · Optimal");
      await expect(settingsRow(gallery)).toHaveAttribute("aria-haspopup", "dialog");
      await expect(gallery.getByRole("dialog", { name: "Cleaning settings" })).toHaveCount(0);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      await expect(boxes).toHaveCount(4);
      for (const [index, name] of ["Kitchen", "Living room", "Office", "Bedroom"].entries()) {
        await expect(boxes.nth(index)).toHaveAccessibleName(name);
      }
      await expect(gallery.getByRole("button", { name: /^Settings for / })).toHaveCount(0);
      await expect(primary(gallery)).toHaveAttribute("aria-disabled", "true");
      await expect(primaryReason(gallery)).toHaveText("Can't start until you choose a named room.");
      for (const text of ["Ready", "Select rooms here", "Override shared schedule settings", "Effective cleaning preview"]) {
        await expect(panelOf(gallery).getByText(text)).toHaveCount(0);
      }
      await expect(checkLines(gallery)).toHaveCount(0);
    });

    test(`a tap on the name selects the room: the label is the 44 px target${narrow ? " @mobile" : ""}`, async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms", narrow });
      // A label has no role: it is the checkbox's own label, the whole tap target.
      const label = roomBox(gallery, "Kitchen").locator("xpath=ancestor::label");
      expect((await label.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).selection.roomIds).toEqual(["room-a"]);
      await expect(roomBox(gallery, "Kitchen")).toBeChecked();
      await expect(listHeader(gallery)).toContainText("1 room");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    });

    test("shows Checking settings… on a selected row while the check runs (R2)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await roomPreview(gallery, { status: "loading", value: null });
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleName("Kitchen Checking settings…");
      await expect(primary(gallery)).toHaveAttribute("aria-disabled", "true");
      await expect(primaryReason(gallery)).toHaveText("Waiting for the room settings check.");
    });

    test("shows each room's effective setting and the check lines above the rows (R3)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleName("Kitchen Mop due");
      await expect(roomBox(gallery, "Living room")).toHaveAccessibleName("Living room Vacuum · Heavy duty");
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName("Office");
      await expect(checkLines(gallery)).toHaveText([
        "Mop due in Kitchen",
        "Heavy duty vacuum due in Living room",
      ]);
      const lines = await checkLines(gallery).first().boundingBox();
      const rows = await roomsGroup(gallery).boundingBox();
      expect(lines.y).toBeLessThan(rows.y);
      await expect(listHeader(gallery)).toContainText("4 rooms");
      await expect(listHeader(gallery).getByRole("button", { name: "Clear", exact: true })).toBeVisible();
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum · Optimal");
      await expect(primary(gallery)).toHaveText("Clean 4 rooms");
      await expect(primary(gallery)).not.toHaveAttribute("aria-disabled", "true");
    });

    test("the settings row opens the whole-clean modal with selects and the due switch", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const body = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await expect(body).toBeVisible();
      await expect(body.getByRole("combobox", { name: "Cleaning mode" })).toHaveValue("vacuum");
      await expect(body.getByRole("combobox", { name: "Vacuum coverage" })).toHaveValue("standard");
      const due = body.getByRole("switch", { name: "Use room schedules" });
      await expect(due).toHaveAttribute("aria-checked", "true");
      await expect(due).toHaveAccessibleDescription("");
      await due.click();
      await expect.poll(async () => (await snapshot(page)).selection.useRoomSchedule).toBe(false);
      await expect(due).toHaveAttribute("aria-checked", "false");
      await expect(due).toBeVisible();

      const plain = await loadGallery(page, { scenario: "rooms", narrow });
      await settingsRow(plain).click();
      await expect(plain.getByRole("dialog", { name: "Cleaning settings" }).getByRole("combobox")).toHaveCount(2);
      await expect(plain.getByRole("switch")).toHaveCount(0);
    });

    test("a whole-clean change rewrites every room; a per-room change makes the value mixed", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await dialog.getByRole("combobox", { name: "Cleaning mode" }).selectOption("vacuum_and_mop");
      await expect.poll(async () => (await snapshot(page)).selection.roomSettings.map((room) => room.cleaningMode))
        .toEqual(["vacuum_and_mop", "vacuum_and_mop", "vacuum_and_mop", "vacuum_and_mop"]);
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum + mop · Optimal");
      await dialog.getByRole("button", { name: "Done" }).click();
      await gallery.getByRole("button", { name: "Settings for Office" }).click();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Office" }).selectOption("mop");
      await expect.poll(async () => (await snapshot(page)).selection.roomSettings.find((room) => room.roomId === "room-c").cleaningMode).toBe("mop");
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum + mop · Optimal");
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName("Office Mop");
      // A room override stays visible on its row; the settings modal continues
      // to show the whole-clean setting.
      const state = await snapshot(page);
      await patchState(gallery, { selection: { ...state.selection, roomIds: ["room-c"] } });
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum + mop · Optimal");
      await settingsRow(gallery).click();
      await expect(gallery.getByRole("dialog", { name: "Cleaning settings" }).getByRole("combobox", { name: "Cleaning mode" })).toHaveValue("vacuum_and_mop");
      await patchState(gallery, { selection: { ...state.selection, roomIds: ["room-a"] } });
      await expect(settingsRow(gallery)).toHaveAccessibleName("Cleaning settings Vacuum + mop · Optimal");
    });

    test("one disclosure opens at a time, and Mop holds the coverage select with its hint (R28)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      const box = await kitchen.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await kitchen.click();
      await expect(kitchen).toHaveAttribute("aria-expanded", "true");
      await expect(gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" })).toBeVisible();
      await expect(gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" })).toBeVisible();
      await gallery.getByRole("button", { name: "Settings for Living room" }).click();
      await expect(kitchen).toHaveAttribute("aria-expanded", "false");
      await expect(gallery.getByRole("combobox", { name: "Cleaning mode for Living room" })).toBeVisible();
      await expect(gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" })).toHaveCount(0);
      await settingsRow(gallery).click();
      await expect(gallery.getByRole("combobox", { name: /^Cleaning mode for / })).toHaveCount(0);
      const modal = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await expect(modal).toBeVisible();
      await modal.getByRole("button", { name: "Done" }).click();

      await kitchen.click();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("mop");
      const coverage = gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" });
      await expect(coverage).toHaveCount(0);
      await expect(gallery.getByRole("switch", { name: "Double-pass mopping" })).toBeVisible();
      const before = (await snapshot(page)).selection.roomSettings.find((room) => room.roomId === "room-a").coverageSetting;
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("vacuum_and_mop");
      await expect(coverage).toHaveValue(before);
      await expect(gallery.getByRole("switch", { name: "Double-pass mopping" })).toBeVisible();
      await gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" }).selectOption("vacuum");
      await expect(coverage).toHaveValue(before);
    });

    test("the settings modal stays in view, and Escape closes it back to the settings row", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(settingsRow(gallery)).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
    });

    test("Escape peels the menu, then the disclosure, then Rooms (Review Focus 4)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await chooseRooms(gallery).click();
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      await kitchen.click();
      await expect(kitchen).toHaveAttribute("aria-expanded", "true");
      const view = gallery.getByRole("button", { name: "View", exact: true });
      await view.click();
      await expect(gallery.getByRole("group", { name: "Map view" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(gallery.getByRole("group", { name: "Map view" })).toHaveCount(0);
      await expect(view).toHaveAttribute("aria-expanded", "false");
      await expect(view).toBeFocused();
      await expect(kitchen).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(kitchen).toHaveAttribute("aria-expanded", "false");
      await expect(kitchen).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
      await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);
    });

    test("Escape closes an open disclosure first and leaves Rooms second (§5 Keyboard)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "ready", narrow });
      await chooseRooms(gallery).click();
      await roomsGroup(gallery).getByText("Kitchen", { exact: true }).click();
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
      await kitchen.click();
      await gallery.getByRole("combobox", { name: "Vacuum coverage for Kitchen" }).focus();
      await page.keyboard.press("Escape");
      await expect(kitchen).toHaveAttribute("aria-expanded", "true");
      await kitchen.focus();
      await page.keyboard.press("Escape");
      await expect(kitchen).toHaveAttribute("aria-expanded", "false");
      await expect(kitchen).toBeFocused();
      expect((await snapshot(page)).workflow).toBe("rooms");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await snapshot(page)).workflow).toBe("none");
      await expect.poll(() => focusedText(page)).toMatch(/^button Choose rooms/);
    });

    test("a failed or blocked check shows one line above the rows (R4)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-failed", narrow });
      await expect(checkLines(gallery)).toHaveCount(1);
      await expect(checkLines(gallery).first()).toContainText("Home Assistant couldn't check the room settings.");
      await expect(primaryReason(gallery)).toHaveText("Can't start until Home Assistant checks the room settings.");
      const retries = (await snapshot(page)).manualRoomPreviewRetry;
      await gallery.locator(".check-lines").getByRole("button", { name: "Try again" }).click();
      await expect.poll(async () => (await snapshot(page)).manualRoomPreviewRetry).toBe(retries + 1);

      const blocked = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await blocked.evaluate((element) => {
        const { withGalleryRoomPreview } = window.__galleryModule;
        const state = element.getWorkspaceSnapshot();
        element.replaceWorkspaceState(withGalleryRoomPreview({ ...state, selection: { ...state.selection,
          roomSettings: state.selection.roomSettings.map((room) => room.roomId === "room-a" ? { ...room, cleaningMode: "mop" } : room) } },
        { blocker: "invalid_cadence_policy" }));
      });
      await expect(checkLines(blocked).last()).toHaveText("Turn off \"Use room schedules\" to use this cleaning mode.");
      await expect(primaryReason(blocked)).toHaveText("Can't start until you change the settings noted above.");
      await settingsRow(blocked).click();
      await blocked.getByRole("switch", { name: "Use room schedules" }).click();
      await expect(checkLines(blocked).last()).toHaveText("These rooms can't be cleaned with the current settings. Change the settings or the rooms, then try again.");
    });

    test("a row keeps its own schedule problem as a third line (R20)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await gallery.evaluate((element) => {
        const { withGalleryRoomPreview } = window.__galleryModule;
        element.replaceWorkspaceState(withGalleryRoomPreview(element.getWorkspaceSnapshot(), { reasons: { "room-c": ["coverage_requires_vacuum"] } }));
      });
      await expect(roomBox(gallery, "Office")).toHaveAccessibleName(/^Office The vacuum rotation needs a cleaning mode/);
      await expect(roomsGroup(gallery).locator(".problem-line .ms-icon")).toHaveCount(1);
    });

    test("at the limit the header line has no live role and unselected rows are held by it (R5)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "room-limit", narrow });
      // The scenario selects all 100 rooms; a 101st shows the held row.
      await gallery.evaluate((element) => {
        const state = element.getWorkspaceSnapshot();
        const plans = state.resources.plans.value;
        element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
          value: { ...plans, rooms: [...plans.rooms, { roomId: "room-extra", name: "Pantry" }] } } } });
      });
      const limit = gallery.locator("#rooms-limit");
      await expect(limit).toHaveText("Up to 100 rooms fit in one clean, so remove one to add another.");
      await expect(limit).not.toHaveAttribute("role", /./);
      await expect(gallery.getByRole("status").filter({ hasText: "Up to 100 rooms" })).toHaveCount(0);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      await expect(boxes).toHaveCount(101);
      const spare = boxes.nth(100);
      await expect(spare).not.toBeChecked();
      await expect(spare).toHaveAttribute("aria-disabled", "true");
      await expect(spare).toHaveAccessibleDescription("Up to 100 rooms fit in one clean, so remove one to add another.");
      await spare.dispatchEvent("click");
      expect((await snapshot(page)).selection.roomIds).toHaveLength(100);
      await expect(spare).not.toBeChecked();
    });

    test("a busy robot holds every control with one shared description and no summary (R7, R10)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-busy", narrow });
      const busy = "Can't change rooms until the robot finishes or stops.";
      await expect(description(gallery)).toHaveText(busy);
      const boxes = roomsGroup(gallery).getByRole("checkbox");
      for (let index = 0; index < await boxes.count(); index += 1) {
        await expect(boxes.nth(index)).toHaveAttribute("aria-disabled", "true");
        await expect(boxes.nth(index)).toHaveAccessibleDescription(busy);
      }
      const clear = listHeader(gallery).getByRole("button", { name: "Clear", exact: true });
      await expect(clear).toHaveAttribute("aria-disabled", "true");
      await expect(clear).toHaveAccessibleDescription(busy);
      const before = (await snapshot(page)).selection;
      await boxes.first().dispatchEvent("click");
      await clear.dispatchEvent("click");
      await settingsRow(gallery).click();
      const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
      const mode = dialog.getByRole("combobox", { name: "Cleaning mode" });
      await expect(mode).toHaveAttribute("aria-disabled", "true");
      await expect(mode).toHaveAccessibleDescription(busy);
      await forceSelect(mode, "mop");
      await expect(mode).toHaveValue("vacuum");
      const due = dialog.getByRole("switch", { name: "Use room schedules" });
      await expect(due).toHaveAttribute("aria-disabled", "true");
      await due.dispatchEvent("click");
      await dialog.getByRole("button", { name: "Done" }).click();
      await gallery.getByRole("button", { name: "Settings for Kitchen" }).click();
      const room = gallery.getByRole("combobox", { name: "Cleaning mode for Kitchen" });
      await expect(room).toHaveAttribute("aria-disabled", "true");
      await forceSelect(room, "mop");
      await expect(room).toHaveValue("vacuum");
      expect((await snapshot(page)).selection).toEqual(before);
      await expect(gallery.locator(".action-summary")).toHaveCount(0);
    });

    test("rows held by a map that is not ready say so to screen readers", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow });
      await patchState(gallery, { coherence: "verifying" });
      await expect(roomBox(gallery, "Kitchen")).toHaveAttribute("aria-disabled", "true");
      await expect(roomBox(gallery, "Kitchen")).toHaveAccessibleDescription("Waiting for the map to be ready.");
      await expect(description(gallery)).toHaveText("Choose rooms on the map or in the list.");
    });

    test("empty, loading and failed catalogs take the description slot (R9)", async ({ page }) => {
      const gallery = await loadGallery(page, { scenario: "rooms-empty", narrow });
      await expect(description(gallery)).toHaveText("This floor has no rooms yet. Name rooms in the Matic app to see them here.");
      await expect(gallery.getByRole("heading", { level: 3, name: "Rooms to clean" })).toHaveCount(0);
      await expect(settingsRow(gallery)).toHaveCount(0);
      await expect(listHeader(gallery)).toHaveCount(0);
      await expect(primaryReason(gallery)).toHaveText("Can't start until you choose a named room.");

      await plansResource(gallery, { status: "loading", value: null });
      await expect(panelOf(gallery).getByRole("status").filter({ hasText: "Loading rooms and plans…" })).toBeVisible();
      await plansResource(gallery, { status: "error", value: null });
      await expect(panelOf(gallery).getByRole("alert").filter({ hasText: "Home Assistant couldn't load rooms and plans." })).toBeVisible();
      await expect(panelOf(gallery).getByRole("button", { name: "Try again" })).toBeVisible();
    });
  });
}

test.describe("the Rooms view: RTL and forced colors", () => {
  test("mirrors the open chevron and keeps the Settings button inside its row in RTL", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await settingsRow(gallery).click();
    const modal = gallery.getByRole("dialog", { name: "Cleaning settings" });
    await expect(modal).toBeVisible();
    await expect.poll(() => settingsRow(gallery).locator(".ms-icon").evaluate((element) => {
      const { rotate, scale, transform } = getComputedStyle(element);
      return scale === "-1 1" || rotate === "-90deg" || /matrix\(-?0(\.0+)?, -?1, 1, -?0(\.0+)?/.test(transform) ? "mirrored" : `${scale} ${rotate} ${transform}`;
    })).toBe("mirrored");
    await modal.getByRole("button", { name: "Set per room" }).click();
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen" });
    await expect(kitchen).toHaveAttribute("aria-expanded", "true");
    // The row is a bare li with no role of its own: the listitem that holds the button.
    const row = await kitchen.locator("xpath=ancestor::li").boundingBox();
    const button = await kitchen.boundingBox();
    expect(button.x).toBeGreaterThanOrEqual(row.x - 0.5);
    expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  });

  // Walkthrough item 4. Chromium's emulation resolves Highlight to a
  // translucent fill and HighlightText to white, and `forced-color-adjust:
  // auto` paints a Canvas backplate behind text, so a Highlight/HighlightText
  // button must opt out of the backplate or its label sits white on white.
  // The share of light pixels inside the label's box tells the two apart: a
  // backplate fills it; glyphs on the Highlight fill do not.
  test("forced colors keep the primary and Stop labels readable and every button's text off its fill", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "forced-colours emulation is Chromium's");
    await page.emulateMedia({ forcedColors: "active" });
    const lightShare = async (locator) => {
      const box = await locator.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height) };
      });
      const png = await page.screenshot({ clip: box });
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        let light = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 600) light += 1;
        }
        return light / (pixels.length / 4);
      }, png.toString("base64"));
    };
    for (const [scenario, name, viewport] of [
      ["rooms-ready", "Clean 4 rooms", { width: 1024, height: 768 }],
      ["cleaning", "Stop cleaning", { width: 390, height: 844 }],
    ]) {
      const gallery = await loadGallery(page, { scenario, narrow: viewport.width < 600, viewport });
      // The primary is in the action bar; Stop is in the Now bar.
      const button = gallery.locator(name === "Stop cleaning" ? ".now-bar" : ".action-bar").getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toHaveCSS("forced-color-adjust", "none");
      expect(await lightShare(button)).toBeLessThan(0.6);
      const clashes = await gallery.evaluate((root) => {
        const found = [];
        const walk = (node) => {
          for (const element of node.querySelectorAll(".ms-btn, .ms-chip")) {
            const { color, backgroundColor } = getComputedStyle(element);
            if (color === backgroundColor) found.push(`${element.className}: ${color}`);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
          for (const element of node.querySelectorAll("*")) if (element.shadowRoot) walk(element.shadowRoot);
        };
        walk(root.shadowRoot ?? root);
        return found;
      });
      expect(clashes).toEqual([]);
    }
  });
});
