import { readFileSync } from "node:fs";

// A lived-in synthetic home on the recorded wire shapes: nine rooms, ten saved
// areas (long, accented, right-to-left, one that needs a check, one that needs a
// redraw), five saved plans (one has a room that was removed from the map) and
// a stored view from an older release. Staged screens use four rooms and two
// plans; this is the size where lists scroll and names wrap.
const wire = JSON.parse(readFileSync(new URL("fixtures/backend_wire.json", import.meta.url), "utf8"));

const rect = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
const ROOMS = [
  ["kitchen", "Kitchen", rect(0, 0, 4, 3.5)],
  ["dining", "Dining room", rect(4, 0, 7.5, 3.5)],
  ["living", "Living room", rect(7.5, 0, 12, 3.5)],
  ["hall", "Hallway", rect(0, 3.5, 12, 4.7)],
  ["primary", "Primary bedroom", rect(0, 4.7, 4.5, 9)],
  ["bath", "Primary bathroom", rect(4.5, 4.7, 6.5, 9)],
  ["kids", "Kids’ bedroom", rect(6.5, 4.7, 9, 9)],
  ["office", "Home office", rect(9, 4.7, 12, 7)],
  ["mud", "Laundry and mudroom", rect(9, 7, 12, 9)],
].map(([key, name, boundary]) => ({ room_id: `room_${key}`, name, boundary }));

const area = (id, name, x, y, extra = {}) => ({
  id, name, circles: [{ x, y, radius: 0.35 }, { x: x + 0.4, y: y + 0.2, radius: 0.35 }],
  cleaning_mode: "vacuum", coverage_setting: "standard", status: "current", can_rebind: false, ...extra,
});
const AREAS = [
  area("entry", "Entryway", 1.2, 4.1),
  area("dining-table", "Under the dining table", 5.7, 1.8, { cleaning_mode: "mop" }),
  area("pet-bowls", "Pet bowls", 0.8, 0.8, { cleaning_mode: "vacuum_and_mop", coverage_setting: "heavy_duty" }),
  area("island", "Around the kitchen island and under the breakfast bar stools", 2.4, 2.2, { coverage_setting: "quick" }),
  area("sofa-rug", "Sofa rug 🛋️", 9.8, 1.6),
  area("play-mat", "Kids’ play mat", 7.6, 6.8, { coverage_setting: "heavy_duty" }),
  area("café", "Café corner", 11.2, 0.6),
  area("مدخل", "السجادة قرب الباب", 3.2, 4.2),
  area("porch", "Old porch mat", 11.4, 8.4, { status: "review", can_rebind: true }),
  area("garage", "Garage door", 1, 8.5, { status: "stale" }),
];

// A room the map no longer has leaves the run's preview with nothing to clean there.
const preview = (steps) => ({
  entries: steps.filter((step) => step.area || ROOMS.some((room) => room.room_id === `room_${step.room}`)).map((step) => step.room
    ? { kind: "room", room_id: `room_${step.room}`, name: ROOMS.find((room) => room.room_id === `room_${step.room}`).name, cleaning_mode: step.mode ?? "vacuum",
      coverage_setting: step.coverage ?? "standard", smart_stop: false, smart_stop_threshold: 50, cadence_reasons: [] }
    : { kind: "area", area_id: step.area, name: AREAS.find((candidate) => candidate.id === step.area).name, cleaning_mode: step.mode ?? "vacuum",
      coverage_setting: step.coverage ?? "standard", smart_stop: false, cadence_reasons: [] }),
  mission_boundaries: [], preview_token: "f".repeat(64), blocker: null,
});
const plan = (id, name, run, steps, extra = {}) => {
  const rooms = steps.filter((step) => step.room).map(({ room, mode = "vacuum", coverage = "standard" }) =>
    ({ room_id: `room_${room}`, cleaning_mode: mode, coverage_setting: coverage, smart_stop: false, smart_stop_threshold: 50 }));
  return {
    ...structuredClone(wire.plans.plans[0]), id, name, run_behavior: run, enabled: true, rooms,
    room_order: rooms.map((room) => room.room_id),
    entries: steps.map((step) => step.room ? { kind: "room", room_id: `room_${step.room}` }
      : { kind: "area", area_id: step.area, name: AREAS.find((candidate) => candidate.id === step.area)?.name ?? step.area,
        cleaning_mode: step.mode ?? "vacuum", coverage_setting: step.coverage ?? "standard", smart_stop: false }),
    next_run_preview: preview(steps), next_run_estimate_seconds: 2400, ...extra,
  };
};
const PLANS = [
  plan("daily", "Daily clean", "intelligent", [{ room: "kitchen" }, { room: "dining" }, { room: "living" }, { room: "hall" }, { area: "entry" }]),
  plan("weekend", "Weekend deep clean with the kids’ rooms and the mudroom", "ordered",
    ROOMS.map(({ room_id }) => ({ room: room_id.slice(5), mode: "vacuum_and_mop", coverage: "heavy_duty" }))),
  plan("bedrooms", "Bedrooms", "ordered", [{ room: "primary" }, { room: "bath" }, { room: "kids" }, { room: "gone" }]),
  plan("after-dinner", "After dinner", "ordered", [{ room: "kitchen" }, { area: "dining-table" }, { area: "island", coverage: "quick" }, { area: "pet-bowls" }]),
  plan("spots", "Spots", "ordered", [{ area: "entry" }, { area: "sofa-rug" }, { area: "play-mat" }, { area: "porch" }]),
];

export const realisticRooms = () => structuredClone(ROOMS);
export const realisticAreas = () => structuredClone(AREAS);
export const realisticAreasCatalog = () => ({
  ...structuredClone(wire.areas), scene_url: "/api/matic_robot/slam_scene/synthetic",
  rooms: realisticRooms(), areas: realisticAreas(), selected_area: null,
});
export const realisticPlansCatalog = () => ({
  ...structuredClone(wire.plans), rooms: ROOMS.map(({ room_id, name }) => ({ room_id, name })),
  plans: structuredClone(PLANS), selected_plan: "daily",
});

const CELL = 0.015;
/** The scene's room list in cells, the way the robot's map metadata gives it. */
export const realisticSceneRooms = () => ROOMS.map(({ name, boundary }) => {
  const cells = boundary.map(([x, y]) => [Math.round(x / CELL), Math.round(y / CELL)]);
  const center = [0, 1].map((axis) => cells.reduce((sum, point) => sum + point[axis], 0) / cells.length);
  return { name, boundary: cells, boundary_closed: true, center };
});

/** What an earlier release stored for this user: its camera and view choices. */
export const legacyPreferences = () => ({
  version: 4, view: "three", appearance: "photo", labels: true, quality: "auto", layers: {},
  cameras: { three: { yaw: 2.4, pitch: 0.2, zoom: 0.02, targetX: 900, targetZ: -400 }, top: { yaw: 0, pitch: 1.5, zoom: 9, targetX: -3000, targetZ: 5000 } },
  cameraKey: "synthetic-entry|1",
});
