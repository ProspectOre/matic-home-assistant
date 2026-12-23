import { html, nothing } from "lit";
import type { WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { sendSetting, settingRow } from "./setting-switch";

/** The multipliers the water flow number takes: 0.5× to 1.5× in steps of 0.1, as in the Matic app. */
const FACTORS = Array.from({ length: 11 }, (_, index) => String((index + 5) / 10));

/**
 * The robot's water flow for mopping, as the multiplier its number entity
 * reports. Every step costs a write the robot has to confirm, so it is one
 * choice from a list rather than a slider or steppers.
 */
export const waterFlowSetting = (t: Translate, state: WorkspaceState) => {
  const label = t("v4_water_flow", "Mopping water flow");
  const { setting, unknown, pending, disabled, detail } = settingRow(t, state, "water_flow", t("v4_water_flow_scope", "How much water the robot uses when it mops."));
  const format = new Intl.NumberFormat(state.locale, { minimumFractionDigits: 1 });
  return html`<label class="ms-row ms-switch-row">
    <span class="ms-row__body">
      <span id="water-flow">${label}</span>
      <small class="ms-meta" id="water-flow-scope">${detail}</small>
    </span>
    ${unknown ? nothing : html`<select class="ms-select water-flow" aria-labelledby="water-flow" aria-describedby="water-flow-scope"
      .value=${setting?.value} aria-disabled=${disabled ? "true" : nothing} aria-busy=${pending ? "true" : nothing}
      @change=${(event: Event) => {
        const select = event.currentTarget as HTMLSelectElement;
        const factor = select.value;
        // The entity confirms the change; until then the field shows what it reports.
        select.value = String(setting?.value);
        if (!disabled) sendSetting(select, "water_flow", factor);
      }}>${FACTORS.map((factor) => html`<option value=${factor} ?selected=${factor === setting?.value}>${format.format(Number(factor))}×</option>`)}</select>`}
  </label>`;
};
