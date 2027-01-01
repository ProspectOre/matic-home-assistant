import { test, expect } from "@playwright/test";
import { loadGallery, settleWorkspace } from "./map_studio_v4_gallery.mjs";

test("Diagnostic Compare with now uses the capture catalog and opens the comparison", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail" });
  await settleWorkspace(gallery);
  await expect(gallery.getByRole("region", { name: "Saved map details" })).toBeVisible();
  const details = gallery.getByRole("region", { name: "Saved map details" });
  await expect(details).toBeVisible();
  await expect(details.getByText(/Compare/)).toHaveCount(0);
  await details.evaluate((node) => { node.getRootNode().host.diagnostics = true; });
  const compare = gallery.getByRole("button", { name: "Compare with now", exact: true });
  await expect(compare).toBeEnabled();

  await compare.click();

  await expect(gallery.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  await expect(gallery.getByText("Home Assistant can't line up these maps, so they're shown side by side.", { exact: true })).toBeVisible();
  await expect(gallery.getByRole("region", { name: "Room changes" })).toHaveCount(0);
  // Each preview is named by its Map A or Map B choice, so it carries no chip or map tools.
  await expect(gallery.locator(".map-preview .ms-chip, .map-preview .map-tools")).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Compare with now", exact: true })).toHaveCount(0);
});

test("both saved maps render above the tabs and close back to details @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "history-detail", narrow: true });
  await settleWorkspace(gallery);
  const details = gallery.getByRole("region", { name: "Saved map details" });
  await expect(details).toBeVisible();
  await expect(details.getByText(/Compare/)).toHaveCount(0);
  await details.evaluate((node) => { node.getRootNode().host.diagnostics = true; });
  const compare = gallery.getByRole("button", { name: "Compare with now", exact: true });
  await compare.click();
  const scenes = gallery.locator(".workspace.comparison .map-preview .scene-canvas");
  await expect(scenes).toHaveCount(2);
  for (const scene of await scenes.all()) {
    await expect(scene).toBeInViewport({ ratio: 0.95 });
    await expect.poll(() => scene.evaluate((canvas) => canvas.clientHeight)).toBeGreaterThan(140);
  }
  await gallery.getByRole("button", { name: "Close comparison" }).click();
  await expect(details).toBeVisible();
  await expect(compare).toHaveCount(0);
  await expect(gallery.locator(".workspace.comparison")).toHaveCount(0);
});

test("Map history stays reachable when Activity has no saved maps @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "activity-empty", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("button", { name: "Map history", exact: true }).click();
  await expect(gallery.getByRole("heading", { name: "Map history", exact: true })).toBeVisible();
  await expect(gallery.getByRole("switch", { name: "Save map history" })).toHaveCount(0);
});

test("Map details prioritizes status and offers selectable text if both copy methods fail @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot-map-details", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("button", { name: /^Map details/ }).click();
  await expect(gallery.getByText("Your map is up to date.")).toBeVisible();
  await expect(gallery.getByText("Map health", { exact: true })).toBeHidden();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  const copy = gallery.getByRole("button", { name: "Copy summary" });
  await expect(copy).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("map-details.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), command: "pending" }));
  await expect(copy).toBeEnabled();
  await copy.click();
  const manual = gallery.getByRole("textbox", { name: "Support summary" });
  await expect(manual).toHaveValue(/Home Assistant: Connected\nRobot: Connected/);
  await expect(manual).toBeFocused();
  expect(await manual.evaluate((field) => field.selectionEnd - field.selectionStart)).toEqual((await manual.inputValue()).length);
  expect(await manual.inputValue()).not.toMatch(/Kitchen|House|synthetic-entry/);
  await gallery.getByText("Technical details", { exact: true }).click();
  await expect(gallery.getByText("Map health", { exact: true })).toBeVisible();
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, robotConnected: false } });
  });
  await expect(gallery.getByText(/The robot is offline\. Map updates/)).toBeVisible();
  await expect(gallery.getByText("Your map is up to date.")).toHaveCount(0);
  await expect(manual).toHaveValue(/Home Assistant: Connected\nRobot: Offline\n\nLast known map/);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, connected: false } });
  });
  await expect(manual).toHaveValue(/Home Assistant: Offline\nRobot: Unknown/);
});

test("saved map actions fit the phone without opening diagnostics @mobile", async ({page}) => {
  const gallery = await loadGallery(page, {scenario:"history-detail", narrow:true});
  await settleWorkspace(gallery);
  const details = gallery.getByRole("region", {name:"Saved map details"});
  await expect(details).toBeVisible();
  await expect(details.getByRole("button", { name: /keep|delete|replacement/i })).toHaveCount(0);
  await expect(gallery.locator(".mobile-sheet .now-bar")).toBeHidden();
  await page.screenshot({path:test.info().outputPath("saved-detail.png"), scale:"css", animations:"disabled"});
});

test("Map history settings show the policy without individual map controls @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
  await settleWorkspace(gallery);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, owner: { userKey: "walkthrough-owner", entryKey: "synthetic-entry" } });
  });
  await gallery.locator(".robot-name").click();
  await gallery.getByRole("button", { name: /^Map history/ }).click();
  await expect(gallery.getByRole("switch", { name: "Save map history" })).toBeChecked();
  await expect(gallery.getByRole("combobox", { name: "Keep history for" })).toHaveValue("30");
  await expect(gallery.getByText(/Up to 12 maps/)).toBeInViewport();
  await expect(gallery.locator("article.record")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("map-settings.png"), scale: "css", animations: "disabled" });
});

test("a tap inside an opened settings section stops holding it at the top @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot-map-details", narrow: true });
  await settleWorkspace(gallery);
  const row = gallery.getByRole("button", { name: /^Map details/ });
  await row.click();
  // Let the nested disclosure finish its own scroll before testing a later resize.
  const summary = gallery.getByText("Technical details", { exact: true });
  await summary.evaluate((node) => {
    const details = node.closest("details");
    details.addEventListener("toggle", () => { details.dataset.testToggleSettled = "true"; }, { once: true });
  });
  await summary.click();
  await expect(summary.locator("..")).toHaveAttribute("data-test-toggle-settled", "true");
  await expect(gallery.getByRole("heading", { name: "Live map", exact: true })).toBeVisible();
  const sheet = gallery.locator(".sheet-body");
  await sheet.evaluate((node) => { node.scrollTop = 0; });
  await row.evaluate((node) => node.parentElement.append(Object.assign(document.createElement("div"), { style: "block-size: 300px" })));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await sheet.evaluate((node) => node.scrollTop)).toBe(0);
});

test("Technical details distinguish unknown readings from zero failures @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot-map-details", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("button", { name: /^Map details/ }).click();
  const summary = gallery.getByText("Technical details", { exact: true });
  await summary.click();
  await expect(gallery.getByRole("heading", { name: "Live map", exact: true })).toBeVisible();
  await expect(gallery.getByText("Photo layer", { exact: true })).toBeInViewport();
  await expect(gallery.getByText("Blocked by", { exact: true })).toHaveCount(0);
  await expect(gallery.getByText("Startup failures", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("map-technical.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry: null } });
  });
  for (const key of ["Startup failures", "Stream failures", "Photo layer", "Structure layer"]) {
    await expect(gallery.locator("dt").filter({ hasText: key }).locator("+ dd")).toHaveText("Unknown");
  }
});

test("offline Home keeps the map and restores cleaning after reconnecting @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot-offline", narrow: true });
  await settleWorkspace(gallery);
  await expect(gallery.locator(".now-title")).toHaveText("Robot offline");
  // The ways to clean stay in place and say what they wait for.
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).toHaveAttribute("aria-disabled", "true");
  await expect(gallery.locator(".panel-description")).toHaveText("You can clean once it's connected again.");
  await expect(gallery.getByText("Showing the last map. Check power and Wi-Fi.", { exact: true })).toBeVisible();
  await expect.poll(() => gallery.locator(".mobile-sheet").evaluate((sheet) => sheet.offsetHeight / innerHeight)).toBeLessThan(0.45);
  await expect(gallery.getByRole("button", { name: "Activity" })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("robot-offline.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, robotConnected: true }, coherence: "current" });
  });
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).not.toHaveAttribute("aria-disabled", "true");
});

test("offline Home never promises a missing map @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "robot-offline", narrow: true });
  await settleWorkspace(gallery);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, map: { ...state.map, available: false } });
  });
  await expect(gallery.locator(".now-detail")).toHaveText("Check the robot's power and Wi-Fi.");
  await expect(gallery.getByText("Map unavailable", { exact: true })).toBeVisible();
  await expect(gallery.locator(".now-title")).toHaveText("Robot offline");
});

test("Home reconnects to Home Assistant before the robot is ready @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ha-offline", narrow: true });
  await settleWorkspace(gallery);
  const title = gallery.locator(".now-title");
  const clean = gallery.getByRole("button", { name: "Clean everything", exact: true });
  await expect(title).toHaveText("Reconnecting to Home Assistant");
  await expect(gallery.locator(".scene-window")).toBeVisible();
  await expect(gallery.getByText("Last known map · read only", { exact: true })).toBeVisible();
  await expect(gallery.locator(".map-message")).toHaveCount(0);
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByRole("button", { name: "Activity" })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("ha-reconnect.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, connected: true, robotConnected: false } });
  });
  await expect(title).toHaveText("Robot offline");
  await expect(gallery.locator(".now-detail")).toHaveText("Showing the last map. Check power and Wi-Fi.");
  await expect(gallery.locator(".panel-description")).toHaveText("You can clean once it's connected again.");
  await expect(clean).toHaveAttribute("aria-disabled", "true");
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, host: { ...state.host, robotConnected: true }, coherence: "current" });
  });
  await expect(clean).not.toHaveAttribute("aria-disabled", "true");
  await expect(gallery.getByText(/Check power and Wi-Fi/)).toHaveCount(0);
  await expect(gallery.getByText("Last known map · read only")).toHaveCount(0);
});

test("Home offers one recovery action for an unavailable map @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "map-unavailable", narrow: true });
  await settleWorkspace(gallery);
  const retry = gallery.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await expect(retry).toBeInViewport();
  await expect(gallery.locator(".clean-bar, .home-shortcuts, .panel-description")).toHaveCount(0);
  await expect(gallery.getByText("Map unavailable", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("map-unavailable.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), rechecking: true }));
  await expect(gallery.getByRole("button", { name: "Checking again" })).toHaveAttribute("aria-disabled", "true");
});

test("a limited map stays visible until verification restores choosing rooms @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "map-limited", narrow: true });
  await settleWorkspace(gallery);
  const check = gallery.getByRole("button", { name: "Check map again", exact: true });
  await expect(check).toBeInViewport();
  await expect(gallery.locator(".scene-window")).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Map options", exact: true })).toBeInViewport();
  await expect(gallery.locator(".home-shortcuts, .panel-description")).toHaveCount(0);
  await expect(gallery.locator(".now-title")).toHaveText("Map is read-only");
  await page.screenshot({ path: test.info().outputPath("map-limited.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), coherence: "current" }));
  await expect(check).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true })).toBeEnabled();
  await expect(gallery.getByRole("group", { name: "Ways to clean" })).toBeVisible();
});

test("locating offers a delayed check and clears it once the map is ready @mobile", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "transition", narrow: true });
  await settleWorkspace(gallery);
  const check = gallery.getByRole("button", { name: "Check map again", exact: true });
  await expect(gallery.locator(".now-detail")).toHaveText("Confirming the current floor");
  await expect(gallery.locator(".map-message strong")).toBeHidden();
  await expect(gallery.locator(".clean-bar, .home-shortcuts, .panel-description")).toHaveCount(0);
  await expect(check).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("locating.png"), scale: "css", animations: "disabled" });
  await page.clock.fastForward(4500);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, map: { ...state.map, floorCoherent: true } });
  });
  await expect(gallery.locator(".now-detail")).toHaveText("Checking the live map");
  await expect(check).toHaveCount(0);
  await page.clock.fastForward(4000);
  await expect(check).toBeInViewport();
  const mapFirst = gallery.getByText("map your home in the Matic app first");
  await expect(mapFirst).toHaveCount(0);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const entry = { ...state.resources.entry, mapBlockReason: "floor_plan_unavailable" };
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, entry } });
  });
  await expect(mapFirst).toBeVisible();
  await gallery.evaluate((element) => {
    element.__mapActions = [];
    element.addEventListener("matic-workspace-action", (event) => element.__mapActions.push(event.detail));
  });
  await check.click();
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), rechecking: true }));
  const pending = gallery.getByRole("button", { name: "Checking again" });
  await expect(pending).toHaveAttribute("aria-disabled", "true");
  await pending.dispatchEvent("click");
  expect(await gallery.evaluate((element) => element.__mapActions)).toEqual([{ id: "recheck-status" }]);
  await gallery.evaluate((element) => element.setScenario("ready"));
  await expect(pending).toHaveCount(0);
  await expect(check).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Choose rooms", exact: true })).toBeEnabled();
});

test("cold-start locating resets its delayed check when the robot changes @mobile", async ({ page }) => {
  await page.clock.install();
  const gallery = await loadGallery(page, { scenario: "transition", narrow: true });
  await settleWorkspace(gallery);
  const check = gallery.getByRole("button", { name: "Check map again", exact: true });
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), optionalUiReady: false }));
  await page.clock.fastForward(2000);
  await gallery.evaluate((element) => element.replaceWorkspaceState({ ...element.getWorkspaceSnapshot(), optionalUiReady: true }));
  await expect(gallery.locator(".map-message strong")).toBeHidden();
  await page.clock.fastForward(5000);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, selection: { ...state.selection, entryId: "second" },
      robots: [{ entryId: "second", label: "Second robot" }] });
  });
  await expect(gallery.locator(".now-title")).toHaveText("Locating");
  await page.clock.fastForward(4000);
  await expect(check).toHaveCount(0);
  await page.clock.fastForward(4500);
  await expect(check).toBeVisible();
  await gallery.evaluate((element) => element.setScenario("ready"));
  await page.clock.fastForward(10000);
  await expect(check).toHaveCount(0);
});

test("first setup leads to the live map without a clean @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "empty", narrow: true });
  await settleWorkspace(gallery);
  const link = gallery.getByRole("link", { name: "Open integration settings" });
  const clean = gallery.getByRole("group", { name: "Ways to clean" });
  await expect(link).toBeInViewport({ ratio: 1 });
  await expect(gallery.locator(".robot-name, .workspace-toggle")).toHaveCount(0);
  await expect(gallery.locator(".now-title")).toHaveText("Connect a robot");
  await expect(gallery.locator(".now-detail")).toHaveText("Add a robot you’ve set up in the Matic app or check its connection.");
  await expect(gallery.locator(".map-message")).toHaveText("Your map will appear here");
  // WebKit rounds the text's intersection height down by 1/64 CSS px.
  const caption = gallery.locator('[part="map-message-text"]');
  await expect(caption).toBeInViewport({ ratio: 0.999 });
  expect(await caption.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  })).toBe(true);
  await expect(clean).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("first-setup.png"), scale: "css", animations: "disabled" });
  await gallery.evaluate((element) => element.setScenario("map-unavailable"));
  await expect(link).toHaveCount(0);
  await expect(gallery.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(clean).toHaveCount(0);
  await gallery.evaluate((element) => element.setScenario("ready"));
  await expect(gallery.locator(".map-message")).toHaveCount(0);
  await expect(gallery.locator(".robot-name")).toBeVisible();
  await expect(clean).toBeVisible();
});

test("unnamed rooms leave area cleaning available until names arrive @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
  await settleWorkspace(gallery);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    const { plans, scene, runs } = state.resources;
    element.__namedResources = state.resources;
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
      scene: { ...scene, value: { ...scene.value, metadata: { ...scene.value.metadata, rooms: [] } } },
      runs: { ...runs, value: { ...runs.value, runs: [], repeatTargets: [], repeatTarget: null } },
      plans: { ...plans, value: { ...plans.value, rooms: [], plans: [] } },
    } });
  });
  const area = gallery.getByRole("button", { name: "Clean an area", exact: true });
  const rooms = gallery.getByRole("button", { name: "Choose rooms", exact: true });
  await expect(rooms).toHaveCount(0);
  await expect(area).toBeInViewport();
  await expect(gallery.locator("#home-reason")).toHaveText("Name rooms in the Matic app to clean by room.");
  await expect(gallery.getByRole("button", { name: /^Repeat last clean/ })).toHaveCount(0);
  await settleWorkspace(gallery);
  await expect(area).toHaveCSS("flex-direction", "row");
  await page.screenshot({ path: test.info().outputPath("unnamed.png"), scale: "css", animations: "disabled" });
  await area.click();
  await expect.poll(() => gallery.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("areas");
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, workflow: "none", resources: element.__namedResources });
  });
  await expect(rooms).toBeEnabled();
  await expect(gallery.getByRole("button", { name: "Clean everything", exact: true })).toBeEnabled();
  await expect(gallery.locator("#home-reason")).toHaveCount(0);
});

test("room picker supports selecting and clearing a room without starting a clean @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "ready", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("button", { name: "Choose rooms", exact: true }).click();
  const kitchen = gallery.getByRole("checkbox", { name: /^Kitchen/ });
  const heading = gallery.getByRole("heading", { name: "Choose rooms", exact: true });
  const clean = gallery.getByRole("button", { name: "Clean rooms", exact: true });
  await expect(kitchen).not.toBeChecked();
  await expect(clean).toBeDisabled();
  await expect(clean).toHaveAccessibleDescription("Select a room to start cleaning.");
  await settleWorkspace(gallery);
  await expect(heading).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("pick.png"), scale: "css", animations: "disabled" });
  await gallery.getByRole("list", { name: "Rooms to clean" }).getByText("Kitchen", { exact: true }).click();
  await expect(kitchen).toBeChecked();
  await settleWorkspace(gallery);
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(gallery.getByRole("button", { name: "Clean 1 room", exact: true })).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath("pick-one.png"), scale: "css", animations: "disabled" });
  await gallery.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(kitchen).not.toBeChecked();
  await expect(clean).toBeDisabled();
});

for (const width of [320, 390]) {
  test(`room picker finds and reviews selections across 20 rooms at ${width}px @mobile`, async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "rooms", narrow: true });
    await page.setViewportSize({ width, height: 844 });
    await gallery.evaluate((element) => {
      const state = element.getWorkspaceSnapshot();
      const { plans } = state.resources;
      const extra = ["Dining room", "Hall", "Studio", "Den", "Entry", "Garage", "Laundry", "Pantry",
        "Library", "Playroom", "Guest suite", "Nursery", "Sunroom", "Mudroom", "Upstairs bathroom", "Guest bedroom"];
      const { scene } = state.resources;
      const rooms = [...plans.value.rooms.map((room) => ({ ...room })), ...extra.map((name, i) => ({ ...plans.value.rooms[0], roomId: "extra-" + i, name }))];
      const mapped = rooms.map((room, i) => {
        const x = 10 + i % 5 * 32;
        const y = 10 + Math.floor(i / 5) * 30;
        const boundary = [[x, y], [x + 30, y], [x + 30, y + 28], [x, y + 28]];
        room.boundary = boundary.map(([a, b]) => [a * 0.05, b * 0.05]);
        return { id: room.roomId, name: room.name, identityVerified: true, boundary, center: [x + 15, y + 14] };
      });
      element.replaceWorkspaceState({ ...state, resources: { ...state.resources,
        scene: { ...scene, value: { ...scene.value, metadata: { ...scene.value.metadata, rooms: mapped } } },
        plans: { ...plans, value: { ...plans.value, rooms } },
      } });
    });
    await settleWorkspace(gallery);
    const search = gallery.getByRole("searchbox", { name: "Find a room" });
    const boxes = gallery.getByRole("list", { name: "Rooms to clean" }).getByRole("checkbox");
    await expect(boxes).toHaveCount(20);
    const overlay = gallery.locator("canvas.overlay-canvas");
    await overlay.evaluate((canvas) => {
      const context = canvas.getContext("2d");
      const draw = context.fillText.bind(context);
      canvas.labels = new Set();
      context.fillText = (text, ...args) => { canvas.labels.add(text); draw(text, ...args); };
    });
    await boxes.first().check();
    await expect.poll(() => overlay.evaluate((canvas) => canvas.labels.has("Kitchen"))).toBe(true);
    expect(await overlay.evaluate((canvas) => canvas.labels.has("Guest bedroom"))).toBe(false);
    await search.fill("GUEST");
    await expect(boxes).toHaveCount(2);
    await expect(gallery.getByRole("button", { name: "Select all" })).toHaveCount(0);
    await boxes.last().check();
    await expect.poll(() => overlay.evaluate((canvas) => canvas.labels.has("Guest bedroom"))).toBe(true);
    await search.fill("does not exist");
    await expect(gallery.getByText("No matching rooms")).toBeVisible();
    await search.press("Escape");
    await expect(boxes).toHaveCount(20);
    await boxes.last().scrollIntoViewIfNeeded();
    await expect(search).toBeInViewport();
    const selected = gallery.getByRole("button", { name: "Selected (2)", exact: true });
    await selected.click();
    await expect(boxes).toHaveCount(2);
    await expect(boxes.first()).toHaveAccessibleName(/^Kitchen/);
    await expect(boxes.last()).toHaveAccessibleName(/^Guest bedroom/);
    await expect(gallery.getByRole("button", { name: "Clean 2 rooms" })).toBeEnabled();
    const body = gallery.locator(".sheet-body");
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`pick-20-${width}.png`), scale: "css", animations: "disabled" });
    await search.fill("Pantry");
    await expect(boxes).toHaveCount(1);
    await expect(boxes.first()).toHaveAccessibleName("Pantry");
    await gallery.getByRole("button", { name: /^Cleaning settings/ }).click();
    await gallery.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(search).toHaveValue("Pantry");
    await selected.click();
    const guest = gallery.getByRole("button", { name: "Settings for Guest bedroom" });
    const guestPage = gallery.getByRole("heading", { level: 2, name: "Guest bedroom", exact: true });
    await guest.click();
    await expect(guestPage).toBeVisible();
    await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
    // The selected-only list removes the row as soon as it is unchecked.
    await gallery.getByRole("checkbox", { name: "Guest bedroom", exact: true }).click();
    await expect(boxes).toHaveCount(1);
    await gallery.getByRole("checkbox", { name: "Kitchen", exact: true }).uncheck();
    await expect(boxes).toHaveCount(20);
    await expect(gallery.getByRole("button", { name: "Clean rooms" })).toBeDisabled();
    await gallery.getByRole("button", { name: "Select all", exact: true }).click();
    await gallery.getByRole("button", { name: /^Cleaning settings/ }).click();
    await gallery.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await search.fill("Guest bedroom");
    await guest.click();
    await expect(guestPage).toBeVisible();
  });
}

test("cleaning settings target the chosen room without rewriting the others @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await settleWorkspace(gallery);
  const settings = gallery.getByRole("button", { name: /^Cleaning settings/ });
  await settings.click();
  const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
  await expect(dialog.getByRole("combobox")).toHaveCount(2);
  await expect(dialog).toContainText("Also mopping Kitchen.");
  await page.screenshot({ path: test.info().outputPath("clean-settings.png"), scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: "Done" }).click();
  await gallery.getByRole("button", { name: "Settings for Bedroom" }).click();
  const read = () => gallery.evaluate((el) => el.getWorkspaceSnapshot().selection.roomSettings.map((r) => r.cleaningMode));
  await gallery.getByRole("combobox", { name: "Cleaning mode for Bedroom" }).selectOption("mop");
  await expect.poll(read).toEqual(["vacuum", "vacuum", "vacuum", "mop"]);
  await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
  await gallery.getByRole("button", { name: "Clear", exact: true }).click();
  await gallery.getByRole("checkbox", { name: "Office" }).check();
  await settings.click();
  await expect(dialog.getByRole("button")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Done" }).click();
  await gallery.getByRole("button", { name: "Settings for Office" }).click();
  await expect(gallery.getByRole("combobox", { name: "Cleaning mode for Office" })).toBeVisible();
});

for (const width of [320, 390]) {
  test(`an open room distinguishes saved limits at ${width}px @mobile`, async ({ page }, info) => {
    const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
    await page.setViewportSize({ width, height: 844 });
    await settleWorkspace(gallery);
    await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
    await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
    const room = gallery.locator("[data-room-sheet]");
    await room.getByText("Daily clean limit", { exact: true }).click();
    await expect(room.getByRole("group", { name: "Daily clean limit for Kitchen" })).toHaveAccessibleDescription("Saves immediately for all plans and one-time cleans.");
    const choices = room.getByRole("group", { name: "Daily clean limit for Kitchen" });
    await expect(choices.getByRole("button", { pressed: true })).toHaveText("No limit");
    await choices.getByRole("button", { name: "Custom" }).click();
    await choices.getByRole("textbox").fill("10");
    await expect(choices.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(await choices.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(choices.getByRole("button", { name: "Custom" })).toBeFocused();
    await expect(room.getByRole("switch", { name: "Smart Stop for Kitchen" })).toHaveAccessibleDescription(/This clean only.*Stop sends the robot straight to the dock/);
    await settleWorkspace(gallery);
    expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (width === 390) await room.screenshot({ path: info.outputPath("open-room.png"), scale: "css", animations: "disabled" });
  });
}

test("one-time Smart Stop uses the room slider and remembers limits @mobile", async ({ page }) => {
  const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
  await settleWorkspace(gallery);
  await gallery.getByRole("button", { name: "Expand panel", exact: true }).press("Enter");
  await gallery.getByRole("button", { name: "Settings for Kitchen", exact: true }).click();
  const toggle = gallery.getByRole("switch", { name: "Smart Stop for Kitchen" });
  await toggle.click();
  const slider = gallery.getByRole("slider", { name: "Minimum share of estimated cleaning time for Kitchen" });
  const readout = gallery.locator(".stop-value");
  await expect(readout).toHaveText("50%");
  await expect(slider).toHaveValue("50");
  await slider.press("Home");
  await expect(readout).toHaveText("0%");
  await expect(slider).toHaveValue("0");
  await expect(toggle).toHaveAccessibleDescription(/This clean only.*always finish this room before docking, even without a time estimate/);
  await slider.press("End");
  await expect(readout).toHaveText("100%");
  await expect(slider).toHaveValue("100");
  await expect(toggle).toHaveAccessibleDescription(/On Stop, finish this room only if its full estimated cleaning time has elapsed.*Otherwise, dock immediately/);
  await slider.press("ArrowLeft");
  await expect(slider).toHaveValue("99");
  await toggle.click();
  await toggle.click();
  await expect(slider).toHaveValue("99");
  await slider.evaluate((input) => { input.value = "65"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await expect(slider).toHaveAttribute("aria-valuetext", "65%");
  await expect(readout).toHaveText("65%");
  await expect(toggle).toHaveAccessibleDescription(/at least 65% of its estimated cleaning time has elapsed.*Otherwise, dock immediately/);
  await slider.scrollIntoViewIfNeeded();
  await settleWorkspace(gallery);
  await gallery.locator(".room-stop").screenshot({ path: test.info().outputPath("stop-enabled.png"), scale: "css", animations: "disabled" });
  await page.screenshot({ path: test.info().outputPath("smart-stop-room.png"), scale: "css", animations: "disabled" });
  await gallery.getByRole("button", { name: "Back to Choose rooms", exact: true }).click();
  await expect(gallery.locator("[data-smart-stop]")).toContainText("Smart Stop · 65% of estimated room time");
});
