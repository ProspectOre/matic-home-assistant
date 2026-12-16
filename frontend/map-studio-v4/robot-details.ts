import { html, nothing } from "lit";
import type { WorkspaceState } from "./contracts";
import type { Translate } from "./plan-copy";
import { icon, iconChevronRight, iconNoticeWarning } from "./icons";
import { settingSwitch } from "./setting-switch";
import { robotName } from "./shell-presentation";

// The Firmware check status sensor's states, in the words its entity uses.
const firmwareCheck = (t: Translate, status: string | undefined): string | null => {
  switch (status) {
    case "pending": return t("v4_firmware_check_pending", "Checking");
    case "baseline": return t("v4_firmware_check_baseline", "Checks recorded for comparison");
    case "compatible": return t("v4_firmware_check_compatible", "Compatible");
    case "regression": return t("v4_firmware_check_regression", "Some robot reads are failing");
    case "current": return t("v4_firmware_check_current", "Up to date");
    default: return null;
  }
};

/** Home Assistant's more-info dialog for an entity, as its own cards open it. */
const moreInfo = (target: EventTarget | null, entityId: string): void => {
  target?.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
};

const row = (title: unknown, detail: string, entityId: string) => html`<button class="ms-row" type="button"
  @click=${(event: Event) => moreInfo(event.currentTarget, entityId)}>
  <span class="ms-row__body"><strong>${title}</strong><small class="ms-meta">${detail}</small></span>
  <span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>
</button>`;

/**
 * The rest of what Home Assistant has for the robot: Child lock, the bag,
 * its name and firmware, and the Matic app schedules calendar. Nothing here
 * sends a new kind of command; Child lock writes through its switch.
 */
export const robotDetails = (t: Translate, state: WorkspaceState) => {
  const { firmware, firmware_check: check, schedules } = state.robotDetails;
  const alert = state.robotAlert;
  const installed = firmware?.[1].attributes?.installed_version;
  const about = [
    typeof installed === "string" && installed ? t("v4_firmware_version", "Firmware {version}", { version: installed }) : null,
    firmwareCheck(t, check?.[1].state),
  ].filter(Boolean).join(" · ");
  return html`<div class="ms-group settings-group">
    ${state.robotSettings.child_lock ? settingSwitch(t, state, { key: "child_lock", label: t("v4_child_lock", "Child lock") }) : nothing}
    <div class="ms-row" role="group" aria-labelledby="bag">
      <span class="ms-row__body"><strong id="bag">${t("v4_bag", "Bag")}</strong>
        ${alert === "bag_full"
          ? html`<small class="ms-meta">${t("v4_bag_full", "Bag is full")}</small><small class="ms-meta">${t("v4_bag_replace", "Replace the bag and close the lid.")}</small>`
          : alert === "bag_missing"
            ? html`<small class="ms-meta">${t("v4_bag_missing", "Bag not detected")}</small><small class="ms-meta">${t("v4_bag_insert", "Insert the bag fully and close the lid.")}</small>`
            : html`<small class="ms-meta">${t("v4_bag_ok", "The robot reports no bag problem.")}</small>`}
      </span>
      ${alert ? html`<span class="ms-row__trail warning">${icon(iconNoticeWarning)}</span>` : nothing}
    </div>
    ${schedules ? row(t("v4_matic_app_schedules", "Matic app schedules"), t("v4_matic_app_schedules_detail", "See the schedules the robot keeps itself."), schedules[0]) : nothing}
    ${firmware ? row(html`<bdi>${robotName(state) ?? t("v4_robot", "Robot")}</bdi>`, about || t("v4_firmware", "Firmware"), firmware[0]) : nothing}
  </div>`;
};
