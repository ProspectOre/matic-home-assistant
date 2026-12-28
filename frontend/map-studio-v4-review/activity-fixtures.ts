import type { MaticBackend } from "../map-studio-v4/backend";
import type { HistoryCatalog } from "../map-studio-v4/backend-contracts";
import type { PhotoGallery } from "../map-studio-v4/photo-gallery-data";
import { comparisonFrame, comparisonGroup, comparisonScene, type ComparisonFixture } from "./comparison-fixtures";

const entryId = "synthetic-entry";
const ids = ["1".padStart(32, "0"), "2".padStart(32, "0"), "3".padStart(32, "0")];
const timestamps = ["2026-11-28T09:00:00Z", "2026-11-30T18:30:00Z", "2026-12-01T09:15:00Z"];

const record = (index: number) => ({
  id: ids[index]!, content_id: String(index + 1).repeat(24), created_at: timestamps[index]!,
  revision: index + 1, point_count: 2_400, scene_url: `/saved/${ids[index]}`,
  name: index === 0 ? "Earlier map" : index === 1 ? "Kitchen update" : null,
  retention: "automatic", deleted_until: null, imported: false, comparison_group: null,
  frame: null, compressed_bytes: 1_024,
});

// The saved maps the scenario's map history lists, so the archive knows each one it opens.
let historyRecords: ReturnType<typeof record>[] = [];

const management = (includeCurrentCapture = false) => {
  const records = [...(includeCurrentCapture ? [record(2), record(1), record(0)] : [record(1), record(0)]), ...historyRecords];
  const bytes = records.length * 1_024;
  return {
    generation: includeCurrentCapture ? 5 : 4, capture_paused: capturePaused, retention_days: retentionDays, capacity_blocked: false,
    records,
    usage: {
      record_count: records.length, automatic_count: records.length, kept_count: 0, trash_count: 0,
      compressed_bytes: bytes, active_compressed_bytes: bytes,
      trash_compressed_bytes: 0, reserved_bytes: 0, reserved_count: 0,
    },
  };
};

const photos: PhotoGallery = {
  map: { mapSessionKey: "a".repeat(64), missionId: 7 },
  viewpoints: [{ id: "back-door", name: "Back door", missionId: 7, x: 1, y: 2, heading: 0, roomId: "room-a" }],
  routes: [
    { id: "evening", name: "Evening photos", missionId: 7, stops: [
      { label: "Office", roomId: "room-c", viewpointId: null, spot: null, lookAround: 1 },
      { label: "Kitchen", roomId: "room-a", viewpointId: null, spot: null, lookAround: 1 },
      { label: "Living room", roomId: "room-b", viewpointId: null, spot: null, lookAround: 1 },
    ] },
    { id: "door", name: "Is the back door shut", missionId: 7, stops: [
      { label: "Back door", roomId: "room-a", viewpointId: "back-door", spot: null, lookAround: 1 },
    ] },
  ],
  albums: [
    { id: "tour-2", photos: [
      { id: "tour-new", capturedAt: timestamps[2]!, fromMaticApp: false, starred: true, area: "Kitchen", pose: null,
        url: `/api/matic_robot/photo/${entryId}/tour-new`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/tour-new`, check: { stop: "Kitchen", index: 1, turn: 0, route: "Evening photos", routeId: "evening" }, clean: null },
      { id: "tour-old", capturedAt: "2026-12-01T09:10:00Z", fromMaticApp: false, starred: false, area: "Office", pose: null,
        url: `/api/matic_robot/photo/${entryId}/tour-old`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/tour-old`, check: { stop: "Office", index: 0, turn: 0, route: "Evening photos", routeId: "evening" }, clean: null },
    ] },
    { id: "manual", photos: [
      { id: "kitchen-before", capturedAt: "2026-11-30T18:25:00Z", fromMaticApp: false, starred: false, area: "Kitchen", pose: null,
        url: `/api/matic_robot/photo/${entryId}/kitchen-before`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/kitchen-before`, check: null, clean: null },
      { id: "app-photo", capturedAt: "2026-11-30T10:00:00Z", fromMaticApp: true, starred: false, area: null, pose: null,
        url: `/api/matic_robot/photo/${entryId}/app-photo`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/app-photo`, check: null, clean: null },
    ] },
  ],
};

let photosEmpty = false;
/** The staged photo tour (photo-tour-stage.ts), and whether this one has started. */
let tourScenario: string | null = null;
let tourRunning = false;
let photosAccessDenied = false;
let activityEmpty = false;
let captured = false;
let retentionDays = 30;
let capturePaused = false;
let comparison: ComparisonFixture = "unaligned";

export const setActivityFixtureScenario = (scenario: string, history: HistoryCatalog | null): void => {
  const known = new Set(ids);
  historyRecords = (history?.floors ?? []).flatMap((floor) => floor.snapshots)
    // Only archive ids (32 hex digits, archive-contracts.ts): Home's own
    // synthetic history names its maps, and the archive refuses those.
    .filter((snapshot) => /^[a-f0-9]{32}$/.test(snapshot.id) && !known.has(snapshot.id))
    .map((snapshot) => ({ ...record(0), id: snapshot.id, content_id: snapshot.id.slice(-24), created_at: snapshot.createdAt,
      revision: snapshot.revision, point_count: snapshot.pointCount, scene_url: snapshot.sceneUrl, name: null }));
  photosEmpty = scenario === "photos-empty" || scenario === "activity-empty";
  photosAccessDenied = scenario === "photos-access";
  activityEmpty = scenario === "activity-empty";
  tourScenario = scenario.startsWith("photos-tour-") ? scenario : null;
  tourRunning = false;
  captured = false;
  retentionDays = 30;
  capturePaused = false;
  comparison = scenario === "history-comparison-changed" ? "changed"
    : scenario === "history-comparison-same" ? "same" : "unaligned";
};

/** The catalog, with the frame the comparison scenario gives its saved maps. */
const catalog = async (includeCurrentCapture = false) => {
  const value = management(includeCurrentCapture);
  const frame = await comparisonFrame(comparison);
  return { ...value, records: value.records.map((row) => ({ ...row, frame, comparison_group: comparisonGroup(comparison) })) };
};

// Fictional room illustrations for the walkthrough. No household images.
const image = (url: string) => {
  const path = url.split("?")[0]!;
  const earlier = path.endsWith("kitchen-before");
  const kitchen = earlier || path.endsWith("tour-new");
  const study = path.endsWith("tour-old");
  const furnishings = kitchen
    ? '<path fill="#668885" d="M0 64H160V95H0Z"/><path stroke="#334e4c" d="M30 65V95M60 65V95M90 65V95M120 65V95"/><path stroke="#fcf5e8" stroke-width="5" d="M0 63H160"/><path fill="#aa774d" d="M0 7H54V42H0ZM116 7H160V42H116Z"/><path fill="#405456" d="M34 45H48L46 61H36Z"/>'
    : study
      ? '<path fill="#8e6149" d="M0 5H45V94H0ZM54 57H149V64H54ZM57 64H62V94H57ZM141 64H146V94H141Z"/><path stroke="#dec4a1" stroke-width="3" d="M0 28H45M0 51H45M0 74H45"/><path fill="#33424a" d="M86 30H128V54H86Z"/><rect x="72" y="55" width="31" height="34" rx="8" fill="#657977"/>'
      : '<rect x="10" y="52" width="118" height="42" rx="10" fill="#c58662"/><rect x="21" y="59" width="45" height="18" rx="4" fill="#e9cdb2"/><rect x="70" y="59" width="45" height="18" rx="4" fill="#e9cdb2"/><path fill="#7e4e33" d="M56 85H137V92H56ZM62 92H67V106H62ZM128 92H133V106H128Z"/>';
  return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 160 120">
    <rect width="160" height="120" fill="${study ? "#b6c4bd" : "#ede2ce"}"/>
    <path fill="#c49e78" d="M0 88H160V120H0Z"/><path fill="#efe3ce" d="M30 97H130L150 117H10Z"/>
    <path fill="#c5e1ec" stroke="white" stroke-width="3" d="M60 10H110V52H60ZM85 10V52M60 31H110"/>
    ${furnishings}
    ${earlier ? '<path fill="#9a6743" d="M52 82H90V107H52Z"/><path fill="#d5a570" d="M52 82L60 74H98L90 82Z"/><path fill="#855336" d="M90 82L98 74V99L90 107Z"/><path fill="#ebcb98" d="M68 82L76 74H82L74 82V91H68Z"/>' : ""}
    <path fill="#a55d3f" d="M136 77H155L152 99H139Z"/>
    <path fill="#47674e" d="M145 78Q117 71 124 48Q143 51 145 78Q136 55 148 34Q160 58 145 78Q148 58 160 60Q160 77 145 78"/>
  </svg>`], { type: "image/svg+xml" });
};

const scheduleList = {
  rooms: [{ id: "room-a", name: "Kitchen" }, { id: "room-b", name: "Living room" }, { id: "room-c", name: "Office" }],
  can_add_refill: true,
  schedules: [
    { id: "1", revision: "1", kind: "cleaning", enabled: true, editable: true, minute: 540, timezone: "UTC", name: "Kitchen",
      weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday"], cleaning_mode: "vacuum", coverage_setting: "standard",
      rooms: ["Kitchen"], room_count: 1, room_ids: ["room-a"] },
    { id: "2", revision: "1", kind: "refill", enabled: false, editable: true, minute: 615, timezone: "UTC", weekdays: ["saturday"] },
  ],
};

const planSchedule = { enabled: true, plan_enabled: true, timezone: "UTC", waiting: null, last: null };
const planScheduleList = {
  plans: [{ id: "daily", name: "Daily clean" }, { id: "morning", name: "Before work" }, { id: "weekend", name: "Weekend deep clean" }],
  schedules: [
    { ...planSchedule, id: "p1", plan_id: "daily", name: "Daily clean", weekdays: ["monday", "wednesday", "friday"], minute: 600 },
    { ...planSchedule, id: "p2", plan_id: "weekend", name: "Weekend deep clean", weekdays: ["saturday"], minute: 690,
      last: { at: "2026-10-10T11:30:00+00:00", result: "skipped", reason: "robot_busy" } },
  ],
};

export const activityFixtureBackend = {
  photoGallery: async () => {
    if (photosAccessDenied) throw Object.assign(new Error("forbidden"), { status: 403 });
    return photosEmpty ? { map: null, viewpoints: [], routes: [], albums: [] } : photos;
  },
  photoChange: async (path: string, init: RequestInit) => {
    if (path.includes("/plan_schedules/") && init.method === "GET") return planScheduleList;
    if (path.includes("/schedules/") && init.method === "GET") return scheduleList;
    if (!path.endsWith("/controls")) throw new Error("unsupported walkthrough action");
    if (init.method === "POST") return { summary:"Simulated answer for the walkthrough. No image was sent." };
    return { revision: "preview", vacuum: "vacuum.preview", button: "button.preview", running: false, wait: 0,
      rooms: { "room-a": "Kitchen", "room-b": "Living room", "room-c": "Office", "room-d": "Bedroom" },
      tasks: { "ai_task.example": "Example task" }, allowed: true, blocked: ["room-d"], seconds: 900, clear: null,
      // Two of the staged tour's three photos are saved: tour-2's Office and Kitchen.
      ...(tourRunning ? { running: true, progress: { id: "tour-2", phase: "visiting", saved: 2, total: 3, current: "Living room", next: null, route: "Evening photos",
        stops: [{ name: "Office", state: "saved", photos: ["tour-old"] }, { name: "Kitchen", state: "saved", photos: ["tour-new"] }, { name: "Living room", state: "now", photos: [] }] } } : {}),
      ...(init.body ? JSON.parse(String(init.body)) : {}) };
  },
  // Only a staged photo tour calls a service: it runs until the page closes, fails, or returns tour-2.
  service: async (_domain: string, service: string) => {
    if (service !== "run_photo_tour" || !tourScenario) throw new Error("unsupported walkthrough action");
    if (tourScenario === "photos-tour-running") {
      tourRunning = true;
      return new Promise(() => undefined);
    }
    if (tourScenario === "photos-tour-error") {
      return { robots: [{ entity_id: "vacuum.preview", photos: [], error: { reason: "photo_tour_low_battery" } }] };
    }
    return { robots: [{ entity_id: "vacuum.preview", photos: [
      { room: "Office", photo_id: "tour-old", analysis: { summary: "Simulated answer: the window is closed." } },
      { room: "Kitchen", photo_id: "tour-new", analysis: { summary: "Simulated answer: nothing on the floor." } },
    ] }] };
  },
  photo: async (path: string) => image(path),
  scene: async (url: string, revision: number) => ({
    scene: await comparisonScene(comparison, !url.endsWith(ids[0]!), revision), floorCoherent: true, revision, notModified: false,
  }),
  archiveRequest: async (_entry: string, operation: string, body?: unknown) => {
    if (operation === "current") {
      const created = !captured;
      captured = true;
      const saved = record(2);
      const capture = { created, snapshot: saved };
      const compareRequested = body !== null && typeof body === "object"
        && !Array.isArray(body) && "compare_record_id" in body;
      return compareRequested ? { ...capture, catalog: await catalog(true) } : capture;
    }
    if (operation === "manage" && body && typeof body === "object" && "action" in body) {
      if (body.action === "set_retention" && "retention_days" in body) retentionDays = Number(body.retention_days);
      if (body.action === "pause_capture" || body.action === "resume_capture") capturePaused = body.action === "pause_capture";
    }
    if (operation === "manage" && body) return { generation: 5, request_id: (body as { request_id: string }).request_id };
    if (operation === "manage") {
      const value = await catalog(captured);
      if (activityEmpty) return {
        ...value,
        records: [],
        usage: { ...value.usage, record_count: 0, automatic_count: 0, compressed_bytes: 0, active_compressed_bytes: 0 },
      };
      return value;
    }
    throw new Error("unsupported walkthrough archive request");
  },
} as unknown as MaticBackend;

export const activityFixtureHistory = () => ({
  entryId,
  liveAvailable: true,
  floors: [{
    id: "saved-floor", active: false, readOnly: true, liveAvailable: false, label: "Home", ordinal: 1,
    snapshots: [record(0), record(1)].map(({ id, created_at, revision, point_count, scene_url }) => ({
      id, createdAt: created_at, revision, pointCount: point_count, sceneUrl: scene_url,
    })),
  }],
});
