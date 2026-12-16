import { html, nothing } from "lit";
import type { RobotSettingKey, WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { WORKSPACE_ACTION_EVENT } from "./map-canvas";
import { formatClock } from "./localize";
import { tiptoeHours } from "./room-smart-stop";
import { tiptoeState } from "./robot-setting-values";
import { canChangeRobotSetting, hasStoppableWork } from "./state";

const send = (target: EventTarget | null, setting: RobotSettingKey, value: boolean | string): void => {
  target?.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
    detail: { id: "set-robot-setting", setting, value }, bubbles: true, composed: true,
  }));
};

/**
 * Tiptoe as the Matic app shows it: on or off, and the daily quiet hours in
 * the robot's own time. Writes go through the Tiptoe switch and time entities;
 * Home Assistant refuses them while it restores hours a plan room borrowed.
 */
export const tiptoeControl = (t: Translate, state: WorkspaceState, language?: string) => {
  const tiptoe = tiptoeState(state);
  if (!tiptoe) return nothing;
  const pending = state.pendingAction;
  const offline = tiptoe.enabled === null || !state.host.connected || !state.host.robotConnected || !state.host.administrator;
  const disabled = offline || tiptoe.restoring || !canChangeRobotSetting(state);
  const end = tiptoe.end?.value;
  const detail = pending === "setting:tiptoe" ? t("v4_saving", "Saving…")
    : offline ? t("v4_setting_unavailable", "Unavailable")
    : tiptoe.restoring ? t("v4_tiptoe_restoring", "Waiting for Home Assistant to restore Tiptoe.")
    : state.managedLock || hasStoppableWork(state) ? t("v4_setting_busy", "Available when cleaning stops")
    : tiptoe.active && end ? t("v4_tiptoe_active", "Quiet now, until {time}", { time: formatClock(end, language) })
    : tiptoe.enabled ? t("v4_tiptoe_on", "The robot moves more quietly during quiet hours.")
    : t("v4_tiptoe_off", "The robot cleans at normal volume at any hour.");
  const hours = tiptoeHours(t, state, language);
  const time = (key: "tiptoe_start" | "tiptoe_end", label: string) => {
    const setting = key === "tiptoe_start" ? tiptoe.start : tiptoe.end;
    if (!setting) return nothing;
    // Committed on blur, so typing hours then minutes sends one change.
    return html`<label class="ms-field">${label}
      <input type="time" name=${key} .value=${setting.value ?? ""} required
        ?disabled=${disabled || setting.value === null} aria-describedby="tiptoe-hours"
        aria-busy=${pending === `setting:${key}` ? "true" : nothing}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur(); }}
        @blur=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          if (!disabled && /^\d\d:\d\d$/u.test(input.value) && input.value !== setting.value) send(input, key, input.value);
        }}>
    </label>`;
  };
  const savingTime = pending === "setting:tiptoe_start" || pending === "setting:tiptoe_end";
  return html`<div class="ms-group settings-group tiptoe">
    <label class="ms-row ms-switch-row">
      <span class="ms-row__body">
        <span id="tiptoe">${t("v4_tiptoe", "Tiptoe")}</span>
        <small class="ms-meta" id="tiptoe-scope">${detail}</small>
      </span>
      ${tiptoe.enabled === null ? nothing : html`<button class="ms-switch" type="button" role="switch"
        aria-labelledby="tiptoe" aria-describedby="tiptoe-scope"
        aria-checked=${String(tiptoe.enabled)} aria-disabled=${String(disabled)}
        aria-busy=${pending === "setting:tiptoe" ? "true" : nothing}
        @click=${(event: Event) => { if (!disabled) send(event.currentTarget, "tiptoe", !tiptoe.enabled); }}></button>`}
    </label>
    <div class="tiptoe-times">
      ${time("tiptoe_start", t("v4_tiptoe_start", "Quiet from"))}
      ${time("tiptoe_end", t("v4_tiptoe_end", "Quiet until"))}
      <small class="ms-meta" id="tiptoe-hours">${savingTime ? t("v4_saving", "Saving…") : hours ?? nothing}</small>
    </div>
    ${tiptoe.restoring ? html`<p class="notice" data-tone="warning" role="status">${t("v4_tiptoe_restore_notice",
      "Home Assistant couldn’t restore Tiptoe after a plan room and keeps trying. If this stays, check Tiptoe in the Matic app.")}</p>` : nothing}
  </div>`;
};
