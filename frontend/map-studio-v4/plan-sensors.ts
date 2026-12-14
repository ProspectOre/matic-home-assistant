import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { icon, iconChevronDown } from "./icons";
import type { PlanDraft } from "./contracts";
import type { PlansCatalog } from "./backend-contracts";
import { formatNumber, type Translate } from "./plan-copy";

export function sensorRows(
  draft: PlanDraft, choices: PlansCatalog["occupancyChoices"], nameOf: (id: string) => string,
  t: Translate, locale: string, held: boolean, update: (sensors: PlanDraft["occupancySensors"]) => void,
) {
  if (!draft.occupancyAware || !draft.rooms.length) return nothing;
  const none = t("v4_sensor_none", "No sensor");
  const unavailable = t("v4_sensor_unavailable", "Unavailable");
  const automatic = t("v4_sensor_auto", "Automatic");
  const sensors = choices ?? [];
  const counts = new Map<string, number>();
  for (const sensor of sensors) counts.set(sensor.name, (counts.get(sensor.name) ?? 0) + 1);
  const names = new Map(sensors.map(sensor => [sensor.entityId,
    (counts.get(sensor.name)! > 1 ? sensor.name + " (" + sensor.entityId + ")" : sensor.name)
    + (sensor.available ? "" : " · " + unavailable)]));
  return html`<div class="sensor-rooms">
    ${repeat(draft.rooms, room => room.roomId, ({ roomId }) => {
      const room = nameOf(roomId);
      const selected = Object.hasOwn(draft.occupancySensors, roomId) ? draft.occupancySensors[roomId] : undefined;
      const local = sensors.filter(sensor => sensor.roomIds.includes(roomId));
      const count = !choices ? unavailable : !local.length ? none
        : !local.some(sensor => sensor.available) ? unavailable
        : local.length === 1 ? t("v4_sensor_one", "1 sensor")
          : t("v4_sensor_count", "{count} sensors", { count: formatNumber(locale, local.length) });
      const missing = selected && !names.has(selected);
      const change = (event: Event) => {
        if (held) return;
        const value = (event.currentTarget as HTMLSelectElement).value;
        const next = { ...draft.occupancySensors, [roomId]: value };
        if (!value) delete next[roomId];
        update(next);
      };
      return html`<details name="plan-sensors">
        <summary><bdi>${room}</bdi><small>${selected ? names.get(selected) ?? selected : count}</small>${icon(iconChevronDown)}</summary>
        ${sensors.length || selected ? html`
          <select class="ms-select" aria-label=${t("v4_sensor_for", "Sensor for {room}", { room })} ?disabled=${held} @change=${change}>
            <option value="" .selected=${!selected}>${automatic}</option>
            ${missing ? html`<option value=${selected} .selected=${true}>${selected}</option>` : nothing}
            ${sensors.map(sensor => html`<option value=${sensor.entityId} .selected=${selected === sensor.entityId}>${names.get(sensor.entityId)}</option>`)}
          </select>` : nothing}
        ${missing ? html`<p class="ms-meta">${t("v4_sensor_unlisted", "This saved sensor isn’t in the list. Choose Automatic to use the room’s sensors.")}</p>`
          : selected ? html`<p class="ms-meta">${t("v4_sensor_override", "Only this sensor is used for this plan.")}</p>`
          : local.length ? html`<ul>${local.map(sensor => html`<li class="ms-meta">${names.get(sensor.entityId)}</li>`)}</ul>`
          : html`<p class="ms-meta">${choices
            ? t("v4_sensor_setup", "Assign an occupancy or presence sensor to this room’s Home Assistant area.")
            : t("v4_sensor_unknown", "Home Assistant didn’t provide a sensor list.")}</p>`}
      </details>`;
    })}
  </div>`;
}
