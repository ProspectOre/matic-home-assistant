import type { Unchecked } from "./backend-contracts";
import type { RunSummary, RunTarget, SmartStopPhase } from "./backend-schema";
import type {
  HassEntityLike,
  HassLike,
  HassProjection,
  PanelLike,
  RobotActivity,
  RobotChoice,
  RobotRunStatus,
  RobotDetails,
  RobotSettings,
  ScheduledRun,
} from "./contracts";
import type { Destination, MappingStage } from "./robot-report";

const activityForVacuum = (
  state: string,
  attributes: Readonly<Record<string, unknown>> | undefined,
): RobotActivity => {
  if (attributes?.recharge_and_resume === true) {
    return "recharging";
  }
  if (attributes?.water_refill === "heading_to_sink" || attributes?.water_refill === "waiting_for_refill") {
    return attributes.water_refill;
  }
  switch (state) {
    case "cleaning": case "paused": case "returning": case "docked": case "idle":
      return state;
    case "error":
      return "problem";
    default:
      return "unknown";
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const SCHEDULE_TEXT_MAX = 1024;

const scheduleText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() && value.length <= SCHEDULE_TEXT_MAX ? value.trim() : null;

// The robot schedules calendar names its next run that hasn't started yet.
const scheduledRun = (value: unknown): ScheduledRun | null => {
  if (!isRecord(value)) return null;
  const name = scheduleText(value.name);
  const startsAt = value.start;
  if (!name || typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt))) return null;
  return { name, startsAt, detail: scheduleText(value.description) };
};

const boundedPercent = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(100, value)));
};

// Allow three 30-second cleaning heartbeats. Prefer a report timestamp
// because rounded percentages can stay unchanged across multiple polls.
// Older adapters supply no timestamps and rely on sensor availability.
const recent = (sensor?: HassEntityLike) => {
  const stamp = sensor?.last_reported ?? sensor?.last_updated;
  if (stamp === undefined) return sensor;
  const age = Date.now() - Date.parse(stamp);
  return age >= -5000 && age <= 90000 ? sensor : undefined;
};

// Seconds in each unit Home Assistant may show a duration sensor in.
const DURATION_SECONDS: Readonly<Record<string, number>> = { ms: 0.001, s: 1, min: 60, h: 3600, d: 86400 };

const durationSeconds = (sensor: HassEntityLike | undefined): number | null => {
  const value = Number(sensor?.state.trim() || NaN);
  const unit = sensor?.attributes?.unit_of_measurement;
  const scale = typeof unit === "string" ? DURATION_SECONDS[unit] : undefined;
  return Number.isFinite(value) && value >= 0 && scale !== undefined ? Math.round(value * scale) : null;
};

// The Cleaning phase, Run progress and Time remaining sensors.
const robotRunStatus = (metrics: ReadonlyMap<string, HassEntityLike>): RobotRunStatus | null => {
  const value = metrics.get("cleaning_phase")?.state;
  const phase = value === "interior" || value === "edges" || value === "toekicks" ? value : null;
  const percent = boundedPercent(Number(recent(metrics.get("run_progress"))?.state.trim() || NaN));
  const remainingSeconds = durationSeconds(recent(metrics.get("time_remaining")));
  return phase || percent !== null || remainingSeconds !== null ? { phase, percent, remainingSeconds } : null;
};

/** The selected entry's entities, by the value of their `attribute`; a value two entities share counts as missing. */
const entryEntities = (
  entities: readonly (readonly [string, HassEntityLike])[],
  entryKey: string | null,
  attribute: "matic_metric" | "matic_setting" | "matic_detail",
): ReadonlyMap<string, readonly [string, HassEntityLike]> => {
  const found = new Map<string, readonly [string, HassEntityLike] | null>();
  for (const item of entities) {
    const key = item[1].attributes?.[attribute];
    if (entryKey && typeof key === "string" && maticEntryKey(item[1]) === entryKey) found.set(key, found.has(key) ? null : item);
  }
  return new Map([...found].filter((item): item is [string, readonly [string, HassEntityLike]] => !!item[1]));
};

const maticEntryKey = (entity: HassEntityLike): string | null => {
  const key = entity.attributes?.matic_entry_id;
  return typeof key === "string" && key ? key : null;
};

const roomCompletionTimes = (value: unknown): Readonly<Record<string, string>> => {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([id, record]) =>
    isRecord(record) && typeof record.at === "string" && Number.isFinite(Date.parse(record.at))
      ? [[id, record.at]] : []));
};

const RUN_ID = /^[a-zA-Z0-9_-]{1,128}$/u;
// A Record keyed by the generated union fails the build when a phase is added or removed.
const SMART_STOP_PHASES: ReadonlySet<unknown> = new Set(Object.keys({
  finishing_room: true, finishing_area: true, verifying_completion: true, returning_to_dock: true,
} satisfies Record<SmartStopPhase, true>));
const PARTIAL_OUTCOMES: ReadonlySet<unknown> = new Set(["stopped_docked", "failed", "cancelled", "recharge_suspended"]);

/**
 * The history sensor's `run` attribute (plan_history.run_summary), checked
 * field by field. Keep the terminal run while paused to guard against stale Resume.
 */
const runProjection = (value: unknown, timing: HassEntityLike | undefined, docked: boolean) => {
  if (!isRecord(value)) return {};
  const { run_id: runId, outcome, room_count: rooms, completed_room_count: completed, target: rawTarget,
    smart_stop_phase: rawPhase } = value as Unchecked<RunSummary>;
  if (typeof runId !== "string" || !RUN_ID.test(runId) || !Number.isSafeInteger(rooms) || !Number.isSafeInteger(completed)
    || (completed as number) < 0 || (completed as number) > (rooms as number)) return {};
  if (docked && outcome === "stopped_docked") return {};
  const raw = isRecord(rawTarget) ? rawTarget as Unchecked<RunTarget> : null;
  const target = raw && (raw.kind === "room" || raw.kind === "area") && typeof raw.id === "string"
    ? raw as RunTarget : null;
  const rawSmartStopEnabled = (value as Unchecked<RunSummary>).smart_stop_enabled;
  const smartStopEnabled = typeof rawSmartStopEnabled === "boolean" ? rawSmartStopEnabled : undefined;
  const phase = SMART_STOP_PHASES.has(rawPhase) ? rawPhase as SmartStopPhase : null;
  const running = outcome === "running";
  const shown = running ? rooms !== 0 : outcome === "unverified" || PARTIAL_OUTCOMES.has(outcome);
  const metric = timing?.attributes;
  const percent = timing && /^\d{1,3}$/u.test(timing.state) ? Number(timing.state) : NaN;
  const estimate = running && target?.kind === "room" && metric?.run_id === runId
    && metric.room_id === target.id && metric.status === "running"
    && typeof metric.room === "string" && metric.room && percent <= 100
    ? { roomId: target.id as string, room: metric.room, percent } : undefined;
  const kind = phase === "finishing_area" || target?.kind === "area" ? "area" as const : "room" as const;
  return {
    lastRun: shown ? Object.freeze({ runId, outcome: running ? "running" as const : outcome === "unverified" ? "unverified" as const : "partial" as const,
      ...(estimate ? { estimate } : {}),
      ...(target ? { target: { kind: target.kind, id: target.id as string, name: safeLabel(target.name) } } : {}),
      ...(smartStopEnabled === undefined ? {} : { smartStopEnabled }),
      completedRoomCount: completed as number, roomCount: rooms as number }) : null,
    smartStop: running && phase
      ? Object.freeze({ runId, target: target?.kind === kind ? safeLabel(target.name) : null, kind, phase }) : null,
  };
};

const safeUserKey = (value: unknown): string => {
  const key = String(value || "local-user")
    .replaceAll(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 128);
  return key || "local-user";
};

const safeLabel = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const label = value.trim();
  return label && Array.from(label).length <= 128 && !/[\u0000-\u001f\u007f]/u.test(label) ? label : null;
};

// Home Assistant's name for a state: its friendly name, else its object id with spaces.
const stateName = (hass: HassLike | undefined, entityId: string): string =>
  safeLabel(hass?.states?.[entityId]?.attributes?.friendly_name)
  ?? entityId.slice(entityId.indexOf(".") + 1).replaceAll("_", " ");

/**
 * Robots that share a name are told apart by their area, else their device's
 * name, else their entity id: the first that differs for every robot of that
 * name. It goes ahead of the name, so a narrow picker still shows it.
 */
const robotChoices = (hass: HassLike | undefined, robots: ReadonlyMap<string, string>, language: string): RobotChoice[] => {
  const fold = (text: string) => text.toLocaleLowerCase(language);
  const named = Array.from(robots, ([entryId, entityId]) => {
    const registered = hass?.entities?.[entityId];
    const device = registered?.device_id ? hass?.devices?.[registered.device_id] : undefined;
    const areaId = registered?.area_id || device?.area_id;
    return {
      entryId,
      entityId,
      name: stateName(hass, entityId),
      area: areaId ? safeLabel(hass?.areas?.[areaId]?.name) : null,
      device: safeLabel(device?.name_by_user) ?? safeLabel(device?.name),
    };
  });
  return named.map((robot) => {
    const group = named.filter((member) => fold(member.name) === fold(robot.name));
    if (group.length === 1) return { entryId: robot.entryId, name: robot.name, label: robot.name };
    const key = (["area", "device"] as const).find((field) => {
      const labels = group.map((member) => member[field]);
      return labels.every((label) => label && fold(label) !== fold(robot.name))
        && new Set(labels.map((label) => fold(label!))).size === group.length;
    });
    return { entryId: robot.entryId, name: robot.name, label: `${(key && robot[key]) || robot.entityId} · ${robot.name}` };
  }).sort((left, right) => left.name.localeCompare(right.name, language, { sensitivity: "base" })
    || left.label.localeCompare(right.label, language, { sensitivity: "base" }))
    .map(({ entryId, label }) => ({ entryId, label }));
};

/**
 * While Home Assistant starts, it lists a Matic vacuum before it has any state
 * for it. That robot is on its way back; one that was removed is not listed.
 */
const isStarting = (hass: HassLike | undefined, entityId: string): boolean =>
  entityId.startsWith("vacuum.") && hass?.entities?.[entityId]?.platform === "matic_robot" && !hass.states?.[entityId];

// Match HA's own menu visibility. The drawer belongs to HA, and the panel
// can be narrower than HA's viewport when the sidebar is docked.
export const needsDrawer = (hass: HassLike | undefined, narrow: boolean) =>
  !hass?.kioskMode && !hass?.auth?.external?.config?.hasSidebar
    && (narrow || hass?.dockedSidebar === "always_hidden");

export class HassAdapter {
  #signature = "";
  #projection: HassProjection | null = null;

  project(
    hass: HassLike | undefined,
    panel: PanelLike | undefined,
    preferredEntry: string | null = null,
  ): HassProjection {
    const states = hass?.states ?? {};
    const entities = Object.entries(states);
    const panelEntry = panel?.config?.entry_id;
    const configuredEntry = typeof panelEntry === "string" ? panelEntry : null;
    const requestedEntry = preferredEntry || configuredEntry;
    let selectedVacuum: HassEntityLike | null = null;
    let selectedVacuumEntityId: string | null = null;
    let selectedEntryKey: string | null = requestedEntry;
    const robots = new Map<string, string>();
    const histories = new Map<string, Readonly<Record<string, unknown>>>();
    const schedules = new Map<string, ScheduledRun | null>();

    for (const [entityId, entity] of entities) {
      const entryKey = maticEntryKey(entity);
      if (!entryKey) continue;
      if (entityId.startsWith("sensor.") && entity.attributes?.run !== undefined) {
        histories.set(entryKey, entity.attributes);
      }
      if (entityId.startsWith("calendar.") && entity.attributes?.matic_next_run !== undefined) {
        schedules.set(entryKey, scheduledRun(entity.attributes.matic_next_run));
      }
      if (!entityId.startsWith("vacuum.")) continue;
      robots.set(entryKey, entityId);
      if (requestedEntry ? entryKey === requestedEntry : !selectedVacuum) {
        selectedVacuum = entity;
        selectedVacuumEntityId = entityId;
        selectedEntryKey = entryKey;
      }
    }

    const userKey = safeUserKey(hass?.user?.id);
    const known = this.#projection;
    // The page keeps the robot it last knew, as it does while the connection itself is gone.
    // The dashboard card asks for a robot without a state by its entity (card.ts).
    if (known?.vacuumEntityId && known.userKey === userKey && isStarting(hass, known.vacuumEntityId)
      && (requestedEntry === null || requestedEntry === known.entryKey || requestedEntry === known.vacuumEntityId)) {
      return this.#settle({ ...known, host: { ...known.host, connected: false } });
    }
    const starting = !selectedVacuum && Object.keys(hass?.entities ?? {}).some((entityId) => isStarting(hass, entityId));

    const settings = entryEntities(entities, selectedVacuum && selectedEntryKey, "matic_setting");
    const host = {
      connected: hass?.connected !== false && !starting,
      administrator: hass?.user?.is_admin === true,
      robotConnected: selectedVacuum !== null
        && selectedVacuum.state !== "unavailable"
        && selectedVacuum.state !== "unknown",
      robotCount: robots.size,
    } as const;
    const activity = selectedVacuum
      ? activityForVacuum(selectedVacuum.state, selectedVacuum.attributes)
      : "unknown";
    const metrics = new Map([...entryEntities(entities, selectedEntryKey, "matic_metric")].map(([key, item]) => [key, item[1]]));
    const battery = selectedVacuum && metrics.get("battery")?.state;
    const batteryPercent = boundedPercent(battery ? Number(battery) : selectedVacuum?.attributes?.battery_level);
    const areaSensor = selectedVacuum && metrics.get("current_area");
    const area = areaSensor?.state;
    const currentArea = area && area.trim() && area !== "unknown" && area !== "unavailable" ? area : null;
    const robotRun = selectedVacuum ? robotRunStatus(metrics) : null;
    const alertSensor = selectedVacuum && metrics.get("robot_alert");
    const language = hass?.selectedLanguage || hass?.language || "en";
    const dateLanguage = hass?.locale?.language || language;
    const timeZone = hass?.locale?.time_zone === "server" ? hass.config?.time_zone : undefined;
    // Kept while unchanged, so the shell's `dates` property does not churn.
    const previousDates = this.#projection?.dates;
    const dates = previousDates?.language === dateLanguage && previousDates.timeZone === timeZone
      ? previousDates
      : { language: dateLanguage, timeZone };
    const choices = robotChoices(hass, robots, language);
    const robotLabel = choices.find((choice) => choice.entryId === selectedEntryKey && selectedVacuum)?.label ?? "Robot";
    const history = histories.get(selectedEntryKey ?? "");
    const { lastRun = null, smartStop = null } = runProjection(history?.run, recent(metrics.get("current_room_estimated_progress")), activity === "docked");
    return this.#settle({
      robotSettings: Object.fromEntries(settings) as RobotSettings,
      robotDetails: Object.fromEntries(entryEntities(entities, selectedVacuum && selectedEntryKey, "matic_detail")) as RobotDetails,
      host,
      activity,
      batteryPercent,
      currentArea,
      robotRun,
      robotAlert: alertSensor?.state ?? null,
      lidOpen: (alertSensor?.attributes?.alerts as readonly string[] | undefined)?.includes("lid_open"),
      goingTo: (selectedVacuum?.attributes?.going_to ?? null) as Destination | null,
      mapping: (selectedVacuum?.attributes?.mapping ?? null) as MappingStage | null,
      language,
      imperial: hass?.config?.unit_system?.length === "mi",
      dates,
      userKey,
      areaReportedAt: Date.parse(areaSensor?.last_reported ?? areaSensor?.last_updated ?? ""),
      vacuumReportedAt: Date.parse(selectedVacuum?.last_reported ?? selectedVacuum?.last_updated ?? ""),
      vacuumEntityId: selectedVacuumEntityId,
      entryKey: selectedEntryKey,
      robotLabel,
      robots: choices,
      roomsLastCleaned: roomCompletionTimes(history?.last_completed_by_room),
      lastRun,
      smartStop,
      nextSchedule: schedules.get(selectedEntryKey ?? "") ?? null,
    });
  }

  /** The same object while nothing in it changed. */
  #settle(projection: HassProjection): HassProjection {
    const signature = JSON.stringify(projection);
    if (signature === this.#signature && this.#projection) return this.#projection;
    this.#signature = signature;
    this.#projection = projection;
    return projection;
  }
}
