// Cleaning history and trail reads, loaded with the first of them. The
// backend (run_history.py) names outcomes and endings from its own records;
// an unknown value from a newer backend reads as unknown here.
// Runtime helpers arrive from effects so this module adds no startup edge.
import type { MaticBackend } from "./backend";
import type { MapEntry, PoseModel, Unchecked } from "./backend-contracts";
import type * as wire from "./backend-schema";
import type { RobotActivity, WorkspaceNotice, WorkspaceState } from "./contracts";
import { canReadFloorResources, type WorkspaceStore } from "./state";
import type { LastSeenDuringRun } from "./contracts";
import { keepTrailPoint, startsSegment, thinSegments, wentUnseen } from "./trail-path";

type RunEnding =
  | "running" | "finished" | "stopped" | "smart_stop" | "replaced" | "low_battery"
  | "robot_problem" | "taken_over" | "connection_lost" | "home_assistant" | "interrupted"
  | "not_cleaned" | "unknown";
/** What the robot recorded as starting a clean; a source with no wording here reads as null. */
export type RunStarter = "home_assistant" | "app" | "schedule" | "button" | "voice" | "gesture" | "matter";
export type RunItemResult =
  | "completed" | "partial" | "stopped" | "interrupted" | "problem"
  | "unconfirmed" | "skipped" | "unreachable" | "running" | "not_started" | "unknown";

export interface RunItem {
  readonly name: string;
  readonly result: RunItemResult;
}

export interface RunRecord {
  readonly id: string;
  /** `robot`: started from the Matic app or the robot, read from the robot's own history. */
  readonly source: "home_assistant" | "robot";
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly planName: string | null;
  readonly outcome: wire.RunOutcome;
  readonly ending: RunEnding;
  readonly smartStopTarget: wire.SmartStopTarget | null;
  /** What started a clean read from the robot's history. */
  readonly startedBy: RunStarter | null;
  /** What started the task that took this run over, once the robot's history shows it. */
  readonly takenOverBy: RunStarter | null;
  readonly rooms: readonly RunItem[];
  readonly areas: readonly RunItem[];
  /** A trail recorded on the map shown now; null when none matches it. */
  readonly trail: string | null;
  readonly trails: readonly RunTrailReference[];
  /** The robot history id of this clean's map picture; the robot may have none. */
  readonly thumbnail: string | null;
}

interface RunTrailReference {
  readonly id: string;
  readonly mapSessionKey: string;
  readonly startedAt: string | null;
}

export interface RepeatTarget {
  readonly id: string;
  readonly endedAt: string;
  readonly rooms: readonly string[];
}

export interface RunHistory {
  readonly coverageMaps?: readonly { id: string; startedAt: string }[] | undefined;
  readonly repeatTarget: RepeatTarget | null;
  readonly repeatTargets?: readonly RepeatTarget[] | undefined;
  readonly entryId: string;
  readonly mapSessionKey: string | null;
  /** False when the robot's own history could not be read this time. */
  readonly robotHistory: boolean;
  readonly runs: readonly RunRecord[];
}

/**
 * Map metres, then the robot's own time of that pose in epoch seconds
 * (run_history.py). Trails saved before times were kept have none.
 */
export type TrailPoint = readonly [x: number, y: number, at?: number | null, heading?: number];

export interface RunTrail {
  readonly id: string;
  readonly mapSessionKey: string;
  readonly segments: readonly (readonly TrailPoint[])[];
}

const OUTCOMES: readonly wire.RunOutcome[] = ["running", "finished", "not_finished", "unknown"];
const ENDINGS: readonly RunEnding[] = [
  "running", "finished", "stopped", "smart_stop", "replaced", "low_battery",
  "robot_problem", "taken_over", "connection_lost", "home_assistant", "interrupted",
  "not_cleaned", "unknown",
];
const RESULTS: readonly RunItemResult[] = [
  "completed", "partial", "stopped", "interrupted", "problem",
  "unconfirmed", "skipped", "unreachable", "running", "not_started", "unknown",
];
const MAX_RUNS = 200;
const MAX_ITEMS = 64;
// Points across all of a trail's segments, as run_history.py bounds them.
const MAX_POINTS = 4_000;

const fail = (code: string): never => {
  throw new Error(code);
};

const record = (value: unknown, code: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail(code);

const text = (value: unknown, max: number, code: string): string =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : fail(code);

const optionalText = (value: unknown, max: number, code: string): string | null =>
  value === null || value === undefined ? null : text(value, max, code);

const time = (value: unknown): string | null =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;

const member = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? value as T : fallback;

const STARTERS: readonly RunStarter[] = ["home_assistant", "app", "schedule", "button", "voice", "gesture", "matter"];

const starter = (value: unknown): RunStarter | null =>
  STARTERS.includes(value as RunStarter) ? value as RunStarter : null;

const items = (value: unknown): RunItem[] => {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return fail("invalid-run-items");
  return value.map((candidate) => {
    const item: Unchecked<wire.RunItem> = record(candidate, "invalid-run-item");
    return { name: text(item.name, 128, "invalid-run-item"), result: member(item.result, RESULTS, "unknown") };
  });
};

const smartStopTarget = (
  value: unknown,
): RunRecord["smartStopTarget"] => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const target = value as Record<string, unknown>;
  if ((target.kind !== "room" && target.kind !== "area")
    || typeof target.id !== "string" || !target.id || target.id.length > 128
    || (target.name !== null && (typeof target.name !== "string" || target.name.length > 128))) return null;
  return {
    kind: target.kind,
    id: target.id,
    name: target.name,
  };
};

const trailReferences = (value: unknown): RunTrailReference[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_RUNS + 1) return fail("invalid-trail-list");
  return value.map((candidate) => {
    const trail = record(candidate, "invalid-trail-reference");
    return {
      id: text(trail.id, 64, "invalid-trail-reference"),
      mapSessionKey: text(trail.map_session_key, 128, "invalid-trail-reference"),
      startedAt: time(trail.started_at),
    };
  });
};

// A missing or unusable shortcut must never prevent Activity from loading.
const repeatTarget = (value: unknown): RepeatTarget | null => {
  if (!value || typeof value !== "object") return null;
  const { id, rooms, ended_at } = value as Unchecked<wire.RepeatTarget>;
  const endedAt = time(ended_at);
  if (typeof id !== "string" || !/^robot-[a-f0-9]{20}$/u.test(id) || !endedAt
    || !Array.isArray(rooms) || !rooms.length || rooms.length > MAX_ITEMS
    || !rooms.every((name) => typeof name === "string" && name.trim() && name.length <= 128)) return null;
  return { id, endedAt, rooms };
};

export const parseRunHistory = (value: unknown): RunHistory => {
  const payload: Unchecked<wire.RunHistory> = record(value, "invalid-runs");
  if (!Array.isArray(payload.runs) || payload.runs.length > MAX_RUNS) return fail("invalid-runs");
  return {
    entryId: text(payload.entry_id, 128, "invalid-runs"),
    mapSessionKey: optionalText(payload.map_session_key, 128, "invalid-runs"),
    robotHistory: payload.robot_history === true,
    coverageMaps: payload.robot_history === true && Array.isArray(payload.coverage_maps)
      ? payload.coverage_maps.slice(0, MAX_RUNS).flatMap((item) => {
        const startedAt = time(item?.started_at);
        return startedAt && typeof item?.id === "string" && /^robot-[a-f0-9]{20}$/.test(item.id)
          ? [{ id: item.id as string, startedAt }] : [];
      }) : undefined,
    repeatTargets: payload.robot_history === true && Array.isArray(payload.repeat_targets)
      ? payload.repeat_targets.slice(0, 5).map(repeatTarget).filter((item): item is RepeatTarget => item !== null)
      : undefined,
    repeatTarget: payload.robot_history === true ? repeatTarget(payload.repeat_target) : null,
    runs: payload.runs.map((candidate) => {
      const run: Unchecked<wire.RunRecord> = record(candidate, "invalid-run");
      return {
        id: text(run.id, 128, "invalid-run"),
        source: run.source === "robot" ? "robot" : "home_assistant",
        startedAt: time(run.started_at),
        endedAt: time(run.ended_at),
        planName: optionalText(run.plan_name, 128, "invalid-run"),
        outcome: member(run.outcome, OUTCOMES, "unknown"),
        ending: member(run.ending, ENDINGS, "unknown"),
        smartStopTarget: smartStopTarget(run.smart_stop_target),
        startedBy: starter(run.started_by),
        takenOverBy: starter(run.taken_over_by),
        rooms: items(run.rooms),
        areas: items(run.areas),
        trail: optionalText(run.trail, 64, "invalid-run"),
        trails: trailReferences(run.trails),
        thumbnail: optionalText(run.thumbnail, 64, "invalid-run"),
      } satisfies RunRecord;
    }),
  };
};

const coordinate = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 10_000 ? value : fail("invalid-trail");

const pointHeading = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Math.PI + 0.001 ? value : null;

const trailPoint = (x: number, y: number, at: number | null, heading: number | null): TrailPoint =>
  heading !== null ? [x, y, at, heading] : at === null ? [x, y] : [x, y, at];

export const parseRunTrail = (value: unknown): RunTrail => {
  const payload: Unchecked<wire.RunTrail> = record(value, "invalid-trail");
  const segments = payload.segments;
  if (!Array.isArray(segments) || segments.length > MAX_POINTS
    || segments.reduce((total, segment) => total + (Array.isArray(segment) ? segment.length : 0), 0) > MAX_POINTS) {
    return fail("invalid-trail");
  }
  const headings = "headings" in payload && Array.isArray(payload.headings) && payload.headings.length === segments.length
    ? payload.headings : [];
  return {
    id: text(payload.trail, 64, "invalid-trail"),
    mapSessionKey: text(payload.map_session_key, 128, "invalid-trail"),
    segments: segments.map((segment, segmentIndex) => {
      if (!Array.isArray(segment)) return fail("invalid-trail");
      const group: unknown = headings[segmentIndex];
      const aligned = Array.isArray(group) && group.length === segment.length ? group : [];
      return segment.map((point, index): TrailPoint => {
        if (!Array.isArray(point) || (point.length !== 2 && point.length !== 3)) return fail("invalid-trail");
        const [x, y, at] = point as unknown[];
        const time = point.length === 2 ? null
          : typeof at === "number" && at > 0 && at < 4_102_444_800 ? at : fail("invalid-trail");
        return trailPoint(coordinate(x), coordinate(y), time, pointHeading(aligned[index]));
      });
    }),
  };
};

/** Return a historical point only for the latest record when it finished cleanly. */
export const lastSeenDuringLatestRun = (
  history: RunHistory,
  trail: RunTrail,
  entryId: string,
  mapSessionKey: string | null,
): LastSeenDuringRun | null => {
  if (!history.robotHistory || !mapSessionKey || history.entryId !== entryId || history.mapSessionKey !== mapSessionKey
    || trail.mapSessionKey !== mapSessionKey
    || history.runs.some((run) => !run.startedAt)
    || new Set(history.runs.map((run) => run.startedAt)).size !== history.runs.length) return null;
  const latest = history.runs[0];
  if (!latest || latest.outcome !== "finished" || latest.ending !== "finished"
    || !latest.startedAt || !latest.endedAt || !latest.trail || latest.trail !== trail.id) return null;
  const segment = [...trail.segments].reverse().find((points) => points.length > 0);
  const point = segment?.at(-1);
  if (!point) return null;
  return { entryId, mapSessionKey, position: [point[0], point[1]] };
};

const resource = <T>(status: "loading" | "ready" | "error", value: T | null, problem: string | null = null) =>
  ({ status, value, problem } as const);

/**
 * Reads the history list, or with `trail` one trail to draw. The run in
 * progress may have no trail yet; it then starts empty and grows with each
 * verified live pose (effects.ts).
 */
export const readRuns = async (
  store: WorkspaceStore,
  backend: MaticBackend,
  entry: MapEntry,
  trail: string | null,
  signal: AbortSignal,
  unavailable: WorkspaceNotice = {
    tone: "info", key: "v4_notice_trail_unavailable", fallback: "That trail isn't available on this map.",
  },
): Promise<void> => {
  const show = (runs: ReturnType<typeof resource<RunHistory>>): void => {
    store.dispatch({ type: "result", resources: { runs } });
  };
  if (!trail) show(resource("loading", store.value.resources.runs.value));
  try {
    const value = await backend.runs(entry.entryId, trail, signal);
    if (signal.aborted) return;
    if (trail) store.dispatch({ type: "result", trail: parseRunTrail(value) });
    else show(resource("ready", parseRunHistory(value)));
  } catch (error) {
    if (signal.aborted) return;
    const failure = error as { readonly code?: unknown };
    if (!trail) {
      show(resource("error", store.value.resources.runs.value,
        typeof failure.code === "string" ? failure.code : "runs-unavailable"));
      return;
    }
    const state = store.value;
    const key = state.resources.entry?.mapSessionKey;
    if (trail === "live" && key) {
      if (state.trail?.id !== "live" || state.trail.mapSessionKey !== key) {
        store.dispatch({ type: "result", trail: { id: trail, mapSessionKey: key, segments: [[]] } });
      }
      return;
    }
    store.dispatch({ type: "result", trail: null, notice: unavailable });
  }
};

const WORKING: readonly RobotActivity[] = ["starting", "cleaning", "paused", "returning", "stopping"];
// The run each store's live trail last grew for; null while no run is active.
const trailRuns = new WeakMap<WorkspaceStore, string | null>();
// The robot's time of the newest pose a live trail saw, kept or not. A trail
// read from the server starts from its last point's time, as the server does.
const trailSeen = new WeakMap<RunTrail, number | null>();

export type LiveTrailRunContext = Pick<WorkspaceState, "activity" | "lastRun">;

/** A fresh server path already includes the run's history up to the read. */
export const seedLiveTrailRun = (store: WorkspaceStore, state: LiveTrailRunContext): void => {
  trailRuns.set(store, liveTrailRun(state));
};

/** The run boundary for a pose, including poses replayed after a trail read. */
export const liveTrailRun = (state: LiveTrailRunContext): string | null =>
  state.lastRun?.outcome === "running" ? `run:${state.lastRun.runId}`
    : WORKING.includes(state.activity) ? "robot" : null;

/**
 * Adds a verified live pose to the run-in-progress trail, keeping points at
 * least 15 cm apart and starting a segment where trail-path.ts says the path
 * breaks. As in run_history.py, a managed run is its own trail and a
 * robot-started task lasts while the robot works; poses between runs are not
 * drawn, and a new run starts an empty trail.
 */
export const extendLiveTrail = (
  store: WorkspaceStore,
  pose: PoseModel,
  runContext: LiveTrailRunContext = store.value,
): void => {
  const state = store.value;
  const run = liveTrailRun(runContext);
  const previous = trailRuns.get(store);
  trailRuns.set(store, run);
  let trail = state.trail;
  if (!run || !pose.position || !pose.mapSessionKey || trail?.id !== "live") return;
  // A new run, or a new verified map whose frame the old points do not share.
  if ((previous !== undefined && previous !== run) || trail.mapSessionKey !== pose.mapSessionKey) {
    trail = { id: "live", mapSessionKey: pose.mapSessionKey, segments: [[]] };
  }
  const last = trail.segments.at(-1)?.at(-1);
  const lastSeen = trailSeen.has(trail) ? trailSeen.get(trail)! : last?.[2] ?? null;
  const seen = pose.observedAt;
  // Poses are unsequenced on the workspace socket. Ignore an older arrival
  // before it can reverse the recorded path or move the gap clock backward.
  if (lastSeen !== null && seen !== null && seen < lastSeen) return;
  const [x, y] = pose.position;
  const heading = pointHeading(pose.heading);
  const point = trailPoint(Math.round(x * 100) / 100, Math.round(y * 100) / 100,
    seen ? Math.round(seen) : null, heading);
  // A pose after a gap starts the next segment however close it is.
  if (last && !keepTrailPoint(trail.segments.at(-1)!.at(-2), last, x, y, heading) && !wentUnseen(lastSeen, seen ?? null)) {
    trailSeen.set(trail, seen ?? lastSeen);
    return;
  }
  let segments: (readonly TrailPoint[])[] = !last || startsSegment(last, lastSeen, point, seen)
    ? [...trail.segments.filter((segment) => segment.length), [point]]
    : [...trail.segments.slice(0, -1), [...trail.segments.at(-1)!, point]];
  // Past the limit keep the most shape-defining half and the newest point, as the server does.
  if (segments.reduce((total, segment) => total + segment.length, 0) > MAX_POINTS) {
    segments = thinSegments(segments, MAX_POINTS / 2 + 1);
  }
  const extended = { ...trail, segments };
  trailSeen.set(extended, seen ?? lastSeen);
  store.dispatch({ type: "result", trail: extended });
};

const FIRST_POLL_MS = 2_000;
const SLOWEST_POLL_MS = 30_000;

/**
 * Rereads the last clean on Home and an open Cleaning history when a run
 * changes. Each read asks the robot for its whole history, so a still-running
 * record is read only every 30 seconds while the robot works. Late native
 * history credit can finish it without changing the Home Assistant robot
 * state, so once the robot is done the reads start two seconds apart and slow
 * down from there. Outside a managed run, robot-started tasks are reread when they start or end because
 * those come from the robot's own history. Returns the unsubscribe for the
 * controller that owns `reload`.
 */
export const watchRuns = (store: WorkspaceStore, reload: () => void | Promise<void>): (() => void) => {
  let shown: string | undefined;
  let timer: number | null = null;
  let polling = false;
  let refreshQueued = false;
  let disposed = false;
  let working = WORKING.includes(store.value.activity);
  let wait = FIRST_POLL_MS;
  const visible = (state: WorkspaceState): boolean => state.workflow === "runs"
    || (state.workflow === "none" && state.optionalUiReady && canReadFloorResources(state));
  const hasRunningRecord = (state: WorkspaceState): boolean => visible(state) && state.resources.runs.status === "ready"
    && (state.resources.runs.value?.runs.some((run) => run.outcome === "running") ?? false);
  const refresh = (): void => {
    if (disposed || !visible(store.value)) return;
    if (polling) {
      refreshQueued = true;
      return;
    }
    polling = true;
    void Promise.resolve(reload()).catch(() => undefined).finally(() => {
      polling = false;
      if (disposed) return;
      if (refreshQueued && visible(store.value)) {
        refreshQueued = false;
        refresh();
      } else {
        refreshQueued = false;
        schedule();
      }
    });
  };
  const schedule = (): void => {
    const pendingRun = !disposed && !polling && hasRunningRecord(store.value);
    if (!pendingRun) {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      return;
    }
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      if (hasRunningRecord(store.value)) refresh();
    }, working ? SLOWEST_POLL_MS : wait);
    wait = Math.min(wait * 2, SLOWEST_POLL_MS);
  };
  const unsubscribe = store.subscribe((state) => {
    const run = state.lastRun;
    const managed = run ? `${run.runId}:${run.outcome}:${run.completedRoomCount}` : "";
    const runState = run?.outcome === "running" && state.workflow === "runs"
      ? managed : `${managed}:${WORKING.includes(state.activity)}`;
    const key = visible(state) ? `${state.workflow}:${runState}` : "";
    const changed = shown !== undefined && key !== shown && Boolean(key)
      && (state.workflow === "runs" || state.resources.runs.status !== "idle");
    shown = key;
    const nowWorking = WORKING.includes(state.activity);
    if (changed || nowWorking !== working) {
      working = nowWorking;
      wait = FIRST_POLL_MS;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    }
    // Opening an archived trail uses its own read on the saved floor.
    if (changed && state.selection.floorId === "current") refresh();
    schedule();
  });
  return () => {
    disposed = true;
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
};

/** More than the Activity rows any screen shows at once. The ones asked for longest ago go first, so a visible row keeps its picture. */
const RUN_THUMBNAILS_KEPT = 60;

/** The robot draws its picture a quarter turn clockwise from the map's own axes. Show it the way the map shows the home. */
const facingLikeMap = async (picture: Blob): Promise<Blob> => {
  const drawn = await createImageBitmap(picture);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = drawn.height;
    canvas.height = drawn.width;
    const context = canvas.getContext("2d")!;
    context.setTransform(0, -1, 1, 0, 0, drawn.width);
    context.drawImage(drawn, 0, 0);
    return await new Promise((done, fail) => canvas.toBlob((turned) => turned ? done(turned) : fail(new Error("no picture")), "image/png"));
  } finally {
    drawn.close();
  }
};

/**
 * Read one clean's map picture into `runThumbnails`, keeping the few last asked for
 * and revoking the object URLs it drops. A failed read, including a 404 for
 * a clean whose picture the robot hasn't made yet, can be asked again a minute
 * later, which is also how often the server looks for new pictures. Then a
 * read that failed for another reason leaves an empty entry, which tells a row
 * still in view to ask again (run-picture.ts). A 404 leaves none: each repeat
 * would have the robot send every picture it keeps.
 */
export const readRunThumbnail = async (
  store: WorkspaceStore,
  backend: MaticBackend,
  entryId: string,
  id: string,
  pending: { reads: Set<string>; retry: Map<string, number>; asked: Set<string>; timers?: Set<number> },
  retired: () => boolean,
  signal?: AbortSignal,
): Promise<void> => {
  pending.asked.delete(id);
  pending.asked.add(id);
  if (retired() || store.value.runThumbnails[id] || pending.reads.has(id) || (pending.retry.get(id) ?? 0) > Date.now()) return;
  pending.reads.add(id);
  let url: string;
  try {
    const picture = await backend.runThumbnail(entryId, id, signal);
    // One that can't be decoded is left for the image to report.
    const shown = await facingLikeMap(picture).catch(() => picture);
    if (retired()) return;
    url = URL.createObjectURL(shown);
  } catch (error) {
    if (retired()) return;
    const missing = (error as { status?: number | null } | null)?.status === 404;
    pending.retry.set(id, Date.now() + 60_000);
    if (id in store.value.runThumbnails) {
      const { [id]: _asked, ...rest } = store.value.runThumbnails;
      store.dispatch({ type: "result", runThumbnails: rest });
    }
    // Re-render then, so a Cleaning history still showing the run asks again.
    const timer = window.setTimeout(() => {
      pending.timers?.delete(timer);
      if (retired()) return;
      pending.retry.delete(id);
      const known = store.value.runThumbnails;
      store.dispatch({ type: "result", runThumbnails: missing || known[id] ? { ...known } : { ...known, [id]: "" } });
    }, 60_000);
    pending.timers?.add(timer);
    return;
  } finally {
    pending.reads.delete(id);
  }
  if (retired()) {
    URL.revokeObjectURL(url);
    return;
  }
  const asked = [...pending.asked];
  const kept = Object.entries(store.value.runThumbnails).filter(([known]) => known !== id)
    .sort(([a], [b]) => asked.indexOf(a) - asked.indexOf(b));
  for (const [, old] of kept.slice(0, Math.max(0, kept.length - RUN_THUMBNAILS_KEPT + 1))) URL.revokeObjectURL(old);
  store.dispatch({ type: "result", runThumbnails: Object.fromEntries([...kept.slice(-RUN_THUMBNAILS_KEPT + 1), [id, url]]) });
};
