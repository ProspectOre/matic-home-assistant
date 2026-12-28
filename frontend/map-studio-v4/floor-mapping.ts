import { css, html, nothing, type TemplateResult } from "lit";
import type { WorkspaceState } from "./contracts";
import { mappingOffer } from "./home-retry";
import { icon, iconChevronDown } from "./icons";
import { iconChevronUp } from "./workflow-icons";
import { WORKSPACE_ACTION_EVENT } from "./map-canvas";
import type { Translate } from "./plan-copy";
import { canStartMotion } from "./state";

const act = (id: string, event: Event): void => {
  event.currentTarget?.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, { detail: { id }, bubbles: true, composed: true }));
};

/** Robot settings' map work: a new floor to map, and dividing the current one into rooms again. */
export const floorMapping = (t: Translate, state: WorkspaceState, open: boolean, toggle: (event: Event) => void): TemplateResult => {
  const offer = mappingOffer(state, t, act);
  const sending = state.pendingAction === "label-rooms";
  const held = sending || !canStartMotion(state);
  return html`<div class="floor-mapping">${offer ?? html`<div class="ms-row"><span class="ms-row__body">
      <span>${t("v4_map_new_floor", "Map a new floor")}</span>
      <small>${t("v4_map_new_floor_detail", "Carry the robot to the new floor. You can then map it from here.")}</small>
    </span></div>`}</div>
    <div>
      <button class="ms-row" type="button" aria-expanded=${String(open)} @click=${toggle}>
        <span class="ms-row__body"><span>${t("v4_label_rooms", "Regenerate room labels")}</span>${open ? nothing
          : html`<small>${t("v4_label_rooms_detail", "Let the robot divide this floor into rooms again.")}</small>`}</span>
        <span class="ms-row__trail">${icon(open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${open ? html`<div class="label-rooms">
        <p id="label-rooms-warning">${t("v4_label_rooms_warning", "This resets the edges and names of this floor's rooms and the schedules in the Matic app. You also need to choose rooms again in your plans. It can't be undone.")}</p>
        <button class="ms-btn ms-btn--danger" type="button" aria-describedby="label-rooms-warning" aria-disabled=${held ? "true" : nothing}
          @click=${(event: Event) => { if (!held) act("label-rooms", event); }}>${sending
            ? t("v4_waiting_robot", "Waiting for the robot") : t("v4_label_rooms", "Regenerate room labels")}</button>
        ${held && !sending ? html`<p class="ms-meta">${t("v4_label_rooms_held", "The robot must be idle, with its live map shown.")}</p>` : nothing}
      </div>` : nothing}
    </div>`;
};

export const floorMappingStyles = css`
.floor-mapping > .map-offer, .label-rooms { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3) var(--ms-space-4); }
/* This row only says how; it opens nothing. */
.floor-mapping > .ms-row:hover { background: inherit; }
.map-offer .notice, .label-rooms p { margin: 0; }
`;
