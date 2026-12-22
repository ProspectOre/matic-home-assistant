import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const bundle = await build({
  stdin: {
    contents: 'export { parseCatalog } from "./frontend/map-studio-v4/backend-contracts"; export { parsePose } from "./frontend/map-studio-v4/pose-contract"; export { parseQueueSnapshot } from "./frontend/map-studio-v4/queue-contracts"; export { parseHistoryCatalog } from "./frontend/map-studio-v4/history-catalog"; export { parsePlansCatalog } from "./frontend/map-studio-v4/plan-catalog"; import { areaCatalogHelpers } from "./frontend/map-studio-v4/plan-catalog"; import { parseAreasCatalog as parseAreas } from "./frontend/map-studio-v4/area-catalog"; import * as geometry from "./frontend/map-studio-v4/area-outline"; export const parseAreasCatalog = value => parseAreas(value, areaCatalogHelpers, geometry); export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});

test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== "chromium", "Backend contract checks run once in Chromium");
});

test("catalog, pose, history, and area parsers reject their own malformed root shapes", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseAreasCatalog, parseCatalog, parseHistoryCatalog, parsePose } = await import("/backend-contracts.js");
    const cases = [
      ["catalog", parseCatalog, {}, "invalid-catalog-entries"],
      ["pose", parsePose, { position: null }, "invalid-pose-source"],
      ["history", parseHistoryCatalog, {}, "invalid-history-floors"],
      ["areas", parseAreasCatalog, { rooms: [], scene_url: "/api/matic_robot/scene" }, "invalid-area-list"],
    ];
    return cases.map(([name, parse, payload, expected]) => {
      try {
        parse(payload);
        return { name, code: null, expected };
      } catch (error) {
        return { name, code: error.code ?? null, expected };
      }
    });
  });

  expect(result).toEqual([
    { name: "catalog", code: "invalid-catalog-entries", expected: "invalid-catalog-entries" },
    { name: "pose", code: "invalid-pose-source", expected: "invalid-pose-source" },
    { name: "history", code: "invalid-history-floors", expected: "invalid-history-floors" },
    { name: "areas", code: "invalid-area-list", expected: "invalid-area-list" },
  ]);
});

test("queue parser preserves settings and validates the source", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseQueueSnapshot } = await import("/backend-contracts.js");
    const queue = parseQueueSnapshot({
      queue_revision:"p"+"b".repeat(64), entry_id: "entry-a", run_id: "run-a", source: "executor", observed_at: 100, current_room_id: null,
      steps: [
        { kind: "area", id: "area-rug", name: "Rug", position: "current", source: "executor",
          cleaning_mode: "mop", coverage_setting: "standard" },
        { kind: "room", id: "room-a", name: "Kitchen", position: "waiting", source: "executor",
          cleaning_mode: null, coverage_setting: null },
      ],
      areas: [{ id: "area-rug", name: "Rug", cleaning_mode: "mop", coverage_setting: "standard" }],
      past: [{ kind: "room", id: "room-b", name: "Study", confirmed: true, cleaning_mode: "vacuum", coverage_setting: "quick" }],
    });
    const valid = { queue_revision:"r"+"c".repeat(64), entry_id: "entry-a", run_id: null, source: "robot", observed_at: null,
      current_room_id: null, steps: [], areas: [], past: [] };
    const step = { kind: "room", id: "room-a", name: "Kitchen", position: "current", source: "robot",
      cleaning_mode: null, coverage_setting: null };
    const area = { id: "area-rug", name: "Rug", cleaning_mode: null, coverage_setting: null };
    const code = (value) => {
      try {
        parseQueueSnapshot(value);
        return "";
      } catch (error) { return error.code; }
    };
    return { queue, invalid: [
      code({ ...valid, source: "guessed" }),
      code({ ...valid, steps: undefined }),
      code({ ...valid, areas: undefined }),
      code({ ...valid, past: undefined }),
      code({ ...valid, past: [{ kind: "floor", id: "a", name: "A", confirmed: true, cleaning_mode: null, coverage_setting: null }] }),
      code({ ...valid, steps: [{ ...step, kind: "zone" }] }),
      code({ ...valid, steps: [{ ...step, position: "next" }] }),
      code({ ...valid, steps: [{ ...step, source: "guessed" }] }),
      code({ ...valid, steps: [{ ...step, cleaning_mode: "steam" }] }),
      code({ ...valid, areas: [{ ...area, coverage_setting: "deep" }] }),
      code({ ...valid, areas: [{ ...area, id: "" }] }),
    ] };
  });

  expect(result.queue).toMatchObject({
    source: "executor",
    steps: [
      { kind: "area", id: "area-rug", position: "current", source: "executor", cleaningMode: "mop", coverageSetting: "standard" },
      { kind: "room", id: "room-a", position: "waiting", cleaningMode: null, coverageSetting: null },
    ],
    areas: [{ id: "area-rug", name: "Rug", cleaningMode: "mop", coverageSetting: "standard" }],
    past: [{ kind: "room", id: "room-b", name: "Study", confirmed: true, cleaningMode: "vacuum", coverageSetting: "quick" }],
  });
  expect(result.invalid).toEqual([
    "invalid-queue-source", "invalid-queue-steps", "invalid-queue-areas", "invalid-queue-past", "invalid-queue-kind", "invalid-queue-kind",
    "invalid-queue-position", "invalid-queue-step-source", "invalid-queue-mode", "invalid-queue-setting",
    "invalid-queue-area-id",
  ]);
});

test("queue step names use the native UTF-8 byte limit", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseQueueSnapshot } = await import("/backend-contracts.js");
    return ["a".repeat(129), "é".repeat(128), "é".repeat(129)].map((name) => {
      try {
        return parseQueueSnapshot({
          queue_revision:"r"+"c".repeat(64), entry_id: "entry-a", run_id: "run-a", source: "robot", observed_at: 100,
          current_room_id: "room-a", areas: [], past: [], steps: [{ kind: "room", id: "room-a", name, position: "current",
            source: "robot", cleaning_mode: null, coverage_setting: null }],
        }).steps[0].name;
      } catch (error) { return error.code; }
    });
  });
  expect(result).toEqual(["a".repeat(129), "é".repeat(128), "invalid-queue-step-name"]);
});

test("pose heading is kept only beside a position and inside one turn", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parsePose } = await import("/backend-contracts.js");
    const pose = (position, heading) => parsePose({
      position, heading, source: "exact_pose", scene_revision: null, scene_epoch: null,
      map_floor_coherent: true, map_session_key: null, pose_age_seconds: 0,
    }).heading;
    return [
      pose([1, 2], 1.25),
      pose([1, 2], -Math.PI),
      pose([1, 2], 4),
      pose([1, 2], "1"),
      pose([1, 2], undefined),
      pose(null, 1.25),
    ];
  });
  expect(result).toEqual([1.25, -Math.PI, null, null, null, null]);
});

test("pose age is kept only inside the server's freshness window", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parsePose } = await import("/backend-contracts.js");
    const base = {
      position: [1, 2], source: "exact_pose", scene_revision: null, scene_epoch: null,
      map_floor_coherent: true, map_session_key: null,
    };
    const values = [0, 4, 5, -2, -3, 6, NaN, Infinity, "4", null];
    return values.map(value => parsePose({ ...base, pose_age_seconds: value }).ageSeconds);
  });
  expect(result).toEqual([0, 4, 5, -2, null, null, null, null, null, null]);
});

test("a placed pose keeps the robot's own time of it", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parsePose } = await import("/backend-contracts.js");
    const base = {
      position: [1, 2], source: "exact_pose", scene_revision: null, scene_epoch: null,
      map_floor_coherent: true, map_session_key: null, pose_age_seconds: 0,
    };
    const values = [1_800_000_000.25, 0, -1, 5e9, NaN, "1", null, undefined];
    return [...values.map(value => parsePose({ ...base, observed_at: value }).observedAt),
      parsePose({ ...base, position: null, observed_at: 1_800_000_000 }).observedAt];
  });
  expect(result).toEqual([1_800_000_000.25, null, null, null, null, null, null, null, null]);
});

test("the area catalog names the selected custom area, or none", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseAreasCatalog } = await import("/backend-contracts.js");
    const payload = (selected) => ({ scene_url: "/api/matic_robot/scene", rooms: [], areas: [], selected_area: selected });
    const selected = (value) => {
      try {
        return parseAreasCatalog(payload(value)).selectedArea;
      } catch (error) {
        return error.code;
      }
    };
    return [selected("porch"), selected(null), selected("")];
  });
  expect(result, `selected_area "porch", null and "" parsed as ${JSON.stringify(result)}`)
    .toEqual(["porch", null, "invalid-selected-area"]);
});

test("the area catalog keeps outline geometry validation in the deferred parser", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseAreasCatalog } = await import("/backend-contracts.js");
    const area = (outline) => ({
      id: "rug", name: "Rug", circles: [], outline,
      cleaning_mode: "vacuum", coverage_setting: "standard", status: "current", can_rebind: false,
    });
    const payload = (outline) => ({
      scene_url: "/api/matic_robot/scene", rooms: [], areas: [area(outline)], selected_area: "rug",
    });
    const square = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3 }, { x: 0, y: 3 }];
    const crossed = [{ x: 0, y: 0 }, { x: 3, y: 3 }, { x: 0, y: 3 }, { x: 3, y: 0 }];
    const parse = (outline) => {
      try {
        return parseAreasCatalog(payload(outline)).areas[0].outline !== null;
      } catch (error) {
        return error.code;
      }
    };
    return [parse(square), parse(crossed)];
  });
  expect(result).toEqual([true, "invalid-area-outline"]);
});

test("catalog ignores the retired live workspace flag; scene revision is optional", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseCatalog } = await import("/backend-contracts.js");
    const entry = {
      entry_id: "entry-a",
      scene_url: "/api/matic_robot/scene",
      history_url: "/api/matic_robot/history",
      areas_url: "/api/matic_robot/areas",
      plans_url: "/api/matic_robot/plans",
      map_revision: 0,
      map_floor_coherent: true,
      map_session_verified: true,
      map_session_key: null,
      map_block_reason: null,
      runner_locked: false,
      stop_settle_pending: false,
      plan_running: false,
      native_reconciliation_pending: false,
      native_session_active: null,
      map_complete: false,
      map_truncated: false,
      selected_floor_ordinal: null,
      map_floor_ordinal: null,
      history_count: 0,
      history_floor_count: 0,
      map_health: "unknown",
      stream_failures: 0,
      bootstrap_state: "not_started",
      bootstrap_photo_seen: false,
      bootstrap_structure_seen: false,
      bootstrap_failures: 0,
    };
    // 0.5 servers and a 0.6 server before this field was retired still send it.
    const parse = value => parseCatalog({ entries: [value] })[0];
    const startup = ({ bootstrapState, bootstrapPhotoSeen, bootstrapStructureSeen, bootstrapFailures }) =>
      [bootstrapState, bootstrapPhotoSeen, bootstrapStructureSeen, bootstrapFailures];
    const legacy = Object.fromEntries(Object.entries(entry).filter(([key]) => !key.startsWith("bootstrap_")));
    const sceneRevision = value => parse(value).sceneRevision;
    return { readings: [startup(parse(entry)), startup(parse(legacy))], sameRow: [true, false].map(flag =>
        JSON.stringify(parse({ ...entry, live_workspace_transport_enabled: flag })) === JSON.stringify(parse(entry))),
      sceneRevisions: [sceneRevision(entry), sceneRevision({ ...entry, scene_revision: 8 })] };
  });

  expect(result).toEqual({ sameRow: [true, true], sceneRevisions: [null, 8],
    readings: [["not_started", false, false, 0], [null, null, null, null]] });
});

test("catalog accepts the optional queue route from current and older servers", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parseCatalog } = await import("/backend-contracts.js");
    const entry = {
      entry_id: "entry-a",
      scene_url: "/api/matic_robot/scene",
      history_url: "/api/matic_robot/history",
      areas_url: "/api/matic_robot/areas",
      plans_url: "/api/matic_robot/plans",
      queue_url: "/api/matic_robot/queue/entry-a",
      map_revision: 0,
      map_floor_coherent: true,
      map_session_verified: true,
      map_session_key: null,
      map_block_reason: null,
      runner_locked: false,
      stop_settle_pending: false,
      plan_running: false,
      native_reconciliation_pending: false,
      native_session_active: null,
      map_complete: false,
      map_truncated: false,
      selected_floor_ordinal: null,
      map_floor_ordinal: null,
      history_count: 0,
      history_floor_count: 0,
      map_health: "unknown",
      stream_failures: 0,
      bootstrap_state: "not_started",
      bootstrap_photo_seen: false,
      bootstrap_structure_seen: false,
      bootstrap_failures: 0,
    };
    const parse = value => parseCatalog({ entries: [value] })[0];
    const current = parse(entry);
    const historical = { ...entry };
    delete historical.queue_url;
    return { current: current.queueUrl, historical: parse(historical).queueUrl };
  });
  expect(result).toEqual({
    current: "/api/matic_robot/queue/entry-a",
    historical: null,
  });
});

// tests/test_entities.py checks each fixture's `run` against a real snapshot.
const historyFixture = name => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

test("Matic Map reads the run summary the history sensor publishes", async ({ page }) => {
  await load(page);
  const histories = [historyFixture("matic_cleaning_history"), historyFixture("matic_active_cleaning_history")];
  const result = await page.evaluate(async (histories) => {
    const { HassAdapter } = await import("/backend-contracts.js");
    return histories.map(attributes => {
      const projection = new HassAdapter().project({ states: {
        "vacuum.robot": { state: "cleaning", attributes: { matic_entry_id: attributes.matic_entry_id } },
        "sensor.history": { state: "0", attributes },
      } });
      return { lastRun: projection.lastRun, smartStop: projection.smartStop };
    });
  }, histories);
  expect(result).toEqual([
    { lastRun: { runId: "partial-1", outcome: "partial", completedRoomCount: 1, roomCount: 3 }, smartStop: null },
    { lastRun: { runId: "partial-1", outcome: "running", completedRoomCount: 0, roomCount: 3,
      target: { kind: "room", id: "room-kitchen", name: "Kitchen" }, smartStopEnabled: false }, smartStop: null },
  ]);
});

async function load(page) {
  await page.route("**/backend-contracts.js", route => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
}

function plansPayload() {
  return {
    selected_plan: "plan-a",
    rooms: [],
    plans: [{
      id: "plan-a",
      name: "Plan A",
      enabled: true,
      run_behavior: "intelligent",
      rooms: [{
        room_id: "room-a",
        cleaning_mode: "vacuum",
        coverage_setting: "standard",
        cadence: {
          scope: "plan",
          mop_every_n: null,
          coverage_every_n: null,
          periodic_coverage_setting: null,
          do_mop_next: true,
          do_coverage_next: false,
        },
        cadence_progress: {
          mop_progress: 2,
          coverage_progress: 3,
          mop_due: false,
          coverage_due: true,
        },
      }],
      room_order: ["room-a"],
      return_to_base: true,
      finish_current_room: false,
      finish_current_room_threshold: 50,
    }],
  };
}

test("cadence flags preserve supplied booleans and default omitted flags to false", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const parsed = parsePlansCatalog(payload).plans[0].rooms[0];
    const omitted = structuredClone(payload);
    delete omitted.plans[0].rooms[0].cadence.do_mop_next;
    delete omitted.plans[0].rooms[0].cadence.do_coverage_next;
    delete omitted.plans[0].rooms[0].cadence_progress.mop_due;
    delete omitted.plans[0].rooms[0].cadence_progress.coverage_due;
    const defaults = parsePlansCatalog(omitted).plans[0].rooms[0];
    return {
      supplied: [parsed.cadence.doMopNext, parsed.cadence.doCoverageNext,
        parsed.cadenceProgress.mopDue, parsed.cadenceProgress.coverageDue],
      omitted: [defaults.cadence.doMopNext, defaults.cadence.doCoverageNext,
        defaults.cadenceProgress.mopDue, defaults.cadenceProgress.coverageDue],
    };
  }, plansPayload());

  expect(result).toEqual({ supplied: [true, false, false, true], omitted: [false, false, false, false] });
});

test("per-entry Smart Stop defaults safely and reads legacy plan settings only as a fallback", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const defaults = parsePlansCatalog(payload).plans[0];
    const legacy = structuredClone(payload);
    Object.assign(legacy.plans[0], { finish_current_room: true, finish_current_room_threshold: 70 });
    legacy.plans[0].entries = [
      { kind: "room", room_id: "room-a" },
      { kind: "area", area_id: "entry", name: "Entry", cleaning_mode: "vacuum", coverage_setting: "standard" },
    ];
    const inherited = parsePlansCatalog(legacy).plans[0];
    const explicit = structuredClone(legacy);
    explicit.plans[0].rooms[0].smart_stop = false;
    explicit.plans[0].rooms[0].smart_stop_threshold = 85;
    explicit.plans[0].entries[1].smart_stop = false;
    const overrides = parsePlansCatalog(explicit).plans[0];
    const invalid = structuredClone(explicit);
    invalid.plans[0].rooms[0].smart_stop_threshold = 101;
    let invalidThresholdRejected = false;
    try { parsePlansCatalog(invalid); } catch { invalidThresholdRejected = true; }
    return {
      defaults: [defaults.rooms[0].smartStop, defaults.rooms[0].smartStopThreshold],
      inherited: [inherited.rooms[0].smartStop, inherited.rooms[0].smartStopThreshold,
        inherited.entries[1].smartStop],
      overrides: [overrides.rooms[0].smartStop, overrides.rooms[0].smartStopThreshold,
        overrides.entries[1].smartStop],
      invalidThresholdRejected,
    };
  }, plansPayload());

  expect(result).toEqual({
    defaults: [false, 50],
    inherited: [true, 70, true],
    overrides: [false, 85, false],
    invalidThresholdRejected: true,
  });
});

test("plan entries reject unsupported custom-area cleaning modes at the wire boundary", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    payload.plans[0].entries = [{
      kind: "area", area_id: "entry", name: "Entry", cleaning_mode: "unsupported", coverage_setting: "quick",
    }];
    try {
      parsePlansCatalog(payload);
      return null;
    } catch (error) {
      return error.code;
    }
  }, plansPayload());

  expect(result).toBe("invalid-cleaning-mode");
});

test("plan catalog validates robot cleaning defaults and supports older servers", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async () => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const payload = {
      selected_plan: null,
      rooms: [],
      plans: [],
      cleaning_defaults: { cleaning_mode: "mop", coverage_setting: "heavy_duty" },
    };
    const configured = parsePlansCatalog(payload).cleaningDefaults;
    const olderPayload = { selected_plan: null, rooms: [], plans: [] };
    const older = parsePlansCatalog(olderPayload).cleaningDefaults;
    const rejects = (cleaningDefaults) => {
      try {
        parsePlansCatalog({ ...payload, cleaning_defaults: cleaningDefaults });
        return false;
      } catch {
        return true;
      }
    };
    return {
      configured,
      older,
      rejectsBadMode: rejects({ cleaning_mode: "deep_clean", coverage_setting: "standard" }),
      rejectsBadCoverage: rejects({ cleaning_mode: "vacuum", coverage_setting: "eco" }),
    };
  });

  expect(result).toEqual({
    configured: { cleaningMode: "mop", coverageSetting: "heavy_duty" },
    older: { cleaningMode: "vacuum", coverageSetting: "standard" },
    rejectsBadMode: true,
    rejectsBadCoverage: true,
  });
});

test("plan catalog reads occupancy settings and held rooms", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const rejects = (change) => {
      const invalid = structuredClone(payload);
      change(invalid.plans[0]);
      try { parsePlansCatalog(invalid); return false; } catch { return true; }
    };
    const defaults = parsePlansCatalog(payload).plans[0];
    const candidate = structuredClone(payload);
    Object.assign(candidate.plans[0], {
      occupancy_aware: true,
      occupancy_sensors: { "room-a": "binary_sensor.kitchen" },
      next_run_preview: {
        entries: [], mission_boundaries: [], blocker: "plan_rooms_held",
        held_rooms: [{ room_id: "room-a", name: "Kitchen", reason: "occupied", sensor: "binary_sensor.kitchen" }],
      },
    });
    const parsed = parsePlansCatalog(candidate).plans[0];
    return {
      defaults: [defaults.occupancyAware, defaults.occupancySensors],
      parsed: [parsed.occupancyAware, parsed.occupancySensors, parsed.nextRunPreview],
      rejected: [
        rejects((plan) => { plan.occupancy_aware = "yes"; }),
        rejects((plan) => { plan.occupancy_sensors = ["binary_sensor.kitchen"]; }),
        rejects((plan) => { plan.occupancy_sensors = { "room-a": "" }; }),
        rejects((plan) => { plan.occupancy_sensors = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`room-${index}`, "binary_sensor.x"])); }),
        rejects((plan) => { plan.next_run_preview = { entries: [], mission_boundaries: [], blocker: "invalid_plan", held_rooms: {} }; }),
        rejects((plan) => { plan.next_run_preview = { entries: [], mission_boundaries: [], blocker: "invalid_plan", held_rooms: [{ room_id: "room-a", name: "Kitchen" }] }; }),
      ],
    };
  }, plansPayload());
  expect(result).toEqual({
    defaults: [false, {}],
    parsed: [true, { "room-a": "binary_sensor.kitchen" }, {
      steps: [], missionBoundaries: [], blocker: "plan_rooms_held",
      heldRooms: [{ roomId: "room-a", name: "Kitchen", sensor: "binary_sensor.kitchen" }],
    }],
    rejected: [true, true, true, true, true, true],
  });
});

test("plan catalog reads removed rooms up to the saved-plan room limit", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const parse = (missing) => {
      const candidate = structuredClone(payload);
      candidate.plans[0].next_run_preview = {
        entries: [], mission_boundaries: [], blocker: "room_missing", missing_rooms: missing,
      };
      try { return parsePlansCatalog(candidate).plans[0].nextRunPreview.missingRooms; } catch (error) { return error.code; }
    };
    const room = (index) => ({ room_id: `room-${index}`, name: null, match_room_id: null });
    return {
      named: parse([{ room_id: "room-old", name: "Study", match_room_id: "room-new" }, room(1)]),
      atLimit: parse(Array.from({ length: 256 }, (_, index) => room(index))).length,
      overLimit: parse(Array.from({ length: 257 }, (_, index) => room(index))),
      notList: parse({}),
      noId: parse([{ name: "Study", match_room_id: null }]),
    };
  }, plansPayload());
  expect(result).toEqual({
    named: [
      { roomId: "room-old", name: "Study", matchRoomId: "room-new" },
      { roomId: "room-1", name: null, matchRoomId: null },
    ],
    atLimit: 256,
    overLimit: "invalid-plan-preview-missing",
    notList: "invalid-plan-preview-missing",
    noId: "invalid-plan-preview-missing",
  });
});

test("native plan catalog accepts room names up to 256 UTF-8 bytes", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const parseName = name => {
      const candidate = structuredClone(payload);
      candidate.rooms.push({ room_id: "room-native", name, boundary: [] });
      return parsePlansCatalog(candidate).rooms[0].name.length;
    };
    const rejects = name => {
      const candidate = structuredClone(payload);
      candidate.rooms.push({ room_id: "room-native", name, boundary: [] });
      try { parsePlansCatalog(candidate); return false; } catch { return true; }
    };
    const invalidNamesRejected = ["   ", "bad\nname", "bad\u0000name"].every(rejects);
    return [parseName("a".repeat(129)), parseName("a".repeat(256)), parseName("é".repeat(128)), rejects("é".repeat(129)), invalidNamesRejected];
  }, plansPayload());
  expect(result).toEqual([129, 256, 128, true, true]);
});

test("plan preview keeps area labels bounded while accepting native room labels", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const step = (kind, name) => ({ kind, room_id: "room-native", area_id: "area-native", name,
      cleaning_mode: "vacuum", coverage_setting: "standard", cadence_reasons: [] });
    const candidate = structuredClone(payload);
    candidate.plans[0].next_run_preview = {
      entries: [step("room", "r".repeat(256)), step("area", "a".repeat(128))],
      mission_boundaries: [], blocker: "plan_room_limit",
    };
    const parsed = parsePlansCatalog(candidate).plans[0].nextRunPreview;
    const rejectsAreaOverLimit = () => {
      const invalid = structuredClone(candidate);
      invalid.plans[0].next_run_preview.entries[1].name = "a".repeat(129);
      try { parsePlansCatalog(invalid); return false; } catch { return true; }
    };
    return [parsed.steps[0].name.length, parsed.steps[1].name.length, rejectsAreaOverLimit()];
  }, plansPayload());
  expect(result).toEqual([256, 128, true]);
});

test("provided cadence flags reject malformed values instead of becoming false", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const cases = [
      ["cadence", "do_mop_next", "invalid-do-mop-next"],
      ["cadence", "do_coverage_next", "invalid-do-coverage-next"],
      ["cadence_progress", "mop_due", "invalid-mop-due"],
      ["cadence_progress", "coverage_due", "invalid-coverage-due"],
    ];
    const malformedValues = ["false", 1, {}, null];
    return cases.flatMap(([group, key, expectedCode]) => malformedValues.map(value => {
      const invalid = structuredClone(payload);
      invalid.plans[0].rooms[0][group][key] = value;
      try {
        parsePlansCatalog(invalid);
        return { key, code: null, expectedCode };
      } catch (error) {
        return { key, code: error.code ?? null, expectedCode };
      }
    }));
  }, plansPayload());

  expect(result).toHaveLength(16);
  expect(result.every(({ code, expectedCode }) => code === expectedCode)).toBe(true);
});

test("saved-plan parsing preserves a room-limit blocker without inventing a preview token", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    payload.plans[0].next_run_preview = {
      entries: [],
      mission_boundaries: [],
      blocker: "plan_room_limit",
    };
    const parsed = parsePlansCatalog(payload).plans[0].nextRunPreview;
    return { blocker: parsed.blocker, previewToken: parsed.previewToken ?? null };
  }, plansPayload());

  expect(result).toEqual({ blocker: "plan_room_limit", previewToken: null });
});

test("saved-plan parsing keeps only a whole non-negative next-run estimate", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const parse = estimate => {
      const candidate = structuredClone(payload);
      if (estimate === undefined) delete candidate.plans[0].next_run_estimate_seconds;
      else candidate.plans[0].next_run_estimate_seconds = estimate;
      return parsePlansCatalog(candidate).plans[0];
    };
    const { nextRunEstimateSeconds, ...rest } = parse(1980);
    const { nextRunEstimateSeconds: _absent, ...withoutEstimate } = parse(undefined);
    return {
      estimate: nextRunEstimateSeconds,
      restUnchanged: JSON.stringify(rest) === JSON.stringify(withoutEstimate),
      rejected: [null, undefined, -5, 12.5, true, "1980"].map(value =>
        parse(value).nextRunEstimateSeconds),
    };
  }, plansPayload());

  expect(result).toEqual({
    estimate: 1980,
    restUnchanged: true,
    rejected: [null, null, null, null, null, null],
  });
});

test("saved-plan parsing admits explicit unverified cadence recovery state", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    payload.plans[0].rooms[0].cadence_reasons = [
      "mop_progress_unverified",
      "coverage_progress_unverified",
    ];
    payload.plans[0].next_run_preview = {
      entries: [],
      mission_boundaries: [],
      blocker: "cadence_progress_unverified",
    };
    const parsed = parsePlansCatalog(payload).plans[0];
    return {
      reasons: parsed.rooms[0].cadenceReasons,
      blocker: parsed.nextRunPreview.blocker,
    };
  }, plansPayload());

  expect(result).toEqual({
    reasons: ["mop_progress_unverified", "coverage_progress_unverified"],
    blocker: "cadence_progress_unverified",
  });
});

test("saved-plan parsing admits a shared schedule's unverified progress", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const reasons = ["cadence_progress_unverified"];
    payload.plans[0].rooms[0].cadence.scope = "shared";
    payload.plans[0].rooms[0].cadence_progress = null;
    payload.plans[0].rooms[0].cadence_reasons = reasons;
    payload.rooms = [{ room_id: "room-a", name: "Room A", shared_cadence_reasons: reasons }];
    const parsed = parsePlansCatalog(payload);
    return { plan: parsed.plans[0].rooms[0].cadenceReasons, room: parsed.rooms[0].sharedCadenceReasons };
  }, plansPayload());

  expect(result).toEqual({ plan: ["cadence_progress_unverified"], room: ["cadence_progress_unverified"] });
});

test("legacy saved plans remain editable up to the bounded recovery cap", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const parse = count => {
      const candidate = structuredClone(payload);
      candidate.plans[0].rooms = Array.from({ length: count }, (_, index) => ({
        room_id: `room-${index}`,
        cleaning_mode: "vacuum",
        coverage_setting: "standard",
      }));
      candidate.plans[0].room_order = candidate.plans[0].rooms.map(room => room.room_id);
      try {
        return parsePlansCatalog(candidate).plans[0].rooms.length;
      } catch (error) {
        return error.code ?? "unknown";
      }
    };
    return { legacy: parse(102), cap: parse(256), over: parse(257) };
  }, plansPayload());

  expect(result).toEqual({ legacy: 102, cap: 256, over: "invalid-plan-rooms" });
});

test("saved-plan preview parsing enforces the shared room-sequence limit", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const room = index => ({
      room_id: `room-${index}`,
      name: `Room ${index}`,
      cleaning_mode: "vacuum",
      coverage_setting: "standard",
      cadence_reasons: [],
    });
    const parse = count => {
      const candidate = structuredClone(payload);
      candidate.plans[0].next_run_preview = {
        entries: Array.from({ length: count }, (_, index) => ({ kind: "room", ...room(index) })),
        mission_boundaries: [],
        blocker: null,
        preview_token: "a".repeat(64),
      };
      try {
        parsePlansCatalog(candidate);
        return null;
      } catch (error) {
        return error.code ?? "unknown";
      }
    };
    return { atLimit: parse(100), overLimit: parse(101) };
  }, plansPayload());

  expect(result).toEqual({ atLimit: null, overLimit: "invalid-plan-preview" });
});

test("saved-plan preview parsing accepts plans with custom areas", async ({ page }) => {
  await load(page);
  const result = await page.evaluate(async payload => {
    const { parsePlansCatalog } = await import("/backend-contracts.js");
    const room = {
      room_id: "room-a",
      name: "Kitchen",
      cleaning_mode: "vacuum",
      coverage_setting: "standard",
      cadence_reasons: ["mop_due"],
    };
    const area = {
      kind: "area",
      area_id: "rug",
      name: "Rug",
      cleaning_mode: "mop",
      coverage_setting: "quick",
      cadence_reasons: [],
    };
    const parse = (preview) => {
      const candidate = structuredClone(payload);
      candidate.plans[0].entries = [
        { kind: "area", area_id: "rug", name: "Rug", cleaning_mode: "mop", coverage_setting: "quick" },
        { kind: "room", room_id: "room-a" },
      ];
      candidate.plans[0].next_run_preview = preview;
      try {
        return parsePlansCatalog(candidate).plans[0].nextRunPreview;
      } catch (error) {
        return error.code ?? "unknown";
      }
    };
    const ready = (overrides) => ({
      entries: [area, { kind: "room", ...room }],
      mission_boundaries: [1],
      blocker: null,
      preview_token: "a".repeat(64),
      ...overrides,
    });
    return {
      mixed: parse(ready({})),
      areasOnly: parse(ready({ entries: [area], mission_boundaries: [] })),
      blockers: ["area_map_changed", "area_missing"].map((blocker) =>
        parse({ entries: [], mission_boundaries: [], blocker }).blocker),
      boundaryPastEntries: parse(ready({ mission_boundaries: [2] })),
      boundariesWithoutEntries: parse(ready({ entries: undefined })),
      blockedWithoutEntries: parse({ mission_boundaries: [], blocker: "area_missing" }),
      emptyEntries: parse(ready({ entries: [], mission_boundaries: [] })),
      entriesNotList: parse(ready({ entries: {} })),
      tooMany: parse(ready({ entries: Array.from({ length: 201 }, () => area), mission_boundaries: [] })),
      areaWithoutId: parse(ready({ entries: [{ ...area, area_id: "" }] })),
    };
  }, plansPayload());

  const kitchen = { roomId: "room-a", name: "Kitchen", cleaningMode: "vacuum", coverageSetting: "standard", cadenceReasons: ["mop_due"] };
  const rug = { areaId: "rug", name: "Rug", cleaningMode: "mop", coverageSetting: "quick", cadenceReasons: [] };
  expect(result.mixed).toEqual({
    steps: [rug, kitchen],
    missionBoundaries: [1],
    blocker: null,
    previewToken: "a".repeat(64),
  });
  expect(result.areasOnly.steps).toEqual([rug]);
  expect(result.areaWithoutId).toBe("invalid-plan-preview-room-id");
  expect(result.blockers).toEqual(["area_map_changed", "area_missing"]);
  expect(result.boundaryPastEntries).toBe("invalid-plan-preview-boundary");
  expect(result.boundariesWithoutEntries).toBe("invalid-plan-preview");
  // Every preview sends entries, a blocked one an empty list.
  expect(result.blockedWithoutEntries).toBe("invalid-plan-preview");
  expect(result.emptyEntries).toBe("empty-plan-preview");
  expect(result.entriesNotList).toBe("invalid-plan-preview");
  expect(result.tooMany).toBe("invalid-plan-preview");
});
