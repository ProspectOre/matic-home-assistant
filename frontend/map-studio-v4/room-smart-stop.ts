import { html, nothing } from "lit";
import type { PlanRoom } from "./backend-contracts";
import { formatNumber, type Translate } from "./plan-copy";

type Stop = Pick<PlanRoom, "smartStop" | "smartStopThreshold">;

export const roomStopSummary = (t: Translate, locale: string, threshold = 50) =>
  threshold === 0 ? t("v4_stop_always_row", "Smart Stop · Always finish this room")
    : t("v4_smart_stop_room_row", "Smart Stop at {percent}% or more", { percent: formatNumber(locale, threshold) });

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
  const threshold = t("v4_smart_stop_threshold_named", "Finish threshold for {room}", { room: name });
  const id = "room-stop";
  const change = (next: number) => {
    if (!held && next >= 0 && next <= 100) patch({ smartStopThreshold: next });
  };
  const step = (delta: number, text: string) => html`<button type="button" class="ms-btn ms-btn--icon"
    aria-label=${text} ?disabled=${!!held || value + delta < 0 || value + delta > 100}
    @click=${() => change(value + delta)}>${delta < 0 ? "−" : "+"}</button>`;
  return html`<div class="room-stop">
    <label class="ms-switch-row">
      <span class="ms-row__body"><span class="stop-title">${title} <small class="ms-meta" id="stop-scope">${scope === "plan"
        ? t("v4_stop_plan_scope", "This plan only") : t("v4_stop_once_scope", "This clean only")}</small></span>
        <small id=${id} class="ms-meta">${enabled
          ? value === 0 ? t("v4_smart_stop_always", "When you tap Stop, Matic always finishes this room before docking.")
            : t("v4_smart_stop_room_threshold", "When you tap Stop")
          : t("v4_smart_stop_room_off", "When you tap Stop, Matic docks right away.")}</small>
      </span>
      <button type="button" class="ms-switch" role="switch" aria-label=${label}
        aria-checked=${String(enabled)} aria-disabled=${held ? "true" : nothing}
        aria-describedby=${["stop-scope", id, enabled && value > 0 && id + "-detail", held].filter(Boolean).join(" ")}
        @click=${() => { if (!held) patch({ smartStop: !enabled }); }}></button>
    </label>
    ${enabled ? html`<div class="stop-adjust">
      ${step(-1, t("v4_stepper_decrease", "Decrease {label}", { label: threshold }))}
      <input class="ms-range" type="range" min="0" max="100" step="1" .value=${String(value)}
        aria-label=${threshold} aria-valuetext=${percent + "%"} aria-disabled=${held ? "true" : nothing}
        aria-describedby=${[id, value > 0 && id + "-detail", held].filter(Boolean).join(" ")}
        @input=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          if (held) input.value = String(value);
          else change(input.valueAsNumber);
        }}>
      ${step(1, t("v4_stepper_increase", "Increase {label}", { label: threshold }))}
    </div>
    ${value ? html`<div id=${id + "-detail"} class="stop-outcomes ms-meta">
      <span class="ms-num">${t("v4_stop_below", "Under {percent}% done", { percent })}</span>
      <span>${t("v4_stop_dock_now", "Dock right away")}</span>
      <span class="ms-num">${value === 100 ? t("v4_stop_complete", "{percent}% done", { percent }) : t("v4_stop_at", "{percent}% or more", { percent })}</span>
      <span>${t("v4_stop_finish_first", "Finish the room, then dock")}</span>
      <span class="stop-unknown">${t("v4_smart_stop_room_on", "If progress is unknown, Matic finishes the room.")}</span>
    </div>` : nothing}` : nothing}
  </div>`;
};
