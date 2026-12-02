import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { STARTUP_BUDGET_BYTES, startupGraph } from "../../scripts/startup_graph.mjs";
import { installPanelFixture } from "./map_studio_v4_panel_fixture.mjs";
import { openCustomAreas, spaceTab } from "./map_studio_v4_space_nav.mjs";
import {
  armFirstMapOpportunity,
  COMPONENT_ASSETS,
  firstMapOpportunityPaths,
} from "./map_studio_v4_first_map_fixture.mjs";

test("Map Studio loads exactly its startup graph within budget and no legacy editor assets", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(async () => import("/matic_icons.js"));
  await armFirstMapOpportunity(page, fixture.panelTag);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const loaded = (await firstMapOpportunityPaths(page))
    .map((path) => path.slice(1)).sort();

  const scriptPaths = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(({ name }) => new URL(name).pathname)
    .filter((path) => path.endsWith(".js")));
  expect(scriptPaths.some((path) => /room-plan-editor|matic_map_studio\.js/u.test(path))).toBe(false);
  const graph = startupGraph();
  expect(loaded).toEqual(Object.keys(graph).sort());
  const total = Object.values(graph).reduce((sum, size) => sum + size, 0);
  expect(total, JSON.stringify(graph)).toBeLessThanOrEqual(STARTUP_BUDGET_BYTES);
});

test("first-map capture includes a script request still in flight at the marker", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  const heldChunk = readdirSync(join(COMPONENT_ASSETS, "map_studio_v4", "chunks"))
    .find((name) => /^plans-space-[^/]+\.js$/u.test(name));
  expect(heldChunk).toBeTruthy();
  const heldPath = `/map_studio_v4/chunks/${heldChunk}`;
  let releaseHeldResponse;
  let markHeldStarted;
  const heldStarted = new Promise((resolve) => { markHeldStarted = resolve; });
  await page.route((url) => {
    const parsed = new URL(url);
    return parsed.pathname === heldPath && parsed.searchParams.get("held-before-marker") === "1";
  }, (route) => new Promise((resolve) => {
    markHeldStarted();
    releaseHeldResponse = () => { void route.continue().finally(resolve); };
  }));
  await armFirstMapOpportunity(page, fixture.panelTag);
  await page.evaluate((path) => {
    window.__heldScriptResponse = fetch(`${path}?held-before-marker=1`).then((response) => response.status);
  }, heldPath);
  await heldStarted;
  await page.evaluate(() => import("/matic_icons.js"));
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  try {
    const firstFramePaths = await firstMapOpportunityPaths(page);
    expect(firstFramePaths).toContain(heldPath);
  } finally {
    releaseHeldResponse?.();
  }
  await expect.poll(() => page.evaluate(() => window.__heldScriptResponse)).toBe(200);
});

test("supported servers automatically load workspace push within the first-map gzip budget", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: {} });
  await page.evaluate(() => import("/matic_icons.js"));
  await armFirstMapOpportunity(page, fixture.panelTag);
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  // Observe map admission from inside the page's animation-frame loop. A
  // Playwright poll can run after both admission frames and hide early fetches.
  const firstFramePaths = await firstMapOpportunityPaths(page);
  const graph = startupGraph();
  expect(firstFramePaths).toEqual(Object.keys(graph).map((path) => `/${path}`).sort());
  const firstFrameBytes = firstFramePaths.reduce((total, path) =>
    total + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);
  expect(firstFrameBytes, JSON.stringify(graph)).toBeLessThanOrEqual(STARTUP_BUDGET_BYTES);

  await expect.poll(() => page.evaluate(() => performance.getEntriesByType("resource")
    .some(({ name }) => /\/chunks\/workspace-transport-[^/]+\.js$/u.test(new URL(name).pathname)))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__panelFixture.workspaceCalls
    .some(({ type }) => type === "matic_robot/workspace_subscribe"))).toBe(true);
  const workspaceCalls = await page.evaluate(() => window.__panelFixture.workspaceCalls);
  expect(workspaceCalls.length).toBeGreaterThanOrEqual(2);
  expect(workspaceCalls.every(({ mapAvailable }) => mapAvailable)).toBe(true);

  const afterSubscriptionPaths = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(({ name }) => new URL(name).pathname)
    .filter((path) => path === "/matic_icons.js" || path.startsWith("/map_studio_v4/") && path.endsWith(".js")));
  expect(afterSubscriptionPaths.some((path) => /\/chunks\/workspace-transport-[^/]+\.js$/u.test(path))).toBe(true);
  const afterSubscriptionBytes = afterSubscriptionPaths.reduce((total, path) => total
    + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);
  const transportBytes = afterSubscriptionPaths.filter((path) => /\/chunks\/workspace-transport-[^/]+\.js$/u.test(path))
    .reduce((total, path) => total + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);

  await page.waitForTimeout(2_200);
  const completePaths = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(({ name }) => new URL(name).pathname)
    .filter((path) => path === "/matic_icons.js" || path.startsWith("/map_studio_v4/") && path.endsWith(".js")));
  const completeBytes = completePaths.reduce((total, path) => total
    + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);
  const postOpportunityPaths = completePaths.filter((path) => !firstFramePaths.includes(path));
  const postOpportunityBytes = postOpportunityPaths.reduce((total, path) =>
    total + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);
  const postSubscriptionPaths = completePaths.filter((path) => !afterSubscriptionPaths.includes(path));
  const postSubscriptionBytes = postSubscriptionPaths.reduce((total, path) =>
    total + gzipSync(readFileSync(join(COMPONENT_ASSETS, path.slice(1))), { level: 9 }).byteLength, 0);
  console.info("[workspace push first-frame and deferred bytes]", JSON.stringify({
    firstFrameBytes,
    firstFramePaths,
    afterSubscriptionBytes,
    transportBytes,
    postOpportunityBytes,
    postOpportunityPaths,
    postSubscriptionBytes,
    postSubscriptionPaths,
    completeRequestedBytes: completeBytes,
    completeRequestedPaths: completePaths,
  }));
  expect(completePaths).toEqual([...new Set(completePaths)]);
  expect(firstFrameBytes + postOpportunityBytes).toBe(completeBytes);
  expect(afterSubscriptionBytes + postSubscriptionBytes).toBe(completeBytes);
  expect(postOpportunityPaths.some((path) => /\/chunks\/home-pin-resources-[^/]+\.js$/u.test(path))).toBe(true);
});

test("room preview code is requested only when Rooms opens", async ({ page }) => {
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  const requests = [];
  page.on("request", (request) => {
    if (/\/chunks\/room-preview-controller-[^/]+\.js$/u.test(request.url())) requests.push(request.url());
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  await expect.poll(() => page.evaluate((tag) =>
    document.querySelector(tag).getWorkspaceSnapshot().map.available, fixture.panelTag)).toBe(true);
  expect(requests).toEqual([]);
  await page.locator(fixture.panelTag).locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(
    new CustomEvent("matic-workspace-intent", { detail: { type: "open-workflow", workflow: "rooms" }, bubbles: true, composed: true }),
  ));
  await expect.poll(() => requests.length).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.serviceCalls.length)).toBe(0);
});

test("area catalogs stay deferred when their workflow closes during module loading", async ({ page }) => {
  let releaseAreaModule;
  const areaModuleRequest = new Promise((resolve) => {
    page.route("**/map_studio_v4/chunks/area-resources-*.js", (route) => {
      releaseAreaModule = () => resolve(route.continue());
      return new Promise(() => {});
    });
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged", userData: null }); // without a websocket, home shortcuts read no areas
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  expect(await page.evaluate(() => window.__panelFixture.areaRequests)).toEqual([]);
  await openCustomAreas(panel);
  await expect.poll(() => typeof releaseAreaModule).toBe("function");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("areas");
  await spaceTab(panel, "Home").click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("none");
  releaseAreaModule();
  await areaModuleRequest;
  await page.waitForTimeout(50);
  expect(await page.evaluate(() => window.__panelFixture.areaRequests)).toEqual([]);
});

test("a failed area module waits for explicit retry", async ({ page }) => {
  let areaModuleAttempts = 0;
  await page.route("**/map_studio_v4/chunks/area-resources-*.js", async (route) => {
    areaModuleAttempts += 1;
    if (areaModuleAttempts === 1) await route.abort();
    else await route.continue();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await openCustomAreas(panel);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("error");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.problem)).toBe("area-module-unavailable");
  await expect.poll(() => areaModuleAttempts).toBe(1);
  await page.waitForTimeout(100);
  expect(areaModuleAttempts).toBe(1);
  expect(await page.evaluate(() => window.__panelFixture.areaRequests)).toEqual([]);

  const pageUrl = page.url();
  const reloadRequest = page.waitForRequest((request) => request.isNavigationRequest() && request.url() === pageUrl);
  const reloadResponse = reloadRequest.then((request) => page.waitForResponse((candidate) => candidate.request() === request));
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  const response = await reloadResponse;
  await response.finished();
  await page.waitForLoadState("load");
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const resumedPanel = page.locator(fixture.panelTag);
  await expect.poll(() => resumedPanel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("areas");
  await expect.poll(() => areaModuleAttempts).toBe(2);
  await expect.poll(() => resumedPanel.evaluate((element) => element.getWorkspaceSnapshot().resources.areas.status)).toBe("ready");
  expect(new Set(await page.evaluate(() => window.__panelFixture.areaRequests.map(({ method }) => method)))).toEqual(new Set(["GET"]));
});

test("the Plans space loads on demand and recovers from a failed module", async ({ page }) => {
  let moduleAttempts = 0;
  await page.route("**/map_studio_v4/chunks/plans-space-*.js", async (route) => {
    moduleAttempts += 1;
    if (moduleAttempts === 1) await route.abort();
    else await route.continue();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  expect(moduleAttempts).toBe(0);
  await spaceTab(panel, "Plans").click();
  await expect.poll(() => moduleAttempts).toBe(1);
  await expect(panel.getByRole("button", { name: "Try again", exact: true })).toBeVisible();

  const pageUrl = page.url();
  const request = page.waitForRequest((candidate) => candidate.isNavigationRequest() && candidate.url() === pageUrl);
  const response = request.then((navigation) => page.waitForResponse((candidate) => candidate.request() === navigation));
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  const navigation = await response;
  await navigation.finished();
  await page.waitForLoadState("load");
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const resumed = page.locator(fixture.panelTag);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("plans");
  await expect.poll(() => moduleAttempts).toBe(2);
  await expect(resumed.locator("matic-map-plan-views-v4")).toBeVisible();
});

test("a failed Plans effects chunk reloads the workflow on explicit retry", async ({ page }) => {
  let moduleAttempts = 0;
  await page.route("**/map_studio_v4/chunks/plans-effects-*.js", async (route) => {
    moduleAttempts += 1;
    if (moduleAttempts === 1) await route.abort();
    else await route.continue();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await spaceTab(panel, "Plans").click();
  await expect.poll(() => moduleAttempts).toBe(1);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.problem)).toBe("plan-module-unavailable");
  await expect(panel.getByRole("alert").filter({ hasText: "Home Assistant couldn't load rooms and plans." })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__panelFixture.planReads)).toBe(0);

  const pageUrl = page.url();
  const request = page.waitForRequest((candidate) => candidate.isNavigationRequest() && candidate.url() === pageUrl);
  const response = request.then((navigation) => page.waitForResponse((candidate) => candidate.request() === navigation));
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  const navigation = await response;
  await navigation.finished();
  await page.waitForLoadState("load");
  await fixture.remount();
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const resumed = page.locator(fixture.panelTag);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("plans");
  await expect.poll(() => moduleAttempts).toBe(2);
  await expect.poll(() => resumed.evaluate((element) => element.getWorkspaceSnapshot().resources.plans.status)).toBe("ready");
});

test("packaged draw overlay failure shows recovery and blocks map and point edits", async ({ page }) => {
  const failedRequests = [];
  await page.route("**/map_studio_v4/chunks/draw-overlays-*.js", async (route) => {
    failedRequests.push(route.request().url());
    await route.abort();
  });
  await page.goto("/");
  const fixture = await installPanelFixture(page, { moduleSource: "packaged" });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().map.available)).toBe(true);
  await openCustomAreas(panel);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("areas");
  await panel.getByRole("button", { name: "New area", exact: true }).click();
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().workflow)).toBe("draw");
  await expect.poll(() => failedRequests.length).toBe(1);
  const shell = panel.locator("matic-map-shell-v4");
  const canvas = shell.locator("matic-map-canvas-v4");
  await expect(shell.getByRole("alert").filter({ hasText: "Map drawing isn't available" })).toBeVisible();
  await expect(shell.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(canvas.getByRole("spinbutton", { name: /coordinate for point/u })).toHaveCount(0);

  const before = await panel.evaluate((element) => element.getWorkspaceSnapshot().draw);
  const map = canvas.locator(".map-root");
  const bounds = await map.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.55, bounds.y + bounds.height * 0.55, { steps: 4 });
  await page.mouse.up();
  await map.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().draw)).toEqual(before);
});

test("Stop works when every optional JavaScript download fails @safety", async ({ page }) => {
  const startup = new Set(Object.keys(startupGraph()).map((path) => `/${path}`));
  await page.route("**/map_studio_v4/**/*.js", (route) => startup.has(new URL(route.request().url()).pathname)
    ? route.continue() : route.abort());
  const fixture = await installPanelFixture(page, {
    moduleSource: "packaged",
    initialRobotStates: { "vacuum.synthetic": { state: "cleaning", attributes: { matic_entry_id: "synthetic-entry" } } },
  });
  await page.evaluate(() => document.body.append(window.__panelFixture.createPanel()));
  const panel = page.locator(fixture.panelTag);
  await expect.poll(() => panel.evaluate((element) => element.getWorkspaceSnapshot().activity)).toBe("cleaning");
  await panel.getByRole("button", { name: "Stop cleaning", exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => window.__panelFixture.serviceCalls
    .filter(({ service }) => service === "stop_intelligent_cleaning").length)).toBe(1);
});
