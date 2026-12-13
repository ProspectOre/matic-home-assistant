import type { MaticBackend } from "../map-studio-v4/backend";
import type { SceneModel } from "../map-studio-v4/backend-contracts";
import type { PhotoGallery } from "../map-studio-v4/photo-gallery-data";
import { syntheticScene } from "./synthetic-fixtures";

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

const management = (includeCurrentCapture = false) => ({
  generation: includeCurrentCapture ? 5 : 4, capture_paused: false, capacity_blocked: false,
  records: includeCurrentCapture ? [record(2), record(1), record(0)] : [record(1), record(0)],
  usage: {
    record_count: includeCurrentCapture ? 3 : 2,
    automatic_count: includeCurrentCapture ? 3 : 2,
    kept_count: 0, trash_count: 0,
    compressed_bytes: includeCurrentCapture ? 3_072 : 2_048,
    active_compressed_bytes: includeCurrentCapture ? 3_072 : 2_048,
    trash_compressed_bytes: 0, reserved_bytes: 0, reserved_count: 0,
  },
});

const photos: PhotoGallery = {
  map: { mapSessionKey: "a".repeat(64), missionId: 7 },
  viewpoints: [{ id: "back-door", name: "Back door", missionId: 7, x: 1, y: 2, heading: 0, roomId: "room-a" }],
  albums: [
    { id: "tour-2", photos: [
      { id: "tour-new", capturedAt: timestamps[2]!, fromMaticApp: false, starred: true, area: "Kitchen", pose: null,
        url: `/api/matic_robot/photo/${entryId}/tour-new`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/tour-new` },
      { id: "tour-old", capturedAt: "2026-12-01T09:10:00Z", fromMaticApp: false, starred: false, area: "Office", pose: null,
        url: `/api/matic_robot/photo/${entryId}/tour-old`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/tour-old` },
    ] },
    { id: "manual", photos: [
      { id: "app-photo", capturedAt: "2026-11-30T10:00:00Z", fromMaticApp: true, starred: false, area: null, pose: null,
        url: `/api/matic_robot/photo/${entryId}/app-photo`, previewUrl: `/api/matic_robot/photo/${entryId}/preview/app-photo` },
    ] },
  ],
};

let photosEmpty = false;
let photosAccessDenied = false;
let activityEmpty = false;
let captured = false;

export const setActivityFixtureScenario = (scenario: string): void => {
  photosEmpty = scenario === "photos-empty" || scenario === "activity-empty";
  photosAccessDenied = scenario === "photos-access";
  activityEmpty = scenario === "activity-empty";
  captured = false;
};

const image = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="18"><rect width="24" height="18" fill="#c9dbe2"/><circle cx="12" cy="9" r="5" fill="#738b9a"/></svg>`], { type: "image/svg+xml" });

const scene = (revision: number, source: "live" | "history"): SceneModel => ({
  ...syntheticScene(), revision, source, etag: null,
});

export const activityFixtureBackend = {
  photoGallery: async () => {
    if (photosAccessDenied) throw Object.assign(new Error("forbidden"), { status: 403 });
    return photosEmpty ? { map: null, viewpoints: [], albums: [] } : photos;
  },
  photoChange: async (path: string, init: RequestInit) => {
    if (!path.endsWith("/controls")) throw new Error("unsupported walkthrough action");
    return { revision: "preview", vacuum: "vacuum.preview", button: "button.preview", running: false, wait: 0,
      rooms: { "room-a": "Kitchen", "room-b": "Living room", "room-c": "Office", "room-d": "Bedroom" },
      tasks: { "ai_task.example": "Example task" }, allowed: true, blocked: ["room-d"], seconds: 900,
      ...(init.body ? JSON.parse(String(init.body)) : {}) };
  },
  photo: async () => image,
  scene: async (_url: string, revision: number) => ({
    scene: scene(revision, "history"), floorCoherent: true, revision, notModified: false,
  }),
  archiveRequest: async (_entry: string, operation: string, body?: unknown) => {
    if (operation === "current") {
      const created = !captured;
      captured = true;
      const saved = record(2);
      const capture = { created, snapshot: saved };
      const compareRequested = body !== null && typeof body === "object"
        && !Array.isArray(body) && "compare_record_id" in body;
      return compareRequested ? { ...capture, catalog: management(true) } : capture;
    }
    if (operation === "manage" && body) return { generation: 5, request_id: (body as { request_id: string }).request_id };
    if (operation === "manage") {
      const value = management(captured);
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
