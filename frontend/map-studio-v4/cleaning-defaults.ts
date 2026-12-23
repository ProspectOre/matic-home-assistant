import { html, nothing } from "lit";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { coverageHint } from "./coverage-hint";
import { COVERAGES, MODES, coverageLabel, modeLabel } from "./cleaning-labels";
import type { Translate } from "./plan-copy";
import { settingValue, type CleaningDefaultKey } from "./robot-setting-values";
import { sendSetting, settingUnavailable } from "./setting-switch";
import { canChangeRobotSetting, hasStoppableWork } from "./state";

/** The cleaning mode and vacuum coverage every new plan room and one-time clean starts with, set through their select entities. */
export const cleaningDefaults = (t: Translate, state: WorkspaceState) => {
  const mode = settingValue(state, "cleaning_mode");
  const coverage = settingValue(state, "coverage_setting");
  if (!mode || !coverage) return nothing;
  const known = mode.value !== null && coverage.value !== null;
  const online = known && state.host.connected && state.host.robotConnected;
  const saving = state.pendingAction === "setting:cleaning_mode" || state.pendingAction === "setting:coverage_setting";
  const disabled = !online || !canChangeRobotSetting(state);
  const detail = saving ? t("v4_saving", "Saving…")
    : !online ? settingUnavailable(t, state)
      : state.managedLock || hasStoppableWork(state) ? t("v4_setting_busy", "Available when cleaning stops")
        : t("v4_cleaning_defaults_detail", "New plan rooms and one-time cleans start with these.");
  const field = <T extends string>(key: CleaningDefaultKey, label: string, name: string, value: T, options: readonly T[], text: (option: T) => string) =>
    html`<label class="ms-field">${label}
      <select class="ms-select" aria-label=${name} .value=${value} aria-disabled=${disabled ? "true" : nothing} aria-describedby="defaults-detail"
        @change=${(event: Event) => {
          const select = event.currentTarget as HTMLSelectElement;
          const option = select.value;
          // The entity confirms the change; until then the field shows what it reports.
          select.value = value;
          if (!disabled) sendSetting(select, key, option);
        }}>${options.map((option) => html`<option value=${option} ?selected=${option === value}>${text(option)}</option>`)}</select>
    </label>`;
  const chosen = { mode: mode.value as CleaningMode, coverage: coverage.value as CoverageSetting };
  return html`<div class="ms-group settings-group"><div class="defaults">
    <div class="ms-row__body"><span>${t("v4_cleaning_defaults", "Cleaning defaults")}</span>
      <small class="ms-meta" id="defaults-detail" role="status">${detail}</small></div>
    ${known ? html`<div class="defaults-fields">
      ${field("cleaning_mode", t("v4_cleaning_system", "Cleaning mode"), t("v4_default_cleaning_mode", "Default cleaning mode"), chosen.mode, MODES, (option) => modeLabel(t, option))}
      ${chosen.mode === "mop" ? nothing
        : field("coverage_setting", t("vacuum_coverage", "Vacuum coverage"), t("v4_default_coverage", "Default vacuum coverage"), chosen.coverage, COVERAGES, (option) => coverageLabel(t, option))}
    </div>${coverageHint(t, chosen.mode, chosen.coverage)}` : nothing}
  </div></div>`;
};
