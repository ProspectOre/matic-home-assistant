import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import type { WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { tiptoeHours } from "./room-smart-stop";
import { formatClock, tiptoeState } from "./robot-setting-values";
import { sendSetting, settingSwitch } from "./setting-switch";
import { canChangeRobotSetting } from "./state";

/**
 * Tiptoe as the Matic app shows it: on or off, and the daily quiet hours in
 * the robot's own time. Writes go through the Tiptoe switch and time entities;
 * Home Assistant refuses them while it restores hours a plan room borrowed.
 */
export const tiptoeControl = (t: Translate, state: WorkspaceState, language?: string) => {
  const tiptoe = tiptoeState(state);
  if (!tiptoe) return nothing;
  const pending = state.pendingAction;
  const disabled = tiptoe.enabled === null || tiptoe.restoring || !state.host.robotConnected || !canChangeRobotSetting(state);
  const end = tiptoe.end?.value;
  const hours = tiptoeHours(t, state, language);
  const time = (key: "tiptoe_start" | "tiptoe_end", label: string) => {
    const setting = key === "tiptoe_start" ? tiptoe.start : tiptoe.end;
    if (!setting) return nothing;
    const reported = setting.value ?? "";
    const saving = pending === `setting:${key}`;
    // Committed on blur, so typing hours then minutes sends one change. Away
    // from the field, it shows the reported time again, so a refused,
    // unconfirmed or abandoned change does not stay in it to be sent later.
    const shown = ref((input?: Element) => {
      if (input instanceof HTMLInputElement && !saving && !input.matches(":focus")) input.value = reported;
    });
    return html`<label class="ms-field">${label}
      <input type="time" name=${key} ${shown} required
        ?disabled=${disabled || setting.value === null} aria-describedby="tiptoe-hours"
        aria-busy=${saving ? "true" : nothing}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur(); }}
        @blur=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          if (!disabled && /^\d\d:\d\d$/u.test(input.value) && input.value !== setting.value) sendSetting(input, key, input.value);
          else input.value = reported;
        }}>
    </label>`;
  };
  const savingTime = pending === "setting:tiptoe_start" || pending === "setting:tiptoe_end";
  return html`<div class="ms-group settings-group tiptoe">
    ${settingSwitch(t, state, {
      key: "tiptoe",
      label: t("v4_tiptoe", "Tiptoe"),
      held: tiptoe.restoring ? t("v4_tiptoe_restoring", "Waiting for Home Assistant to restore Tiptoe.") : null,
      scope: tiptoe.active && end ? t("v4_tiptoe_active", "Quiet now, until {time}", { time: formatClock(end, language) })
        : tiptoe.enabled ? t("v4_tiptoe_on", "The robot moves more quietly during quiet hours.")
        : t("v4_tiptoe_off", "The robot cleans at normal volume at any hour."),
    })}
    ${tiptoe.start || tiptoe.end ? html`<div class="tiptoe-times">
      ${time("tiptoe_start", t("v4_tiptoe_start", "Quiet from"))}
      ${time("tiptoe_end", t("v4_tiptoe_end", "Quiet until"))}
      <small class="ms-meta" id="tiptoe-hours">${savingTime ? t("v4_saving", "Saving…") : hours ?? nothing}</small>
    </div>` : nothing}
    ${tiptoe.restoring ? html`<p class="notice" data-tone="warning" role="status">${t("v4_tiptoe_restore_notice",
      "Home Assistant couldn’t restore Tiptoe after a plan room and keeps trying. If this stays, check Tiptoe in the Matic app.")}</p>` : nothing}
  </div>`;
};
