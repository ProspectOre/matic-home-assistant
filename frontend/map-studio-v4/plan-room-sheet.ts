import { html, nothing } from "lit";
import type { CleaningMode, CoverageSetting, PlanRoom } from "./backend-contracts";
import type { PlanDraftArea } from "./contracts";
import { isNativeSelectControl } from "./gesture-controller";
import { icon, iconBack } from "./icons";
import { COVERAGES, MODES, coverageLabel, modeLabel, scheduleLine, settingLabel } from "./plan-cadence";
import { formatNumber, type Translate } from "./plan-copy";
import { roomSmartStop, roomTiptoe } from "./room-smart-stop";
import { modeChangeNote, roomModePatch } from "./room-mode";

type Setting = Pick<PlanRoom, "cleaningMode" | "coverageSetting">;

/**
 * A plan room's settings on one line for its Edit row:
 * "Vacuum · Optimal · Smart Stop 80% · Mop every 3 cleans".
 */
export const roomSummary = (t: Translate, locale: string, room: PlanRoom): string => [
  settingLabel(t, room),
  room.tiptoe && t("v4_tiptoe", "Tiptoe"),
  room.smartStop && ((room.smartStopThreshold ?? 50) === 0
    ? t("v4_room_summary_stop_always", "Smart Stop always finishes")
    : t("v4_room_summary_stop", "Smart Stop {percent}%", { percent: formatNumber(locale, room.smartStopThreshold ?? 50) })),
  scheduleLine(t, locale, room.cadence),
].filter(Boolean).join(" · ");

/** A plan custom area's settings on one line: its setting, then Smart Stop. */
export const areaSummary = (t: Translate, area: Setting & Pick<PlanDraftArea, "smartStop">): string =>
  [settingLabel(t, area), area.smartStop && t("v4_smart_stop", "Smart Stop")].filter(Boolean).join(" · ");

/** What the sheet needs from the Edit view that opens it. */
export interface RoomSheetContext {
  readonly t: Translate;
  readonly locale: string;
  /** The shared reason's id while a save holds every Edit control, else null. */
  readonly held: string | null;
  /** The list the sheet returns to, as its heading names it. */
  readonly back: string;
  readonly close: () => void;
}

export type RoomSheetTarget =
  | {
    readonly kind: "room";
    readonly key: string;
    readonly name: string;
    readonly room: PlanRoom;
    readonly change: (patch: Partial<PlanRoom>) => void;
    /** What Tiptoe off means for the room: the robot's own quiet hours (tiptoeRoomDefault). */
    readonly tiptoeDefault: string;
    /** The room's daily clean limit row (plan-limits.ts). */
    readonly limit: unknown;
    /** The room's cleaning routine block (plan-cadence.ts scheduleBlock). */
    readonly routine: unknown;
  }
  | {
    readonly kind: "area";
    readonly key: string;
    readonly name: string;
    readonly area: PlanDraftArea;
    readonly change: (patch: Partial<PlanDraftArea>) => void;
    /** What the area needs before it can clean, or null. */
    readonly problem: string | null;
  };

/** Cleaning mode and, unless the mode only mops, vacuum coverage, both named for the room or area. */
const modeFields = (context: RoomSheetContext, target: RoomSheetTarget, note: string | null) => {
  const { t, held } = context;
  const value: Setting = target.kind === "room" ? target.room : target.area;
  const names = target.kind === "room"
    ? [t("v4_room_cleaning_system_named", "Cleaning mode for {room}", { room: target.name }),
      t("v4_room_vacuum_coverage_named", "Vacuum coverage for {room}", { room: target.name })]
    : [t("v4_area_cleaning_mode_named", "Cleaning mode for {area}", { area: target.name }),
      t("v4_area_vacuum_coverage_named", "Vacuum coverage for {area}", { area: target.name })];
  const mode = (next: CleaningMode) => target.kind === "room"
    ? target.change(roomModePatch(target.room, next)) : target.change({ cleaningMode: next });
  const select = <T extends string>(label: string, name: string, current: T, options: readonly T[],
    text: (option: T) => string, change: (option: T) => void, described: string | null) => html`<label class="field ms-field">${label}
    <select class="ms-select" aria-label=${name} aria-disabled=${held ? "true" : nothing}
      aria-describedby=${described ?? nothing} .value=${current}
      @change=${(event: Event) => {
        const control = event.currentTarget as HTMLSelectElement;
        if (held) control.value = current;
        else change(control.value as T);
      }}>${options.map((option) => html`<option value=${option} ?selected=${option === current}>${text(option)}</option>`)}</select>
  </label>`;
  return html`<div class="ms-split room-mode">
      ${select(t("v4_cleaning_system", "Cleaning mode"), names[0]!, value.cleaningMode, MODES, (option) => modeLabel(t, option), mode,
        [held, note ? "mode-reason" : null].filter(Boolean).join(" ") || null)}
      ${value.cleaningMode === "mop" ? nothing : select(t("vacuum_coverage", "Vacuum coverage"), names[1]!, value.coverageSetting,
        COVERAGES, (option) => coverageLabel(t, option), (option: CoverageSetting) => target.change({ coverageSetting: option }), held)}
    </div>
    ${note ? html`<p class="schedule-note" id="mode-reason" role="status">${note}</p>` : nothing}`;
};

const group = (id: string, title: string, body: unknown) => html`<section class="sheet-group" aria-labelledby=${id}>
  <h4 class="ms-group-title" id=${id}>${title}</h4>
  <div class="ms-group">${body}</div>
</section>`;

/**
 * One room's or custom area's settings in plan Edit, opened from its row:
 * Cleaning, Stopping, Limits and Cleaning routine for a room; Cleaning and
 * Stopping for a custom area, which runs every time. Back and Escape return
 * to the row.
 */
export const roomSheet = (context: RoomSheetContext, target: RoomSheetTarget) => {
  const { t, held } = context;
  const room = target.kind === "room" ? target.room : null;
  return html`<section class="room-sheet" data-room-sheet=${target.key} aria-labelledby="room-sheet-title"
    @keydown=${(event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isNativeSelectControl(event)) return;
      event.preventDefault();
      event.stopPropagation();
      context.close();
    }}>
    <div class="room-sheet__head">
      <button class="ms-btn ms-btn--secondary" type="button" data-room-sheet-back @click=${context.close}>
        ${icon(iconBack, { directional: true })}<span>${context.back}</span></button>
      <h3 id="room-sheet-title" tabindex="-1"><bdi dir="auto">${target.name}</bdi></h3>
      ${target.kind === "area" ? html`<p class="ms-meta">${t("v4_plan_area_every_run", "Custom area · Every run")}</p>
        ${target.problem ? html`<p class="ms-meta">${target.problem}</p>` : nothing}` : nothing}
    </div>
    ${group("sheet-cleaning", t("v4_room_sheet_cleaning", "Cleaning"), html`<div class="sheet-fields">
      ${modeFields(context, target, room ? modeChangeNote(room, t) : null)}</div>
      ${room && target.kind === "room" ? roomTiptoe(t, target.name, room, held, (tiptoe) => target.change({ tiptoe }), target.tiptoeDefault) : nothing}`)}
    ${group("sheet-stopping", t("v4_room_sheet_stopping", "Stopping"), target.kind === "room"
      ? roomSmartStop(t, context.locale, target.name, target.room, held, target.change, "plan")
      : html`<label class="ms-switch-row">
        <span class="ms-row__body"><span>${t("v4_smart_stop", "Smart Stop")}</span>
          <small class="ms-meta" id="area-stop-hint">${t("v4_smart_stop_area_hint", "Finish this area before docking.")}</small></span>
        <button class="ms-switch" type="button" role="switch" aria-checked=${String(target.area.smartStop)}
          aria-label=${t("v4_smart_stop_for_area", "Smart Stop for {area}", { area: target.name })}
          aria-describedby=${["area-stop-hint", held].filter(Boolean).join(" ")}
          aria-disabled=${held ? "true" : nothing}
          @click=${() => { if (!held) target.change({ smartStop: !target.area.smartStop }); }}></button>
      </label>`)}
    ${target.kind === "room" ? html`
      ${group("sheet-limits", t("v4_room_sheet_limits", "Limits"), target.limit)}
      <div class="sheet-routine">${target.routine}</div>` : nothing}
  </section>`;
};
