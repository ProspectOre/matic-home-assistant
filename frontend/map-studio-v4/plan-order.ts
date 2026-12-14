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
      return html`<li><label>
        <select class="ms-select ms-num" data-move=${id} ?disabled=${held}
          aria-label=${t("v4_plan_position_named", "Position for {name}", { name })}
          @change=${(event: Event) => {
            const select = event.currentTarget as HTMLSelectElement;
            const delta = select.selectedIndex - index;
            select.selectedIndex = index;
            if (delta) move(index, delta, moveAnnouncement(t, name, area), id);
          }}>
          ${numbers.map((number, i) => html`<option value=${i + 1} .selected=${i === index}>${number}</option>`)}
        </select>
        <bdi>${name}</bdi>
      </label></li>`;
    })}
  </ol>`;
}
