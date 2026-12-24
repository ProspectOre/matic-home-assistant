import { html, nothing } from "lit";
import type { PlanRoom } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { formatNumber, type Translate } from "./plan-copy";
import { formatClock, tiptoeState } from "./robot-setting-values";

type Stop = Pick<PlanRoom, "smartStop" | "smartStopThreshold">;

export const roomStopSummary = (t: Translate, locale: string, threshold = 50) =>
  threshold === 0 ? t("v4_stop_always_row", "Smart Stop · Always finish this room")
    : t("v4_smart_stop_room_row", "Smart Stop · {percent}% of estimated room time", { percent: formatNumber(locale, threshold) });

/** The saved plan and one-time picker use the same percentage and Stop behavior. */
export const roomSmartStop = (
  t: Translate, locale: string, name: string, setting: Stop, held: string | null,
  patch: (change: Stop) => void, scope: "plan" | "once",
) => {
  const enabled = setting.smartStop === true;
  const value = setting.smartStopThreshold ?? 50;
  const percent = formatNumber(locale, value);
  const title = t("v4_smart_stop", "Smart Stop");
  const label = t("v4_smart_stop_for_room", "Smart Stop for {room}", { room: name });
  const threshold = t("v4_smart_stop_threshold_named", "Minimum share of estimated cleaning time for {room}", { room: name });
  const id = "room-stop-detail";
  const change = (next: number) => {
    if (!held && next >= 0 && next <= 100) patch({ smartStopThreshold: next });
  };
  const step = (delta: number, text: string) => html`<button type="button" class="ms-btn ms-btn--icon"
    aria-label=${text} ?disabled=${!!held || value + delta < 0 || value + delta > 100}
    @click=${() => change(value + delta)}>${delta < 0 ? "−" : "+"}</button>`;
  return html`<div class="room-stop">
    <label class="ms-switch-row">
      <span class="ms-row__body"><span class="stop-title">${title}${scope === "once"
        ? html`<small class="ms-meta" id="stop-scope">${t("v4_stop_once_scope", "This clean only")}</small>` : nothing}</span>
        <small id=${id} class="ms-meta">${enabled ? value === 0
      ? t("v4_smart_stop_always", "On Stop, always finish this room before docking, even without a time estimate.")
      : value === 100
        ? t("v4_stop_full_threshold", "On Stop, finish this room only if its full estimated cleaning time has elapsed. Otherwise, dock immediately.")
        : t("v4_stop_threshold_detail", "On Stop, finish this room if at least {percent}% of its estimated cleaning time has elapsed. Otherwise, dock immediately.", { percent })
        : t("v4_smart_stop_room_off", "Stop sends the robot straight to the dock. Turn on to finish this room first.")}</small>
      </span>
      <button type="button" class="ms-switch" role="switch" aria-label=${label}
        aria-checked=${String(enabled)} aria-disabled=${held ? "true" : nothing}
        aria-describedby=${[scope === "once" && "stop-scope", id, held].filter(Boolean).join(" ")}
        @click=${() => { if (!held) patch({ smartStop: !enabled }); }}></button>
    </label>
    ${enabled ? html`<div class="stop-adjust">
      ${step(-1, t("v4_stepper_decrease", "Decrease {label}", { label: threshold }))}
      <input class="ms-range" type="range" min="0" max="100" step="1" .value=${String(value)}
        aria-label=${threshold} aria-valuetext=${percent + "%"} aria-disabled=${held ? "true" : nothing}
        aria-describedby=${[id, held].filter(Boolean).join(" ")}
        @input=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          if (held) input.value = String(value);
          else change(input.valueAsNumber);
        }}>
      ${step(1, t("v4_stepper_increase", "Increase {label}", { label: threshold }))}
      <span class="stop-value ms-num" aria-hidden="true">${percent}%</span>
    </div>` : nothing}
  </div>`;
};

/** The robot's quiet hours in its own time, saying when they run past midnight; null while either time is unknown. */
export const tiptoeHours = (t: Translate, state: WorkspaceState, language?: string): string | null => {
  const tiptoe = tiptoeState(state);
  if (tiptoe?.borrowed) return null;
  const start = tiptoe?.start?.value;
  const end = tiptoe?.end?.value;
  if (!start || !end) return null;
  const from = formatClock(start, language);
  const until = formatClock(end, language);
  return end < start
    ? t("v4_tiptoe_hours_overnight", "{start} to {end} the next day, robot time", { start: from, end: until })
    : t("v4_tiptoe_hours", "{start} to {end}, robot time", { start: from, end: until });
};

/** What a plan room without its own Tiptoe follows: the robot's quiet hours, or none. */
export const tiptoeRoomDefault = (t: Translate, state: WorkspaceState, language?: string): string => {
  const hours = tiptoeHours(t, state, language);
  const tiptoe = tiptoeState(state);
  return !tiptoe?.borrowed && tiptoe?.enabled === false
    ? t("v4_tiptoe_default_off", "Tiptoe is off for the robot, so this room cleans at normal volume.")
    : hours ? t("v4_tiptoe_default", "Follows quiet hours, {hours}.", { hours })
      : t("v4_tiptoe_default_unknown", "Follows the robot's quiet hours.");
};

/** A plan room's own Tiptoe; `fallback` says what the room follows without it (tiptoeRoomDefault). */
export const roomTiptoe = (t: Translate, name: string, room: PlanRoom, held: string | null, patch: (value: boolean) => void, fallback: string) => html`<label class="ms-switch-row">
          <span class="ms-row__body">${t("v4_tiptoe", "Tiptoe")}
            <small class="ms-meta" id="tiptoe-detail">${room.tiptoe
              ? t("v4_tiptoe_room", "Always quiet in {room}. Quiet hours return after this room.", { room: name })
              : fallback}</small>
          </span>
          <button type="button" class="ms-switch" role="switch" aria-label=${t("v4_tiptoe_for_room", "Tiptoe for {room}", {room:name})}
            aria-checked=${String(room.tiptoe === true)} aria-disabled=${String(!!held)} aria-describedby="tiptoe-detail"
            @click=${() => { if (!held) patch(!room.tiptoe); }}></button>
        </label>`;
