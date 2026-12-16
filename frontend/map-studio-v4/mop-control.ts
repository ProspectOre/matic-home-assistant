import { html, nothing } from "lit";
import type { WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { WORKSPACE_ACTION_EVENT } from "./map-canvas";
import { canChangeRobotSetting, hasStoppableWork } from "./state";
import { settingValue } from "./robot-setting-values";

/** The live switch applies to every mop run on the selected robot. */
export const mopControl = (t: Translate, state: WorkspaceState) => {
  const setting = settingValue(state, "deep_mop");
  const unavailable = setting?.value == null;
  const pending = state.pendingAction === "setting:deep_mop";
  const disabled = !canChangeRobotSetting(state);
  const label = "deep-mop";
  return html`<label class="ms-row ms-switch-row">
    <span class="ms-row__body">
      <span id=${label}>${t("v4_deep_mop", "Double-pass mopping")}</span>
      <small class="ms-meta" id=${`${label}-scope`}>${pending
        ? t("v4_saving", "Saving…")
        : unavailable || !state.host.connected || !state.host.robotConnected || !state.host.administrator
          ? t("v4_setting_unavailable", "Unavailable")
          : state.managedLock || hasStoppableWork(state) ? t("v4_setting_busy", "Available when cleaning stops")
          : t("v4_deep_mop_scope", "Mop each area twice on every run.")}</small>
    </span>
    ${unavailable ? nothing : html`<button class="ms-switch" type="button" role="switch"
      aria-labelledby=${label} aria-describedby=${`${label}-scope`}
      aria-checked=${String(setting?.value === true)} aria-disabled=${String(disabled)}
      aria-busy=${pending ? "true" : nothing}
      @click=${(event: Event) => {
        if (!disabled) event.currentTarget?.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
          detail: { id: "set-robot-setting", setting: "deep_mop", value: !setting?.value }, bubbles: true, composed: true,
        }));
      }}></button>`}
  </label>`;
};
