import { html, nothing } from "lit";
import type { RobotSettingKey, WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { WORKSPACE_ACTION_EVENT } from "./map-canvas";
import { canChangeRobotSetting, hasStoppableWork } from "./state";
import { settingValue } from "./robot-setting-values";

/** Ask for one robot setting change; effects.ts writes it through the setting's entity. */
export const sendSetting = (target: EventTarget | null, setting: RobotSettingKey, value: boolean | string): void => {
  target?.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
    detail: { id: "set-robot-setting", setting, value }, bubbles: true, composed: true,
  }));
};

interface SwitchRow {
  readonly key: "deep_mop" | "child_lock" | "tiptoe";
  readonly label: string;
  /** What the setting does, shown while it can be changed. */
  readonly scope?: string;
  /** A state that takes the place of `scope` and holds the switch, such as a restore under way. */
  readonly held?: string | null;
}

/** A robot-wide switch: it applies to every run of the selected robot, whatever the map shows. */
export const settingSwitch = (t: Translate, state: WorkspaceState, { key, label, scope, held = null }: SwitchRow) => {
  const setting = settingValue(state, key);
  const unknown = setting?.value == null;
  const pending = state.pendingAction === `setting:${key}`;
  const offline = unknown || !state.host.connected || !state.host.robotConnected || !state.host.administrator;
  const disabled = offline || !!held || !canChangeRobotSetting(state);
  const id = key.replaceAll("_", "-");
  // A held state explains an unknown value too: a restore under way leaves the switch unknown.
  const detail = pending ? t("v4_saving", "Saving…")
    : held ?? (offline ? t("v4_setting_unavailable", "Unavailable")
      : state.managedLock || hasStoppableWork(state) ? t("v4_setting_busy", "Available when cleaning stops") : scope);
  return html`<label class="ms-row ms-switch-row">
    <span class="ms-row__body">
      <span id=${id}>${label}</span>
      ${detail ? html`<small class="ms-meta" id=${`${id}-scope`}>${detail}</small>` : nothing}
    </span>
    ${unknown ? nothing : html`<button class="ms-switch" type="button" role="switch"
      aria-labelledby=${id} aria-describedby=${detail ? `${id}-scope` : nothing}
      aria-checked=${String(setting?.value === true)} aria-disabled=${String(disabled)}
      aria-busy=${pending ? "true" : nothing}
      @click=${(event: Event) => { if (!disabled) sendSetting(event.currentTarget, key, setting?.value !== true); }}></button>`}
  </label>`;
};
