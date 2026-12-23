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
  readonly key: "deep_mop" | "pet_waste_avoidance" | "child_lock" | "tiptoe";
  readonly label: string;
  /** What the setting does, shown while it can be changed. */
  readonly scope?: string;
  /** A state that takes the place of `scope` and holds the switch, such as a restore under way. */
  readonly held?: string | null;
}

/** Why a robot setting can't be changed: what is missing and what brings it back. */
export const settingUnavailable = (t: Translate, state: WorkspaceState): string => !state.host.connected
  ? t("v4_setting_needs_home_assistant", "Can't change this until Home Assistant reconnects.")
  : !state.host.robotConnected ? t("v4_setting_needs_robot", "Can't change this until the robot is online.")
    : t("v4_setting_waiting", "Waiting for the robot to report this setting.");

/** A setting's value, whether it can change now, and the one line under its name. */
export const settingRow = (t: Translate, state: WorkspaceState, key: RobotSettingKey, scope?: string, held: string | null = null) => {
  const setting = settingValue(state, key);
  const unknown = setting?.value == null;
  const pending = state.pendingAction === `setting:${key}`;
  const offline = unknown || !state.host.connected || !state.host.robotConnected || !state.host.administrator;
  const disabled = offline || !!held || !canChangeRobotSetting(state);
  // A held state explains an unknown value too: a restore under way leaves the switch unknown.
  const detail = pending ? t("v4_saving", "Saving…")
    : held ?? (offline ? settingUnavailable(t, state)
      : state.managedLock || hasStoppableWork(state) ? t("v4_setting_busy", "Available when cleaning stops") : scope);
  return { setting, unknown, pending, disabled, detail };
};

/** A robot-wide switch: it applies to every run of the selected robot, whatever the map shows. */
export const settingSwitch = (t: Translate, state: WorkspaceState, { key, label, scope, held }: SwitchRow) => {
  const { setting, unknown, pending, disabled, detail } = settingRow(t, state, key, scope, held);
  const id = key.replaceAll("_", "-");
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
