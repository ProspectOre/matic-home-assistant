import { icon } from "./icons";
import { iconReorder } from "./workflow-icons";
import { dragListRow } from "./list-drag";
import { html, nothing } from "lit";
import { formatNumber, type Translate } from "./plan-copy";

export const moveAnnouncement = (t: Translate, name: string, area: boolean) => (position: string) => area
  ? t("v4_area_moved", "{area} moved to position {position}", { area: name, position })
  : t("v4_room_moved", "{room} moved to position {position}", { room: name, position });

/** A step's place in the run: its number, and the picker behind it when there is another place to go. */
export const orderPosition = (t: Translate, locale: string, step: {
  readonly id: string; readonly name: string; readonly position: number; readonly last: number;
  readonly held: string | null; readonly move: (delta: number) => void;
}) => {
  const { id, name, position, last, held, move } = step;
  const number = (index: number) => formatNumber(locale, index + 1);
  const chip = html`<span class="ms-chip ms-num" aria-hidden="true">${number(position)}</span>`;
  if (!last) return chip;
  return html`<label class="order-number">${chip}<select class="ms-select ms-num" data-move=${id} aria-disabled=${held ? "true" : nothing}
    aria-label=${t("v4_plan_position_named", "Position for {name}", { name })} aria-describedby=${held ?? nothing}
    @change=${(event: Event) => {
      const select = event.currentTarget as HTMLSelectElement;
      const delta = select.selectedIndex - position;
      select.selectedIndex = position;
      if (delta && !held) move(delta);
    }}>
    ${Array.from({ length: last + 1 }, (_, index) => html`<option value=${index + 1} .selected=${index === position}>${number(index)}</option>`)}
  </select></label>`;
};

/** The handle that drags a step to another place; its number does the same without a drag. */
export const orderGrip = (held: boolean, move: (delta: number) => void) => html`<span class="order-grip" aria-hidden="true"
  @pointerdown=${(event: PointerEvent) => { if (!held) dragListRow(event, ".order-step", move); }}>${icon(iconReorder)}</span>`;
