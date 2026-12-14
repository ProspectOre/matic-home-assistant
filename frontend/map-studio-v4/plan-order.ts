import { icon } from "./icons";
import { iconReorder } from "./workflow-icons";
import { dragListRow } from "./list-drag";
import { html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { Translate } from "./plan-copy";

export const moveAnnouncement = (t: Translate, name: string, area: boolean) => (position: string) => area
  ? t("v4_area_moved", "{area} moved to position {position}", { area: name, position })
  : t("v4_room_moved", "{room} moved to position {position}", { room: name, position });

export function orderPicker(
  rows: readonly { key: string; name: string; area: boolean }[], t: Translate, locale: string, held: boolean,
  move: (index: number, delta: number, announce: (position: string) => string, id: string) => void,
) {
  const formatter = new Intl.NumberFormat(locale);
  const numbers = rows.map((_, index) => formatter.format(index + 1));
  return html`<ol class="order-list">
    ${repeat(rows, row => row.key, ({ key, name, area }, index) => {
      const id = `${key}:position`;
      const commit = (delta: number) => move(index, delta, moveAnnouncement(t, name, area), id);
      return html`<li class="order-step"><label>
        <span class="ms-meta ms-num" aria-hidden="true">${numbers[index]}</span>
        <bdi>${name}</bdi>
        <select class="ms-select ms-num" data-move=${id} ?disabled=${held}
          aria-label=${t("v4_plan_position_named", "Position for {name}", { name })}
          @change=${(event: Event) => {
            const select = event.currentTarget as HTMLSelectElement;
            const delta = select.selectedIndex - index;
            select.selectedIndex = index;
            if (delta) commit(delta);
          }}>
          ${numbers.map((number, i) => html`<option value=${i + 1} .selected=${i === index}>${number}</option>`)}
        </select>
      </label>
      <span class="order-grip" aria-hidden="true" @pointerdown=${(event: PointerEvent) => {
        if (!held) dragListRow(event, ".order-step", commit);
      }}>${icon(iconReorder)}</span></li>`;
    })}
  </ol>`;
}
