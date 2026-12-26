import { appendFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { openCustomAreas, spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { runIsUnderWay, test, workspaceState } from "./live_robot.mjs";

// Drives Matic Map in Home Assistant while the live harness plays the robot.
async function step(robot, name) {
  await robot.step(name);
}

async function robotState(robot) {
  return robot.state();
}

async function expectReadyToClean(page, robot) {
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
  const clean = page.getByRole("button", { name: "Choose rooms", exact: true });
  await expect.poll(async () => {
    const state = await workspaceState(page);
    const ready = await clean.isEnabled();
    if (ready) return "ready";
    return JSON.stringify({
      enabled: ready,
      workspace: state && {
        host: state.host,
        activity: state.activity,
        coherence: state.coherence,
        command: state.command,
        smartStop: state.smartStop,
        map: state.map,
        floor: state.floor,
        entry: state.resources.entry && {
          planRunning: state.resources.entry.planRunning,
          planRunningProjection: state.resources.entry.planRunning,
          runnerLocked: state.resources.entry.runnerLocked,
          stopSettlePending: state.resources.entry.stopSettlePending,
          nativeSessionActive: state.resources.entry.nativeSessionActive,
          nativeReconciliationPending: state.resources.entry.nativeReconciliationPending,
          mapFloorCoherent: state.resources.entry.mapFloorCoherent,
          mapSessionVerified: state.resources.entry.mapSessionVerified,
        },
        lastRun: state.lastRun && {
          runId: state.lastRun.runId,
          outcome: state.lastRun.outcome,
          completedRoomCount: state.lastRun.completedRoomCount,
          roomCount: state.lastRun.roomCount,
        },
        disabledReason: await clean.evaluate((button) => {
          const id = button.getAttribute("aria-describedby")?.split(/\s+/u)[0];
          if (!id) return null;
          const root = button.getRootNode();
          return root.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim() ?? null;
        }),
      },
    });
  }, {
    timeout: 30_000,
  }).toBe("ready");
}

async function clearRoomSelection(page) {
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  const clear = panel.getByRole("button", { name: "Clear", exact: true });
  if (await clear.isVisible()) await clear.click();
}

async function fitCurrentMap(page) {
  await page.getByRole("button", { name: "Map options", exact: true }).click();
  await page.getByRole("group", { name: "View", exact: true })
    .getByRole("button", { name: "Fit map", exact: true }).click();
}

async function mapLayers(page) {
  const panel = page.getByRole("group", { name: "Layers", exact: true });
  if (!await panel.isVisible()) await page.getByRole("button", { name: "Map options", exact: true }).click();
  return panel;
}

async function returnToTasksHome(page) {
  const home = spaceTab(page, "Home");
  if (await home.getAttribute("aria-selected") !== "true") await home.click();
  // Tabs keep each space's place, so step up from a Home detail to its root.
  const back = page.getByRole("button", { name: "Back to Home" });
  // A started clean goes Home by itself, which can take Back away before the click.
  await expect(async () => {
    if (await back.isVisible()) await back.click({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

async function runHistory(page, entryId) {
  return page.evaluate(async (id) => {
    const token = Array.from(document.querySelectorAll("*"))
      .map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
      .find((value) => typeof value === "string" && value.length > 0);
    const response = await fetch(`/api/matic_robot/runs/${encodeURIComponent(id)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const body = await response.text();
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return { status: response.status, body: body.slice(0, 200) };
    }
    return { status: response.status, data };
  }, entryId);
}

// Saved areas that finish loading later put the drawing tool back to Points.
async function areasLoaded(page) {
  await expect.poll(async () => (await workspaceState(page))?.resources.areas.status, { timeout: 30_000 }).toBe("ready");
}

async function captureNativeOwnership(page, robot, testInfo, label) {
  const simulator = await robotState(robot);
  const workspace = await workspaceState(page);
  const entry = workspace?.resources?.entry;
  const capture = {
    label,
    simulator: {
      phase: simulator.phase,
      currentArea: simulator.current_area,
      plan: simulator.plan,
      lastFinishedSession: simulator.last_finished_session && {
        historyRecorded: simulator.last_finished_session.history_recorded,
        completed: simulator.last_finished_session.completed,
        rooms: simulator.last_finished_session.rooms,
      },
      identityTrace: simulator.identity_trace.slice(-24),
    },
    session: simulator.session_trace.slice(-32),
    publishedWorkspace: workspace && {
      generation: workspace.generation,
      hostConnected: workspace.host?.connected,
      activity: workspace.activity,
      coherence: workspace.coherence,
      command: workspace.command,
      nativeSessionActive: entry?.nativeSessionActive,
      planRunning: entry?.planRunning,
      runnerLocked: entry?.runnerLocked,
      stopSettlePending: entry?.stopSettlePending,
      lastRun: workspace.lastRun && {
        outcome: workspace.lastRun.outcome,
        completedRoomCount: workspace.lastRun.completedRoomCount,
        roomCount: workspace.lastRun.roomCount,
      },
    },
  };
  await testInfo.attach(`native-session-${label}.json`, {
    body: JSON.stringify(capture, null, 2),
    contentType: "application/json",
  });
  const tracePath = process.env.MATIC_LIVE_TRACE_PATH;
  if (tracePath) {
    await appendFile(tracePath, `${JSON.stringify(capture)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

async function workspaceDiagnostics(page) {
  return page.evaluate(() => {
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (typeof element.getRequestDiagnostics === "function") {
          return element.getRequestDiagnostics();
        }
        if (element.shadowRoot) {
          const value = visit(element.shadowRoot);
          if (value) return value;
        }
      }
      return null;
    };
    return visit(document);
  });
}

function observeWorkspaceFrames(page) {
  const counts = {
    snapshots: 0,
    subscriptions: 0,
    workspaceSocketClosures: 0,
    homeAssistantSocketClosures: 0,
  };
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname === "/api/websocket") {
      socket.on("close", () => counts.homeAssistantSocketClosures += 1);
    }
    let carriedWorkspaceRequest = false;
    socket.on("framesent", ({ payload }) => {
      let message;
      if (typeof payload === "string") {
        try {
          message = JSON.parse(payload);
        } catch {
          return;
        }
      } else if (payload && typeof payload === "object") {
        message = payload;
      }
      if (message.type === "matic_robot/workspace_snapshot") {
        counts.snapshots += 1;
        carriedWorkspaceRequest = true;
      } else if (message.type === "matic_robot/workspace_subscribe") {
        counts.subscriptions += 1;
        carriedWorkspaceRequest = true;
      }
    });
    socket.on("close", () => {
      if (carriedWorkspaceRequest) counts.workspaceSocketClosures += 1;
    });
  });
  return counts;
}

async function workspaceStreamEvidence(page, entryId) {
  try {
    return await page.evaluate(async (id) => {
      const visit = (root) => {
        for (const element of root.querySelectorAll("*")) {
          if (typeof element.getRequestDiagnostics === "function") return element;
          if (element.shadowRoot) {
            const value = visit(element.shadowRoot);
            if (value) return value;
          }
        }
        return null;
      };
      const panel = visit(document);
      if (!panel) return { status: 0, entry: null, diagnostics: null, capabilities: null };
      const hass = panel.hass;
      const token = hass?.auth?.accessToken ?? hass?.auth?.data?.access_token;
      const response = await fetch("/api/matic_robot/slam_entries", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const catalog = await response.json();
      const entry = catalog.entries?.find((candidate) => candidate.entry_id === id) ?? null;
      const workspaceRpcCounts = window.__maticWorkspaceRpcCounts ?? null;
      const snapshot = entry && await hass.connection.sendMessagePromise({
        type: "matic_robot/workspace_snapshot",
        version: 1,
        entry_id: id,
      });
      return {
        status: response.status,
        entry,
        workspaceRpcCounts,
        diagnostics: panel.getRequestDiagnostics(),
        capabilities: snapshot?.capabilities ?? null,
      };
    }, entryId);
  } catch (error) {
    // HA can redirect/reload while the page is attaching its authenticated
    // connection. Treat only Playwright's navigation-context errors as a
    // transient missing observation so expect.poll can retry; surface auth,
    // API, and closed-browser failures unchanged.
    const message = error instanceof Error ? error.message : String(error);
    // 3 is Home Assistant's "connection lost", and "Load failed" is WebKit's; this read meets both when the page is still loading.
    if (/Execution context was destroyed|Cannot find context with specified id|^page\.evaluate: (?:3|TypeError: Load failed)$/mu.test(message)) {
      return { status: 0, entry: null, diagnostics: null, capabilities: null };
    }
    throw error;
  }
}

async function expectWorkspaceStream(page, robot) {
  const entryId = (await robotState(robot)).entry_id;
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const result = await workspaceStreamEvidence(page, entryId);
    return result.status === 200
      && result.capabilities?.subscription === 1
      && result.diagnostics?.workspace?.snapshotAttempts?.completed > 0
      && result.diagnostics.workspace.snapshotAttempts.failed === 0
      && result.diagnostics.workspace.activeRecovery === null
      && result.workspaceRpcCounts?.snapshot > 0
      && result.workspaceRpcCounts?.subscribe > 0;
  }, { timeout: 30_000 }).toBe(true);
}

test.beforeEach(async ({ page, robot }) => {
  if (page.url() === "about:blank") {
    await page.addInitScript(() => {
      const counts = { snapshot: 0, subscribe: 0 };
      window.__maticWorkspaceRpcCounts = counts;
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === "string") {
          try {
            const message = JSON.parse(data);
            if (message.type === "matic_robot/workspace_snapshot") counts.snapshot += 1;
            if (message.type === "matic_robot/workspace_subscribe") counts.subscribe += 1;
            if (message.type === "call_service" && message.domain === "matic_robot" && message.service === "skip_room") {
              const summary = { sent: true, success: null, errorCode: null };
              window.__maticSkipResult = summary;
              const onReply = (event) => {
                try {
                  const reply = JSON.parse(event.data);
                  if (reply.type !== "result" || reply.id !== message.id) return;
                  summary.success = reply.success;
                  summary.errorCode = reply.error?.code ?? null;
                  this.removeEventListener("message", onReply);
                } catch { /* non-JSON websocket payload */ }
              };
              this.addEventListener("message", onReply);
            }
          } catch { /* non-JSON websocket payload */ }
        }
        return send.call(this, data);
      };
    });
  }
  // Open a fresh Matic Map through Home Assistant for each scenario.
  if (page.viewportSize().width > 870) {
    await page.goto("/");
    await page.getByRole("link", { name: "Matic Map", exact: true }).click();
  } else await page.goto("/matic-map");
  await expectWorkspaceStream(page, robot);
  await returnToTasksHome(page);
});

async function callWifiSurveyService(page, service) {
  return page.evaluate(async (name) => {
    const elements = [];
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        elements.push(element);
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    const hass = elements.map((element) => element.hass).find((value) => value?.states && value?.auth);
    const token = hass?.auth?.accessToken ?? hass?.auth?.data?.access_token;
    const state = Object.entries(hass?.states ?? {}).find(([id, value]) =>
      id.startsWith("switch.") && /wi-?fi survey/i.test(`${value.attributes?.friendly_name ?? ""} ${id}`),
    );
    if (typeof token !== "string" || !state) return { status: 0, entityId: null };
    const response = await fetch(`/api/services/switch/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ entity_id: state[0] }),
    });
    return { status: response.status, entityId: state[0] };
  }, service);
}

test("rooms chosen in Matic Map are cleaned and the run finishes", async ({ page, robot }, testInfo) => {
  await step(robot, "hold_history");
  await page.goto("/matic-map");
  await expectWorkspaceStream(page, robot);
  await expect(
    page.getByRole("complementary", { name: "Cleaning panel" }).getByText("Docked", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await captureNativeOwnership(page, robot, testInfo, "initial-docked");
  const commandsBefore = (await robotState(robot)).commands.filter(({ channel }) => channel === "user_command").length;

  await page.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await page.getByRole("checkbox", { name: "Kitchen" }).check();
  await page.getByRole("checkbox", { name: "Study" }).check();
  await page.getByRole("button", { name: "Clean 2 rooms" }).click();

  // The robot receives one coverage command and starts in the Kitchen.
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");
  const started = await robotState(robot);
  expect(started.current_area).toBe("Kitchen");
  expect(started.commands.filter(({ channel }) => channel === "user_command")).toHaveLength(commandsBefore + 1);
  await captureNativeOwnership(page, robot, testInfo, "first-command-cleaning");
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning Kitchen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

  await runIsUnderWay(page);
  await step(robot, "finish_room");
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning Study" })).toBeVisible({ timeout: 30_000 });
  await captureNativeOwnership(page, robot, testInfo, "first-room-finished");
  await step(robot, "finish_room");
  await captureNativeOwnership(page, robot, testInfo, "second-room-finished");
  await step(robot, "finish_session");
  await captureNativeOwnership(page, robot, testInfo, "session-finished-history-held");
  // The robot can finish before it publishes native history. Open history
  // while that update is held and verify it does not report success early.
  await spaceTab(page, "Activity").click();
  const history = page.locator("matic-run-history-v4");
  const entryId = (await robotState(robot)).entry_id;
  expect(entryId).toBeTruthy();
  const before = await runHistory(page, entryId);
  expect(before.status).toBe(200);
  const runBefore = before.data.runs.find(({ source, rooms }) =>
    source === "home_assistant" && rooms.some(({ name }) => name === "Kitchen")
      && rooms.some(({ name }) => name === "Study"),
  );
  await captureNativeOwnership(page, robot, testInfo, "held-history-run-observation");
  expect(runBefore?.outcome).toBe("running");
  const latest = history.locator(`[data-run="${runBefore.id}"]`);
  await expect(latest).toContainText("In progress");
  const pageMarker = await page.evaluate(() => {
    const value = `${Date.now()}-${Math.random()}`;
    window.__maticRunHistoryMarker = value;
    return value;
  });
  await step(robot, "release_history");
  await captureNativeOwnership(page, robot, testInfo, "released-history");
  await step(robot, "arrive_at_dock");
  await captureNativeOwnership(page, robot, testInfo, "arrived-at-dock");
  await expect(
    page.getByRole("complementary", { name: "Cleaning panel" }).getByText("Docked", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const response = await runHistory(page, entryId);
    return response.data.runs.find(({ id }) => id === runBefore.id)?.outcome;
  }, { timeout: 30_000 }).toBe("finished");
  await expect(latest).not.toContainText("In progress", { timeout: 30_000 });
  await expect(latest).toContainText("Kitchen");
  await expect(latest).toContainText("Study");
  await latest.click();
  const clean = page.locator("matic-run-page-v4");
  await expect(clean.locator(".result")).toContainText("Finished");
  await expect(clean.locator("dd")).toHaveText(["Done", "Done"]);
  expect(await page.evaluate(() => window.__maticRunHistoryMarker)).toBe(pageMarker);
});

test("Go to room sends the docked robot to one room", async ({ page, robot }) => {
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await clearRoomSelection(page);
  const commandsBefore = (await robotState(robot)).commands.filter(
    ({ channel }) => channel === "user_command",
  ).length;

  await page.getByRole("checkbox", { name: "Study" }).check();
  await page.getByRole("button", { name: "Go to room" }).click();

  await expect.poll(async () => (await robotState(robot)).destination).toBe("Study");
  const state = await robotState(robot);
  expect(state.current_area).toBe("Study");
  // The visit sends one new navigation command and starts no coverage task.
  expect(state.commands.filter(({ channel }) => channel === "user_command")).toHaveLength(
    commandsBefore + 1,
  );

  await expect.poll(() => workspaceState(page)).toMatchObject({
    activity: "idle", currentArea: "Study", command: "idle", unconfirmedStart: false,
  });
  // Leave the shared robot docked for the next test.
  await step(robot, "arrive_at_dock");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
  // Keep the live UI assertion scoped to its status panel; the responsive
  // shell also has a second, visually hidden copy of the robot status.
  await expect(
    page.getByRole("complementary", { name: "Cleaning panel" }).getByText("Docked", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await returnToTasksHome(page);
});

test("Skip in a room's menu drops a room from a clean started in Matic Map", async ({ page, robot }) => {
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await clearRoomSelection(page);
  await page.getByRole("checkbox", { name: "Kitchen" }).check();
  await page.getByRole("checkbox", { name: "Study" }).check();
  await page.getByRole("button", { name: "Clean 2 rooms" }).click();
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");
  expect((await robotState(robot)).plan).toEqual(["Kitchen", "Study"]);
  await expect(page.locator(".now-title").filter({ hasText: "Cleaning Kitchen" })).toBeVisible();

  // Queue changes live on Home.
  await returnToTasksHome(page);
  const queue = page.getByRole("region", { name: "This clean" });
  await queue.getByRole("button", { name: "Change Study", exact: true }).click();
  try {
    await queue.getByRole("button", { name: "Skip" }).click();
    // Verify the simulated robot's queue independently of the panel's notice.
    await expect.poll(async () => {
      const { phase, plan } = await robotState(robot);
      return { phase, plan };
    }, { timeout: 30_000 }).toEqual({ phase: "cleaning", plan: ["Kitchen"] });
    await expect(page.locator("[data-notice-toast]").getByText("Study skipped.")).toBeVisible({ timeout: 30_000 });
  } catch (error) {
    try {
      const { phase, plan } = await robotState(robot);
      const state = await workspaceState(page);
      console.error("Skip evidence:", JSON.stringify({
        phase, plan, notice: state?.notice, queuePending: state?.queuePending,
        queueSource: state?.resources.queue.value?.source, queueRevision: state?.resources.queue.value?.revision,
        runId: state?.resources.queue.value?.runId, workspaceRunId: state?.lastRun?.runId,
        service: await page.evaluate(() => window.__maticSkipResult ?? null),
      }));
    } catch (evidenceError) {
      console.error("Could not collect Skip evidence:", evidenceError);
    }
    // The scenarios share a simulator. Attempt cleanup even if evidence
    // collection failed, and report its failure without masking the assertion.
    try {
      const { phase, plan } = await robotState(robot);
      if (phase === "cleaning") {
        for (let remaining = plan.length; remaining > 0 && (await robotState(robot)).current_area; remaining--) {
          await step(robot, "finish_room");
        }
        await step(robot, "finish_session");
      }
      if (phase === "cleaning" || phase === "returning") await step(robot, "arrive_at_dock");
    } catch (cleanupError) {
      console.error("Could not reset the simulated robot after Skip:", cleanupError);
    }
    throw error;
  }

  await step(robot, "finish_room");
  await step(robot, "finish_session");
  await step(robot, "arrive_at_dock");
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
});

test("a custom area is drawn, saved and cleaned through Home Assistant", async ({ page, robot }) => {
  await returnToTasksHome(page);
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  await expectReadyToClean(page, robot);
  await openCustomAreas(panel);
  await panel.getByRole("button", { name: "New area", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Draw an area" })).toBeVisible();
  await areasLoaded(page);
  await page.getByRole("button", { name: "Paint", exact: true }).click();
  await fitCurrentMap(page);
  // The simulator sends photo and structure collections over separate live
  // streams. Wait for the integration's normal completeness admission before
  // drawing; coordinate edits remain production-gated until both settle.
  await expect.poll(async () => (await workspaceState(page))?.map.complete, { timeout: 30_000 }).toBe(true);
  const map = page.getByRole("region", { name: "Interactive map" });
  await map.focus();
  await expect(map).toBeFocused();
  await map.press("Enter");
  await expect.poll(async () => (await workspaceState(page))?.draw.circles.length ?? 0).toBeGreaterThan(0);
  await panel.getByRole("button", { name: "Name and save", exact: true }).click();
  const name = panel.getByRole("textbox", { name: "Area name" });
  await expect(name).toBeVisible();
  await name.fill("E2E corner");
  await panel.getByRole("button", { name: "Save area", exact: true }).click();
  await expect(page.locator("[data-notice-toast]").getByText("Area saved", { exact: true })).toBeVisible({ timeout: 30_000 });

  const stateAfterSave = await workspaceState(page);
  const savedId = stateAfterSave.areaDraft.id;
  expect(savedId).toBe("e2e_corner");
  const areas = await page.evaluate(async ({ path }) => {
    const elements = Array.from(document.querySelectorAll("*"));
    const token = elements.map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
      .find((value) => typeof value === "string" && value.length > 0);
    const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: response.status, data: await response.json() };
  }, { path: stateAfterSave.resources.entry.areasUrl });
  expect(areas.status).toBe(200);
  expect(areas.data.areas.find(({ id }) => id === savedId)).toMatchObject({ name: "E2E corner", status: "current" });
  expect((await workspaceState(page)).draw.circles.length).toBeGreaterThan(0);

  await panel.getByRole("button", { name: "Clean this area", exact: true }).click();
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");
  const started = await robotState(robot);
  expect(started.current_area).toBe("Custom area");
  expect(started.plan).toEqual(["Custom area"]);
  await step(robot, "finish_room");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");
  await step(robot, "finish_session");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("returning");
  const beforeDock = await robotState(robot);
  expect(beforeDock.last_finished_session).toMatchObject({
    history_recorded: true,
    custom_area: true,
  });
  expect(beforeDock.last_finished_session.custom_area_circles).toHaveLength(1);
  expect(beforeDock.last_finished_session.custom_area_circles[0]).toHaveLength(3);
  await step(robot, "arrive_at_dock");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
  const entryId = (await robotState(robot)).entry_id;
  const customHistory = await runHistory(page, entryId);
  expect(customHistory.status).toBe(200);
  expect(customHistory.data.runs.some(({ source, outcome }) => source === "robot" && outcome === "finished")).toBe(true);

  // The start went to Home. Plans still has the area open.
  await spaceTab(page, "Plans").click();
  await panel.getByRole("button", { name: "More actions" }).click();
  await panel.getByRole("menuitem", { name: "Delete area" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete area?" });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(panel.getByRole("button", { name: "E2E corner", exact: false })).toHaveCount(0);
  await returnToTasksHome(page);
});

test("a Home area clean runs once without saving the drawing", async ({ page, robot }) => {
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  const before = await workspaceState(page);
  const catalogBefore = await page.evaluate(async ({ path }) => {
    const token = Array.from(document.querySelectorAll("*"))
      .map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
      .find((value) => typeof value === "string" && value.length > 0);
    const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: response.status, data: await response.json() };
  }, { path: before.resources.entry.areasUrl });
  expect(catalogBefore.status).toBe(200);
  const commandCount = (await robotState(robot)).commands.length;

  await page.getByRole("button", { name: "Clean an area", exact: true }).click();
  // Drawing opens at once when there are no saved areas, or from the empty
  // list when they weren't read yet.
  const drawing = panel.getByRole("heading", { name: "Draw an area" });
  const draw = panel.getByRole("button", { name: "Draw an area", exact: true });
  await expect(drawing.or(draw)).toBeVisible();
  if (await draw.isVisible()) await draw.click();
  await expect(drawing).toBeVisible();
  await expect.poll(async () => (await workspaceState(page))?.areaOrigin).toBe("home");
  await areasLoaded(page);
  await page.getByRole("button", { name: "Paint", exact: true }).click({ timeout: 12_000 });
  await fitCurrentMap(page);
  await expect.poll(async () => (await workspaceState(page))?.map.complete, { timeout: 30_000 }).toBe(true);
  const map = page.getByRole("region", { name: "Interactive map" });
  await map.focus();
  await map.press("Enter");
  await expect.poll(async () => (await workspaceState(page))?.draw.circles.length ?? 0).toBeGreaterThan(0);
  await panel.getByRole("button", { name: "Review", exact: true }).click();
  const cleanOnce = panel.getByRole("button", { name: "Clean once", exact: true });
  await expect(cleanOnce).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Save area", exact: true })).toBeDisabled();

  const reviewed = await workspaceState(page);
  const catalogAfterReview = await page.evaluate(async ({ path }) => {
    const token = Array.from(document.querySelectorAll("*"))
      .map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
      .find((value) => typeof value === "string" && value.length > 0);
    const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: response.status, data: await response.json() };
  }, { path: reviewed.resources.entry.areasUrl });
  expect(catalogAfterReview.status).toBe(200);
  expect(catalogAfterReview.data.areas.map(({ id }) => id)).toEqual(catalogBefore.data.areas.map(({ id }) => id));
  expect((await robotState(robot)).commands).toHaveLength(commandCount);

  await cleanOnce.click();
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");
  const started = await robotState(robot);
  expect(started.current_area).toBe("Custom area");
  expect(started.plan).toEqual(["Custom area"]);
  expect(started.commands).toHaveLength(commandCount + 1);
  await step(robot, "finish_room");
  await step(robot, "finish_session");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("returning");
  expect((await robotState(robot)).last_finished_session).toMatchObject({
    history_recorded: true,
    custom_area: true,
  });
  await step(robot, "arrive_at_dock");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");

  const finalWorkspace = await workspaceState(page);
  const catalogAfterClean = await page.evaluate(async ({ path }) => {
    const token = Array.from(document.querySelectorAll("*"))
      .map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
      .find((value) => typeof value === "string" && value.length > 0);
    const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: response.status, data: await response.json() };
  }, { path: finalWorkspace.resources.entry.areasUrl });
  expect(catalogAfterClean.status).toBe(200);
  expect(catalogAfterClean.data.areas.map(({ id }) => id)).toEqual(catalogBefore.data.areas.map(({ id }) => id));
  await returnToTasksHome(page);
});

test("the native schedule appears in Activity", async ({ page, robot }) => {
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  await spaceTab(page, "Activity").click();
  const history = page.locator("matic-run-history-v4");
  const next = history.getByRole("region", { name: "Next clean" });
  await expect(next).toContainText("Live schedule sample", { timeout: 30_000 });
});

test("the Wi-Fi signal layer reads a real survey cell and follows its switch", async ({ page, robot }) => {
  await returnToTasksHome(page);
  const panel = page.getByRole("complementary", { name: "Cleaning panel" });
  await expectReadyToClean(page, robot);
  const wifi = (await mapLayers(page)).getByRole("button", { name: /Wi-Fi signal/ });
  await expect(wifi).toBeVisible();
  await wifi.click();
  await expect(wifi).toHaveAttribute("aria-pressed", "true");
  await expect(wifi).toContainText("Turn on Wi-Fi survey in Home Assistant, then clean a room.");

  const enabled = await callWifiSurveyService(page, "turn_on");
  expect(enabled.status).toBe(200);
  expect(enabled.entityId).toBeTruthy();
  // On a phone Map options covers the panel.
  await page.getByRole("button", { name: "Map options", exact: true }).click();
  await panel.getByRole("button", { name: "Choose rooms", exact: true }).click();
  await clearRoomSelection(page);
  await panel.getByRole("checkbox", { name: "Kitchen" }).check();
  await page.getByRole("button", { name: "Clean 1 room", exact: true }).click();
  await step(robot, "queue_wifi_sample");
  await expect.poll(async () => (await robotState(robot)).phase).toBe("cleaning");

  const heatmapUrl = (await workspaceState(page)).resources.entry.wifiHeatmapUrl;
  await expect.poll(async () => {
    const payload = await page.evaluate(async (path) => {
      const elements = Array.from(document.querySelectorAll("*"));
      const token = elements.map((element) => element.hass?.auth?.accessToken ?? element.hass?.auth?.data?.access_token)
        .find((value) => typeof value === "string" && value.length > 0);
      const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      return response.json();
    }, heatmapUrl);
    return payload.cells.length;
  }, { timeout: 15_000 }).toBeGreaterThan(0);

  const updatedWifi = (await mapLayers(page)).getByRole("button", { name: /Wi-Fi signal/ });
  await updatedWifi.click();
  await updatedWifi.click();
  await expect(updatedWifi).toHaveAttribute("aria-pressed", "true");
  await expect(updatedWifi).toContainText("Measured during cleaning");
  await expect.poll(async () => (await workspaceState(page)).wifiSignal.cells.length).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  const coverage = page.locator("[data-wifi-coverage]");
  // Small screens open the key folded.
  if (!await coverage.isVisible()) await page.locator(".wifi-legend summary").first().click();
  await expect(coverage).toBeVisible();
  await expect(coverage).toContainText("Color shows the signal where it has been.");

  await step(robot, "finish_room");
  await step(robot, "finish_session");
  await step(robot, "arrive_at_dock");
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  const disabled = await callWifiSurveyService(page, "turn_off");
  expect(disabled.status).toBe(200);
  // Display and collection are independent; toggling either while docked keeps the survey.
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
  const dockedWifi = (await mapLayers(page)).getByRole("button", { name: /Wi-Fi signal/ });
  await expect(dockedWifi).toHaveAttribute("aria-pressed", "true");
  await dockedWifi.click();
  await expect(dockedWifi).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await workspaceState(page)).wifiSignal).toBeNull();
  await dockedWifi.click();
  await expect(dockedWifi).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => {
    const state = await workspaceState(page);
    return { activity: state.activity, mode: state.dataMode, readOnly: state.floor.readOnly,
      status: state.wifiSignal?.status, surveying: state.wifiSignal?.surveying, cells: state.wifiSignal?.cells.length };
  }).toMatchObject({ activity: "docked", mode: "live", readOnly: false, status: "ready", surveying: false, cells: expect.any(Number) });
  const savedCells = (await workspaceState(page)).wifiSignal.cells;
  expect(savedCells.length).toBeGreaterThan(0);
  expect((await callWifiSurveyService(page, "turn_on")).status).toBe(200);
  await dockedWifi.click();
  await dockedWifi.click();
  await expect.poll(async () => (await workspaceState(page)).wifiSignal?.surveying).toBe(true);
  expect((await workspaceState(page)).wifiSignal.cells).toEqual(savedCells);
  expect((await callWifiSurveyService(page, "turn_off")).status).toBe(200);
  await dockedWifi.click();
  await dockedWifi.click();
  await expect.poll(async () => {
    const layer = (await workspaceState(page)).wifiSignal;
    return layer?.status === "ready" && layer.surveying === false && layer.cells.length > 0;
  }).toBe(true);
  expect((await workspaceState(page)).wifiSignal.cells).toEqual(savedCells);
  await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
});

test("Home Assistant reconnect restores fresh robot state without replaying commands", async ({ page, robot }) => {
  const workspaceFrames = observeWorkspaceFrames(page);
  const homeAssistantTransport = { opened: 0, current: null, offline: false };
  await page.routeWebSocket((url) => url.pathname === "/api/websocket", (route) => {
    // Safari's offline emulation still opens sockets.
    if (homeAssistantTransport.offline) return void route.close();
    const server = route.connectToServer();
    homeAssistantTransport.opened += 1;
    homeAssistantTransport.current = server;
  });
  const setOffline = async (offline) => {
    homeAssistantTransport.offline = offline;
    await page.context().setOffline(offline);
  };
  let scripts = 0;
  page.on("request", (request) => { if (request.resourceType() === "script") scripts += 1; });
  await page.reload();
  await returnToTasksHome(page);
  await expectReadyToClean(page, robot);
  await expect.poll(() => homeAssistantTransport.opened).toBeGreaterThan(0);
  const initial = await robotState(robot);
  const commandCount = initial.commands.length;
  await expect.poll(() => workspaceFrames.snapshots).toBeGreaterThan(0);
  await expect.poll(() => workspaceFrames.subscriptions).toBeGreaterThan(0);
  await expectWorkspaceStream(page, robot);
  // A module cut off while it loads stays broken until the page is reloaded.
  await expect(async () => {
    const before = scripts;
    await page.waitForTimeout(500);
    expect(scripts).toBe(before);
  }).toPass({ timeout: 10_000 });
  const snapshotsBeforeDisconnect = workspaceFrames.snapshots;
  const closuresBeforeDisconnect = workspaceFrames.workspaceSocketClosures;
  const homeAssistantClosuresBeforeDisconnect = workspaceFrames.homeAssistantSocketClosures;

  let homeAssistantSocketsBeforeFinalReconnect = null;
  try {
    await setOffline(true);
    const clean = page.getByRole("complementary", { name: "Cleaning panel" })
      .getByRole("button", { name: "Choose rooms", exact: true });
    const firstSocket = homeAssistantTransport.current;
    expect(firstSocket).toBeTruthy();
    // Chromium's offline emulation blocks fetches but keeps established sockets
    // open. Close the routed server side while offline to test HA's actual
    // disconnect/reconnect handling rather than treating lost fetches as a drop.
    await firstSocket.close({ code: 3000, reason: "test-owned offline interruption" });
    await expect.poll(() => workspaceFrames.homeAssistantSocketClosures)
      .toBeGreaterThan(homeAssistantClosuresBeforeDisconnect);
    await expect.poll(async () => (await workspaceState(page))?.host.connected, {
      timeout: 30_000,
    }).toBe(false);
    await expect.poll(async () => !(await clean.isVisible()) || await clean.isDisabled())
      .toBe(true);

    await expect.poll(() => workspaceFrames.workspaceSocketClosures, {
      timeout: 30_000,
    }).toBeGreaterThan(closuresBeforeDisconnect);

    // The independent loopback control API still reaches the simulator while
    // the browser is offline. This changes reported state without a robot command.
    await step(robot, "move_reported_area");
    await expect.poll(async () => (await robotState(robot)).current_area).toBe("Study");
    expect((await robotState(robot)).commands).toHaveLength(commandCount);

    const homeAssistantSocketsBeforeReconnect = homeAssistantTransport.opened;
    await setOffline(false);
    await expect.poll(() => homeAssistantTransport.opened, { timeout: 30_000 })
      .toBeGreaterThan(homeAssistantSocketsBeforeReconnect);
    await expect.poll(async () => (await workspaceState(page))?.host.connected, {
      timeout: 30_000,
    }).toBe(true);
    await expect.poll(async () => (await workspaceState(page))?.currentArea).toBe("Study");

    await expect.poll(async () => {
      const diagnostics = (await workspaceDiagnostics(page))?.workspace;
      return diagnostics?.activeRecovery === null
        && diagnostics.snapshotAttempts.completed >= 1;
    }, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => workspaceFrames.snapshots, {
      timeout: 30_000,
    }).toBeGreaterThan(snapshotsBeforeDisconnect);

    // Enter a dirty, unsaved area draft locally, then verify its write gate
    // closes during a second real browser network outage.
    await openCustomAreas(page);
    await page.getByRole("button", { name: "New area", exact: true }).click();
    await areasLoaded(page);
  await page.getByRole("button", { name: "Paint", exact: true }).click();
    await fitCurrentMap(page);
    await expect.poll(async () => (await workspaceState(page))?.map.complete, {
      timeout: 30_000,
    }).toBe(true);
    const map = page.getByRole("region", { name: "Interactive map" });
    await map.focus();
    await map.press("Enter");
    await expect.poll(async () => (await workspaceState(page))?.draw.circles.length ?? 0)
      .toBeGreaterThan(0);
    const panel = page.getByRole("complementary", { name: "Cleaning panel" });
    await panel.getByRole("button", { name: "Name and save", exact: true }).click();
    await panel.getByRole("textbox", { name: "Area name" }).fill("Reconnect guard draft");
    await expect(panel.getByRole("button", { name: "Save area", exact: true })).toBeEnabled();

    const homeAssistantClosuresBeforeSecondDisconnect = workspaceFrames.homeAssistantSocketClosures;
    const workspaceClosuresBeforeSecondDisconnect = workspaceFrames.workspaceSocketClosures;
    await setOffline(true);
    const save = panel.getByRole("button", { name: "Save area", exact: true });
    const secondSocket = homeAssistantTransport.current;
    expect(secondSocket).toBeTruthy();
    homeAssistantSocketsBeforeFinalReconnect = homeAssistantTransport.opened;
    await secondSocket.close({ code: 3000, reason: "test-owned offline interruption" });
    await expect.poll(() => workspaceFrames.homeAssistantSocketClosures)
      .toBeGreaterThan(homeAssistantClosuresBeforeSecondDisconnect);
    await expect.poll(() => workspaceFrames.workspaceSocketClosures)
      .toBeGreaterThan(workspaceClosuresBeforeSecondDisconnect);
    await expect.poll(async () => (await workspaceState(page))?.host.connected, {
      timeout: 30_000,
    }).toBe(false);
    await expect.poll(async () => !(await save.isVisible()) || await save.isDisabled())
      .toBe(true);
    expect((await robotState(robot)).commands).toHaveLength(commandCount);
  } finally {
    await setOffline(false);
    if (homeAssistantSocketsBeforeFinalReconnect !== null) {
      await expect.poll(() => homeAssistantTransport.opened, { timeout: 30_000 })
        .toBeGreaterThan(homeAssistantSocketsBeforeFinalReconnect);
    }
    await step(robot, "arrive_at_dock");
    await expect.poll(async () => (await robotState(robot)).phase).toBe("docked");
    await expect.poll(async () => (await workspaceState(page))?.host.connected, {
      timeout: 30_000,
    }).toBe(true);
    expect((await robotState(robot)).commands).toHaveLength(commandCount);
  }
});

test("the map title opens the Home Assistant drawer on a phone", async ({ page }) => {
  const desktop = page.viewportSize();
  test.skip(desktop.width <= 870, "the drawer is already the only sidebar");
  const drawer = page.getByRole("button", { name: "Matic Map · Open Home Assistant sidebar", exact: true });
  const mapLink = page.getByRole("link", { name: "Matic Map", exact: true });
  await expect(drawer).toHaveCount(0);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(mapLink).not.toBeInViewport();
    await drawer.click();
    await expect(mapLink).toBeInViewport({ ratio: 0.95 });
    // Outstanding repairs can add a count to the name of HA's Settings link.
    const settings = page.getByRole("link", { name: /\bSettings\b/ });
    await expect(settings).toBeVisible();
    await settings.click();
    await expect(page).toHaveURL(/\/config(?:\/|$)/);
    await expect(mapLink).not.toBeInViewport();
    await page.goBack();
    await expect(drawer).toBeInViewport({ ratio: 0.95 });
  } finally {
    if (!page.isClosed()) await page.setViewportSize(desktop);
  }
  await expect(drawer).toHaveCount(0);
});

// The browser fixtures set Home Assistant's 14px root font by hand; this is the page itself.
test("Home Assistant's page gives Matic Map its designed text sizes", async ({ page }) => {
  await expect(page.getByRole("button", { name: "Choose rooms", exact: true })).toHaveCSS("font-size", "15px");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("14px");
});
