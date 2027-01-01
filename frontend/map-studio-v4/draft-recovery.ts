import type { PlanDraft, WorkspaceIntent, WorkspaceState } from "./contracts";
import { MAX_ROOM_SEQUENCE_SIZE } from "./contracts";
import { validOutline } from "./area-outline";
import { COVERAGES, MODES } from "./cleaning-labels";
import { captureCoordinateEdit, heldReasonKey, isSelectedRobotUnavailable, reduceWorkspace } from "./state";

const prefix = "matic:draft:1:";
const lifetime = 24 * 60 * 60 * 1000;
const limit = 96 * 1024;
const opened = new WeakMap<object, { key: string; raw: string | null }>();
const active = new WeakMap<object, { key: string; raw: string; data: string; baseline: string }>();

// Sweep only our own records when an editor opens. Expired copies never qualify
// for recovery, even if storage was unavailable during the last sweep.
let nextSweep = 0;
function prune() {
  const now = Date.now();
  if (nextSweep > now) return;
  nextSweep = now + 60_000;
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    try {
      const { expires } = JSON.parse(raw);
      if (raw.length <= limit && Number.isFinite(expires) && expires > now && expires <= now + lifetime) continue;
    } catch { /* malformed local draft */ }
    remove(key, raw);
  }
}

function scope(s: WorkspaceState) {
  const plan = s.workflow === "plan" && s.planView === "edit";
  if (!plan && s.workflow !== "draw" && s.workflow !== "areaReview") return null;
  // A zone's drawing isn't kept: it would come back as a custom area.
  if (!plan && s.areaDraft.zone) return null;
  const { owner, resources: { entry, plans, areas } } = s;
  if (!owner?.entryKey || owner.userKey === "local-user" || !owner.userKey || !s.host.administrator
    || !entry?.mapSessionKey || !entry.mapSessionVerified || !entry.mapFloorCoherent
    || s.selection.entryId !== owner.entryKey || entry.entryId !== owner.entryKey || s.selection.historyId !== null) return null;
  const token = plan ? plans.value?.floorToken : areas.value?.floorToken;
  if (plan ? plans.status !== "ready" : areas.status !== "ready" || !token
    || (s.areaDraftFloorToken !== null && s.areaDraftFloorToken !== token)) return null;
  const id = plan ? s.planDraft.id : s.areaDraft.id;
  const saved = plan ? plans.value?.plans.find(p => p.id === id) : areas.value?.areas.find(a => a.id === id);
  if (id !== null && !saved) return null;
  const key = prefix + JSON.stringify([owner.userKey, owner.entryKey, entry.mapFloorOrdinal,
    entry.mapSessionKey, token, plan ? "plan" : s.areaOrigin, id]);
  // A changed saved object must never be silently overwritten by an old edit.
  const baseline = saved && ("rooms" in saved
    ? [saved.name, saved.enabled, saved.runBehavior, saved.returnToBase, saved.occupancyAware,
      // Only when on, so a draft kept before this setting existed still matches.
      ...(saved.beforeAfterPhotos ? ["before-after-photos"] : []),
      saved.roomOrder, saved.entries, saved.rooms.map(roomFields), ...Object.entries(saved.occupancySensors ?? {}).sort()]
    : [saved.name, saved.cleaningMode, saved.coverageSetting, saved.circles, saved.outline]);
  return { key, plan, baseline: JSON.stringify(baseline ?? null) };
}

function roomFields({ roomId, cleaningMode, coverageSetting, smartStop, smartStopThreshold, tiptoe, cadence }: PlanDraft["rooms"][number]) {
  return { roomId, cleaningMode, coverageSetting,
    ...(smartStop === undefined ? {} : { smartStop }),
    ...(tiptoe === undefined ? {} : { tiptoe }),
    ...(smartStopThreshold === undefined ? {} : { smartStopThreshold }),
    ...(cadence === undefined ? {} : { cadence }) };
}

function remove(key: string, raw: string) {
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
}

// Checkpoint committed edits, not unload events. A browser may skip every exit hook.
export function trackDraft(shell: { state: WorkspaceState }) {
  const s = shell.state;
  const previous = active.get(shell);
  const plan = s.workflow === "plan" && s.planView === "edit" && s.planDraft.dirty;
  const area = (s.workflow === "draw" || s.workflow === "areaReview") && (s.areaDraft.dirty || s.draw.dirty);
  try {
    if (!plan && !area) {
      if (previous) {
        active.delete(shell);
        // Losing the robot closes the editor but keeps its recovery copy,
        // even when the same tab reconnects before the next edit.
        if (s.host.connected && s.host.administrator && s.host.robotCount > 0
          && !isSelectedRobotUnavailable(s) && scopeOwnerMatches(previous.key, s)) remove(previous.key, previous.raw);
      }
      const clean = scope(s);
      // A catalog refresh temporarily removes the scope without closing the editor.
      if (!clean) {
        if (!(s.workflow === "plan" && s.planView === "edit") && s.workflow !== "draw" && s.workflow !== "areaReview") opened.delete(shell);
      }
      else if (previous || opened.get(shell)?.key !== clean.key) {
        opened.set(shell, { key: clean.key, raw: localStorage.getItem(clean.key) });
      }
      return;
    }
    const context = scope(s);
    if (!context || s.command === "pending") return;
    if (previous && (previous.key !== context.key || previous.baseline !== context.baseline)) return;
    const { name, runBehavior, enabled, returnToBase, occupancyAware, beforeAfterPhotos, rooms, areas, occupancySensors, parkedRooms, parkedAreas } = s.planDraft;
    const draft = plan ? { name, runBehavior, enabled, returnToBase, occupancyAware, beforeAfterPhotos, occupancySensors,
      rooms: rooms.map(roomFields), areas, parkedRooms: parkedRooms.map(roomFields), parkedAreas }
      : { name: s.areaDraft.name, cleaningMode: s.areaDraft.cleaningMode, coverageSetting: s.areaDraft.coverageSetting,
        smartStop: s.areaDraft.smartStop, circles: s.draw.circles, outline: s.draw.outline ?? null };
    const data = JSON.stringify({ baseline: context.baseline, draft });
    if (previous?.key === context.key && previous.data === data) return;
    // A tab editing an older copy must not overwrite a newer checkpoint.
    const initial = opened.get(shell);
    const expected = previous ?? initial;
    if (expected && expected.key !== context.key) return;
    if (localStorage.getItem(context.key) !== (expected?.raw ?? null)) return;
    const raw = JSON.stringify({ expires: Date.now() + lifetime, data });
    if (raw.length > limit) return;
    localStorage.setItem(context.key, raw);
    active.set(shell, { key: context.key, raw, data, baseline: context.baseline });
  } catch { /* Storage may be disabled. The in-memory editor and leave guard still work. */ }
}

function scopeOwnerMatches(key: string, s: WorkspaceState) {
  const [user, robot] = JSON.parse(key.slice(prefix.length));
  return user === s.owner?.userKey && robot === s.owner?.entryKey;
}

const integer = (n: number, min = 0, max = 100) => Number.isInteger(n) && n >= min && n <= max;
const flag = (v: unknown) => typeof v === "boolean";
const label = (v: unknown) => typeof v === "string" && v.length <= 1024;
const settings = (v: PlanDraft["rooms"][number]) => MODES.includes(v.cleaningMode) && COVERAGES.includes(v.coverageSetting)
  && (v.smartStop === undefined || flag(v.smartStop));

function planPatch(s: WorkspaceState, draft: PlanDraft): WorkspaceIntent | null {
  const { name, runBehavior, enabled, returnToBase, occupancyAware, beforeAfterPhotos = false, rooms, areas } = draft;
  const catalog = s.resources.plans.value!;
  const { parkedRooms = [], parkedAreas = [], occupancySensors = s.planDraft.occupancySensors } = draft;
  if (!Array.isArray(parkedRooms) || !Array.isArray(parkedAreas) || !Array.isArray(rooms) || !Array.isArray(areas)
    || !occupancySensors || typeof occupancySensors !== "object" || Array.isArray(occupancySensors)) return null;
  const allRooms = [...rooms, ...parkedRooms];
  const allAreas = [...areas, ...parkedAreas];
  for (const [id, entity] of Object.entries(occupancySensors)) {
    if (!catalog.rooms.some(r => r.roomId === id) || typeof entity !== "string"
      || !(s.planDraft.occupancySensors[id] === entity || catalog.occupancyChoices?.some(c => c.entityId === entity))) return null;
  }
  if (!label(name) || !["ordered", "intelligent"].includes(runBehavior)
    || ![enabled, returnToBase, occupancyAware, beforeAfterPhotos].every(flag)
    || allRooms.length > MAX_ROOM_SEQUENCE_SIZE || allAreas.length > MAX_ROOM_SEQUENCE_SIZE
    || new Set(allRooms.map(r => r.roomId)).size !== allRooms.length
    || new Set(allAreas.map(a => a.areaId)).size !== allAreas.length) return null;
  for (const room of allRooms) {
    const c = room.cadence;
    if (!catalog.rooms.some(r => r.roomId === room.roomId) || !settings(room)
      || (room.tiptoe !== undefined && !flag(room.tiptoe))
      || (room.smartStopThreshold !== undefined && !integer(room.smartStopThreshold))
      || (c !== undefined && (!["shared", "plan"].includes(c.scope) || !flag(c.doMopNext) || !flag(c.doCoverageNext)
        || ![c.mopEveryN, c.coverageEveryN].every(n => n === null || integer(n, 1))
        || !(c.periodicCoverageSetting === null || COVERAGES.includes(c.periodicCoverageSetting))))) return null;
  }
  if (allAreas.some(a => !label(a.name) || !integer(a.slot, 0, parkedAreas.includes(a) ? MAX_ROOM_SEQUENCE_SIZE : rooms.length) || !settings(a) || !flag(a.smartStop)
    || !s.resources.areas.value?.areas.some(saved => saved.id === a.areaId))) return null;
  const hydrate = (room: PlanDraft["rooms"][number]) => ({
    ...s.planDraft.rooms.find(r => r.roomId === room.roomId), ...roomFields(room),
  });
  const areaFields = ({ areaId, name, cleaningMode, coverageSetting, smartStop, slot }: PlanDraft["areas"][number]) =>
    ({ areaId, name, cleaningMode, coverageSetting, smartStop, slot });
  return { type: "patch-plan-draft", patch: { name, runBehavior, enabled, returnToBase, occupancyAware, beforeAfterPhotos, occupancySensors,
    rooms: rooms.map(hydrate), parkedRooms: parkedRooms.map(hydrate),
    areas: areas.map(areaFields), parkedAreas: parkedAreas.map(areaFields) } };
}

export function recovery(s: WorkspaceState) {
  const context = scope(s);
  // A review that asks to redraw its area says so alone; the draft is offered
  // in Draw, where the redraw happens. One to check and confirm, including one the robot says it can rebind, keeps it.
  if (!context || s.dialog || heldReasonKey(s) || !s.host.connected
    || (s.workflow === "areaReview" && s.areaDraft.id !== null && (s.areaDraft.status === "stale" || s.areaDraft.status === "unknown") && !s.areaDraft.canRebind)
    || (context.plan ? s.planDraft.dirty : (s.workflow === "areaReview" && s.areaDraft.id === null) || s.draw.dirty || s.areaDraft.dirty)) return null;
  const { key } = context;
  try {
    prune();
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > limit) return null;
    const { expires, data } = JSON.parse(raw);
    if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + lifetime) {
      remove(key, raw);
      return null;
    }
    const { baseline, draft } = JSON.parse(data);
    if (baseline !== context.baseline) return null;
    const adopt = (shell: object) => opened.set(shell, { key, raw });
    const discard = (shell: object) => { try { remove(key, raw); opened.set(shell, { key, raw: null }); } catch { /* unavailable */ } };
    const intents: WorkspaceIntent[] = [];
    if (context.plan) {
      const patch = planPatch(s, draft);
      if (!patch) return null;
      intents.push(patch);
    } else {
      const { name, cleaningMode, coverageSetting, smartStop, circles, outline } = draft;
      if (!label(name) || !settings(draft) || !flag(smartStop) || !Array.isArray(circles)
        || circles.length > 512 || circles.some(c => ![c.x, c.y, c.radius].every(Number.isFinite)
          || Math.abs(c.x) > 1e6 || Math.abs(c.y) > 1e6 || c.radius < .05 || c.radius > 2.5)
        || (outline !== null && (!Array.isArray(outline.points) || !flag(outline.closed) || !validOutline(outline)))) return null;
      // A settings-only edit must not dirty the saved geometry. A changed shape
      // goes through the same Redraw transition and admission checks as a stroke.
      if (s.workflow === "draw" || JSON.stringify([circles, outline]) !== JSON.stringify([s.draw.circles, s.draw.outline ?? null])) {
        if (s.workflow === "areaReview") intents.push({ type: "open-workflow", workflow: "draw" });
        const drawing = intents.reduce(reduceWorkspace, s);
        const coordinateEdit = drawing.draw.tool === "pan" ? null : captureCoordinateEdit(drawing, drawing.draw.tool);
        if (!coordinateEdit) return null;
        intents.push({ type: "set-draft-circles", coordinateEdit, circles, outline });
      }
      intents.push({ type: "patch-area-draft", patch: { name, cleaningMode, coverageSetting, smartStop } });
    }
    return { raw, intents, discard, adopt };
  } catch { return null; }
}
