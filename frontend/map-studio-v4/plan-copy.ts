import type { NextRunPreviewStep, PlanAreaEntry, PlanRoom, SavedPlan } from "./backend-contracts";
import type { PlanDraft, PlanDraftArea } from "./contracts";
import { formatList } from "./localize";

// Shared by the shell's home plan card and the plan views, so only what the
// card needs lives here; the rest is in plan-cadence.ts.

/** The views' translate: key, fallback and the values for its placeholders. */
export type Translate = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>) => string;

/** A count as the language writes it. */
export const formatNumber = (locale: string, value: number): string => new Intl.NumberFormat(locale).format(value);

export const shortRoomList = (t: Translate, locale: string, names: string[]): string => names.length <= 3
    ? formatList(locale, names)
    : formatList(locale, [...names.slice(0, 2), t("v4_rooms_more", "{count} more", { count: formatNumber(locale, names.length - 2) })]);

/**
 * A saved plan's entries in run order: a custom area, or null for the plan's
 * next room. Map Studio edits rooms only, so its areas come from the entries
 * as sent; the catalog parser rejects entries it can't read before they reach
 * these views.
 */
const planEntrySlots = (entries: SavedPlan["entries"]): (PlanAreaEntry | null)[] =>
  (entries ?? []).map((entry) => entry.kind === "area" ? entry : null);

/** A saved plan's custom areas, in run order. */
export const planAreas = (plan: SavedPlan): PlanAreaEntry[] =>
  planEntrySlots(plan.entries).filter((slot): slot is PlanAreaEntry => slot !== null);

/** The plan's rooms with its custom areas back in their places; rooms beyond the saved ones go last. */
export const withPlanAreas = <T>(plan: SavedPlan, rooms: readonly T[], area: (entry: PlanAreaEntry) => T): T[] => {
  const queue = [...rooms];
  return [...planEntrySlots(plan.entries).flatMap((slot) => slot ? [area(slot)] : queue.splice(0, 1)), ...queue];
};

/** One step of a plan draft's run: a room with its settings, or a custom area. */
type DraftStep =
  | { readonly room: PlanRoom; readonly area?: undefined }
  | { readonly room?: undefined; readonly area: PlanDraftArea };

/**
 * A draft's run order: its rooms, with each custom area after its slot's
 * rooms. The `save_plan` request sends the same order (catalog-writes.ts).
 */
export const draftSteps = ({ rooms, areas }: Pick<PlanDraft, "rooms" | "areas">): DraftStep[] =>
  [...rooms, null].flatMap((room, at): DraftStep[] => [
    ...areas.filter((area) => Math.min(area.slot, rooms.length) === at).map((area) => ({ area })),
    ...room ? [{ room }] : [],
  ]);

/** A run order back as the draft's rooms and areas, each area after the rooms before it. */
export const fromSteps = (steps: readonly DraftStep[]): Pick<PlanDraft, "rooms" | "areas"> => {
  const rooms: PlanRoom[] = [];
  const areas: PlanDraftArea[] = [];
  for (const { room, area } of steps) {
    if (room) rooms.push(room);
    else areas.push({ ...area, slot: rooms.length });
  }
  return { rooms, areas };
};

/** The names of the saved plans that clean a custom area, quoted, in the catalog's order. */
export const plansWithArea = (plans: readonly SavedPlan[] | undefined, areaId: string): string[] =>
  (plans ?? []).filter((plan) => planAreas(plan).some((area) => area.areaId === areaId)).map((plan) => `"${plan.name}"`);

/** "2 rooms · 1 custom area": a plan's rooms (none when it has only areas) and its custom areas. */
export const roomsAndAreas = (t: Translate, locale: string, rooms: number, areas: number, context: "plan" | "home" = "plan"): string => [
  ...rooms || !areas ? [rooms === 1
    ? t("v4_plan_summary_rooms_one", "1 room")
    : t("v4_plan_summary_rooms", "{count} rooms", { count: formatNumber(locale, rooms) })] : [],
  ...areas && context === "home" ? [areas === 1
    ? t("v4_home_area_one", "1 area")
    : t("v4_home_areas", "{count} areas", { count: formatNumber(locale, areas) })] : areas ? [areas === 1
    ? t("v4_plan_summary_areas_one", "1 custom area")
    : t("v4_plan_summary_areas", "{count} custom areas", { count: formatNumber(locale, areas) })] : [],
].join(" · ");

/**
 * The due lines (`v4_due_*`): one whole string per due kind, in
 * the order mop, quick, optimal, heavy duty. A rotation's level is the
 * preview room's own vacuum coverage.
 */
export const dueLines = (t: Translate, locale: string, steps: readonly NextRunPreviewStep[]): string[] => {
  const due = (match: (step: NextRunPreviewStep) => boolean): string | null => {
    const names = steps.filter(match).map((step) => step.name);
    return names.length ? formatList(locale, names) : null;
  };
  const rotation = (level: PlanRoom["coverageSetting"]) => due((step) =>
    step.cadenceReasons.includes("coverage_due") && step.coverageSetting === level);
  const mop = due((step) => step.cadenceReasons.includes("mop_due"));
  const quick = rotation("quick");
  const optimal = rotation("standard");
  const heavy = rotation("heavy_duty");
  return [
    mop && t("v4_due_mop", "Mop due in {rooms}", { rooms: mop }),
    quick && t("v4_due_quick", "Quick vacuum due in {rooms}", { rooms: quick }),
    optimal && t("v4_due_optimal", "Optimal vacuum due in {rooms}", { rooms: optimal }),
    heavy && t("v4_due_heavy", "Heavy duty vacuum due in {rooms}", { rooms: heavy }),
  ].filter((line): line is string => Boolean(line));
};

export const allRoomsOccupied = (plan: SavedPlan): boolean => {
  const preview = plan.nextRunPreview;
  if (preview?.blocker !== "plan_rooms_held" || preview.steps.length || !preview.heldRooms?.length
    || preview.missingRooms?.length || preview.dailyLimitHeldRooms?.length || planAreas(plan).length) return false;
  const occupied = new Set(preview.heldRooms.map(room => room.roomId));
  return plan.rooms.length > 0 && plan.rooms.every(room => occupied.has(room.roomId));
};

export const planLimitState = (plan: SavedPlan): "reached" | "unknown" | null => {
  const preview = plan.nextRunPreview;
  const limits = preview?.dailyLimitHeldRooms;
  if (preview?.blocker !== "daily_limit_reached" || preview.steps.length || !limits?.length
    || preview.heldRooms?.length || preview.missingRooms?.length || planAreas(plan).length
    || limits.some(room => !room.reached || room.limit == null)) return null;
  const held = new Set(limits.map(room => room.roomId));
  if (!plan.rooms.length || !plan.rooms.every(room => held.has(room.roomId))) return null;
  if (limits.every(room => !room.reason)) return "reached";
  return limits.every(room => room.reason === "completion_history_unverified") ? "unknown" : null;
};

export const dailyLimitSummary = (t: Translate, plan: SavedPlan): string | null =>
  planLimitState(plan) === "reached" ? t("v4_plan_all_limited", "Daily limit reached · Resets at midnight") : null;

const reducedRun = (t: Translate, locale: string, plan: SavedPlan, home = false): string | null => {
  const preview = plan.nextRunPreview;
  if (!plan.enabled || !preview || preview.blocker || !preview.steps.length || !/^[0-9a-f]{64}$/u.test(preview.previewToken ?? "")) return null;
  const limited = preview.dailyLimitHeldRooms ?? [];
  const skipped = limited.length + (preview.heldRooms?.length ?? 0) + (preview.missingRooms?.length ?? 0);
  if (!skipped) return null;
  const rooms = preview.steps.filter(step => "roomId" in step).length;
  const scope = roomsAndAreas(t, locale, rooms, preview.steps.length - rooms, home ? "home" : "plan");
  const room = limited[0];
  const reason = !home && skipped === 1 && room?.reached && !room.reason
    ? t("v4_plan_limit_reached_named", "{room} reached its daily limit", { room: room.name })
    : t("v4_plan_skipped_count", "{count} skipped", { count: formatNumber(locale, skipped) });
  return `${scope} · ${reason}`;
};

export const shortcutSummary = (t: Translate, locale: string, plan: SavedPlan): string => {
  const reduced = reducedRun(t, locale, plan, true);
  if (reduced) return reduced;
  const preview = plan.enabled && plan.nextRunPreview;
  if (preview && !preview.blocker && preview.steps.some(step => step.cadenceReasons.some(reason => reason === "mop_due" || reason === "coverage_due"))) {
    const { steps } = preview;
    const rooms = steps.filter(step => "roomId" in step).length;
    const scope = roomsAndAreas(t, locale, rooms, steps.length - rooms, "home");
    const vacuum = steps.some(step => step.cleaningMode !== "mop");
    const mop = steps.some(step => step.cleaningMode !== "vacuum" || step.cadenceReasons.includes("mop_due"));
    const mode = vacuum && mop ? t("v4_home_vacuum_mop", "Vacuum and mop")
      : vacuum ? t("v4_mode_vacuum", "Vacuum") : t("v4_mode_mop", "Mop");
    return `${scope} · ${mode}`;
  }
  const scope = roomsAndAreas(t, locale, plan.rooms.length, planAreas(plan).length, "home");
  return plan.runBehavior === "ordered" ? scope : `${scope} · ${t("plan_intelligent", "Smart Order")}`;
};

/** A plan row's second line: room count and run order (`v4_plan_row_*`). */
export const planRowLine2 = (t: Translate, locale: string, plan: SavedPlan): string => {
  const reduced = reducedRun(t, locale, plan);
  if (reduced) return reduced;
  const count = plan.rooms.length;
  const ordered = plan.runBehavior === "ordered";
  const areas = planAreas(plan).length;
  if (areas) {
    return `${roomsAndAreas(t, locale, count, areas)} · ${ordered
      ? t("plan_ordered", "Saved order")
      : t("plan_intelligent", "Smart Order")}`;
  }
  if (count === 1) {
    return ordered
      ? t("v4_plan_row_ordered_one", "1 room · Saved order")
      : t("v4_plan_row_rotation_one", "1 room · Smart Order");
  }
  return ordered
    ? t("v4_plan_row_ordered", "{count} rooms · Saved order", { count: formatNumber(locale, count) })
    : t("v4_plan_row_rotation", "{count} rooms · Smart Order", { count: formatNumber(locale, count) });
};
