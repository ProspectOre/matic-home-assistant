import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import type { WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { tiptoeHours } from "./room-smart-stop";
import { formatClock, tiptoeState } from "./robot-setting-values";
import { sendSetting, settingSwitch } from "./setting-switch";
import { canChangeRobotSetting } from "./state";
import { messageText } from "./message-text";

/**
 * Tiptoe as the Matic app shows it: on or off, and the daily quiet hours in
 * the robot's own time. Writes go through the Tiptoe switch and time entities;
 * Home Assistant refuses them while it restores hours a plan room borrowed.
 */
// A time entered while the other one saves waits here, still shown, and is
// sent once that write settles. Writes go one at a time.
const queued = new WeakMap<HTMLInputElement, string>();
// The value a time field had when it took focus: blur sends only a change the
// person made, never a reported time that moved underneath the field.
const focused = new WeakMap<HTMLInputElement, string>();

export const tiptoeControl = (t: Translate, state: WorkspaceState, language?: string) => {
  const tiptoe = tiptoeState(state);
  if (!tiptoe) return nothing;
  const restoreNotice = tiptoe.restoring ? html`<p class="notice" data-tone="warning" role="status">${messageText(t("v4_tiptoe_restore_notice",
    "Home Assistant couldn't restore Tiptoe after a plan room and keeps trying. If this stays, check Tiptoe in the Matic app."))}</p>` : nothing;
  // The switch and times belong to the active room until its override clears.
  if (tiptoe.borrowed) return html`<div class="ms-group settings-group tiptoe">
    <div class="ms-row"><span class="ms-row__body">
      <span>${t("v4_tiptoe", "Tiptoe")}</span>
      <small class="ms-meta" role="status">${t("v4_tiptoe_borrowed", "This room is using temporary quiet hours.")}</small>
    </span></div>
    ${restoreNotice}
  </div>`;
  const pending = state.pendingAction;
  const blocked = tiptoe.enabled === null || tiptoe.restoring || !state.host.robotConnected;
  const disabled = blocked || !canChangeRobotSetting(state);
  const end = tiptoe.end?.value;
  const hours = tiptoeHours(t, state, language);
  const savingTime = pending === "setting:tiptoe_start" || pending === "setting:tiptoe_end";
  const time = (key: "tiptoe_start" | "tiptoe_end", label: string) => {
    const setting = key === "tiptoe_start" ? tiptoe.start : tiptoe.end;
    if (!setting) return nothing;
    const reported = setting.value ?? "";
    const saving = pending === `setting:${key}`;
    const waiting = savingTime && !saving;
    const held = (waiting ? blocked : disabled) || setting.value === null;
    // Committed on blur, so typing hours then minutes sends one change. Away
    // from the field, it shows the reported time again, so a refused,
    // unconfirmed or abandoned change does not stay in it to be sent later.
    const shown = ref((input?: Element) => {
      if (!(input instanceof HTMLInputElement) || saving || input.matches(":focus")) return;
      const next = queued.get(input);
      if (next !== undefined && waiting && !held) return;
      queued.delete(input);
      // A write that failed leaves its error up; the time queued behind it is
      // dropped rather than sent over that notice, and the field shows the
      // reported time.
      if (next !== undefined && !disabled && next !== setting.value && state.notice?.tone !== "error") {
        queueMicrotask(() => sendSetting(input, key, next));
        return;
      }
      input.value = reported;
    });
    return html`<label class="ms-field">${label}
      <input type="time" name=${key} ${shown} required
        ?disabled=${held} aria-describedby="tiptoe-hours"
        aria-busy=${saving ? "true" : nothing}
        @focus=${(event: Event) => { const input = event.currentTarget as HTMLInputElement; focused.set(input, input.value); }}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur(); }}
        @blur=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          const changed = input.value !== focused.get(input);
          focused.delete(input);
          // Tabbing through a time that is queued keeps it queued while the
          // write before it saves, and sends it once that write has settled.
          const value = changed || queued.has(input) ? input.value : null;
          if (!held && value !== null && /^\d\d:\d\d$/u.test(value) && value !== setting.value) {
            if (waiting) queued.set(input, value);
            else {
              queued.delete(input);
              sendSetting(input, key, value);
            }
          } else {
            queued.delete(input);
            input.value = reported;
          }
        }}>
    </label>`;
  };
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
    ${restoreNotice}
  </div>`;
};
