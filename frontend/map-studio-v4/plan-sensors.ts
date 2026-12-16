import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { icon, iconChevronDown } from "./icons";
import type { PlanDraft } from "./contracts";
import type { PlansCatalog } from "./backend-contracts";
import { formatNumber, shortRoomList, type Translate } from "./plan-copy";

export function sensorRows(
  draft: PlanDraft, choices: PlansCatalog["occupancyChoices"], nameOf: (id: string) => string,
  t: Translate, locale: string, held: boolean, update: (sensors: PlanDraft["occupancySensors"]) => void,
) {
  if (!draft.occupancyAware || !draft.rooms.length) return nothing;
  const none = t("v4_sensor_none", "No sensor");
  const unavailable = t("v4_sensor_unavailable", "Unavailable");
  const automatic = t("v4_sensor_auto", "Automatic");
  const sensors = choices ?? [];
  // Without choices, only rooms with an existing override have anything to edit.
  const rooms = sensors.length ? draft.rooms : draft.rooms.filter(room =>
    Object.hasOwn(draft.occupancySensors, room.roomId) && draft.occupancySensors[room.roomId]);
  if (!rooms.length) return nothing;
  // Qualify sensors by their mapped rooms, including rooms outside this plan.
  const labels = sensors.map(sensor => {
    const rooms = sensor.roomIds.map(nameOf);
    const location = rooms.length > 1 ? shortRoomList(t, locale, rooms) : rooms[0];
    const name = sensor.name.toLowerCase();
    const prefix = location?.toLowerCase();
    const title = location && name !== prefix && !name.startsWith(prefix + " ") ? location + " · " + sensor.name : sensor.name;
    return { sensor, title };
  });
  const counts = new Map<string, number>();
  for (const { title } of labels) counts.set(title, (counts.get(title) ?? 0) + 1);
  const names = new Map(labels.map(({ sensor, title }) => {
    const suffix = (counts.get(title)! > 1 ? " (" + sensor.entityId + ")" : "")
      + (sensor.available ? "" : " · " + unavailable);
    const local = sensor.roomIds.length > 1 ? title : sensor.name;
    return [sensor.entityId, { local: local + suffix, full: title + suffix }];
  }));
  return html`<div class="sensor-rooms">
    ${repeat(rooms, room => room.roomId, ({ roomId }) => {
      const room = nameOf(roomId);
      const noteId = "sensor-note-" + encodeURIComponent(roomId);
      const selected = Object.hasOwn(draft.occupancySensors, roomId) ? draft.occupancySensors[roomId] : undefined;
      const local = sensors.filter(sensor => sensor.roomIds.includes(roomId));
      const available = local.filter(sensor => sensor.available).length;
      const chosen = sensors.find(sensor => sensor.entityId === selected);
      const count = !choices ? unavailable : !local.length ? none
        : !available ? unavailable
        : available < local.length ? t("v4_sensor_partial", "{ready} of {total} available", {
          ready: formatNumber(locale, available), total: formatNumber(locale, local.length),
        })
        : local.length === 1 ? t("v4_sensor_one", "1 sensor")
          : t("v4_sensor_count", "{count} sensors", { count: formatNumber(locale, local.length) });
      const missing = selected && !chosen;
      const inactive = selected ? chosen && !chosen.available : local.length > 0 && !available;
      const outside = selected && !local.some(sensor => sensor.entityId === selected);
      const summary = !selected ? count : !chosen?.available ? unavailable
        : outside ? names.get(selected)?.full : names.get(selected)?.local;
      const change = (event: Event) => {
        if (held) return;
        const value = (event.currentTarget as HTMLSelectElement).value;
        const next = { ...draft.occupancySensors, [roomId]: value };
        if (!value) {
          delete next[roomId];
          // Automatic removes the radio group when this room has no local sensors.
          if (!local.length) {
            const row = (event.currentTarget as HTMLElement).closest("details");
            const target = sensors.length ? row?.querySelector("summary")
              : row?.closest(".plan-occupancy")?.querySelector<HTMLElement>('[role="switch"]');
            target?.focus();
          }
        }
        update(next);
      };
      const label = t("v4_sensor_for", "Sensor for {room}", { room });
      const others = sensors.filter(sensor => !sensor.roomIds.includes(roomId));
      const pickerLabel = local.length || selected
        ? t("v4_sensor_other", "Choose another sensor")
        : t("v4_sensor_choose", "Choose a sensor");
      const option = (value: string, title: string, detail?: string) => html`
        <label class="sensor-choice">
          <input type="radio" name=${"occupancy-" + roomId} value=${value} .checked=${(selected ?? "") === value}
            ?disabled=${held} @change=${change}>
          <span><bdi>${title}</bdi>${detail ? html`<small class="ms-meta">${detail}</small>` : nothing}</span>
        </label>`;
      return html`<details name="plan-sensors">
        <summary><bdi>${room}</bdi><small>${summary}</small>${icon(iconChevronDown)}</summary>
        ${local.length || selected ? html`<div role="radiogroup" aria-label=${label}>
          ${option("", automatic, local.length > 1
            ? t("v4_sensor_any", "Skip if any sensor in this room detects someone.")
            : local.length ? t("v4_sensor_follow", "Use the sensors assigned to this room.") : none)}
          ${local.map(sensor => option(sensor.entityId, names.get(sensor.entityId)!.local))}
          ${outside && selected ? option(selected, names.get(selected)?.full ?? t("v4_sensor_saved", "Saved sensor"),
            chosen?.available ? t("v4_sensor_skip_target", "Skip {room} if this sensor detects someone.", { room }) : undefined) : nothing}
        </div>` : nothing}
        ${missing ? html`<p class="ms-meta">${t("v4_sensor_unlisted", "This saved sensor isn’t listed. Check it in Home Assistant.")}</p>`
          : inactive ? html`<p class="ms-meta" role="status">${t("v4_sensor_inactive", "The robot may clean this room even if someone’s here.")}</p>`
          : selected || local.length ? nothing
          : html`<p class="ms-meta" id=${noteId}>${t("v4_sensor_unassigned", "The robot won’t check for people in this room.")}</p>`}
        ${others.length ? html`<label class="sensor-other">
          <span>${pickerLabel}</span>${icon(iconChevronDown)}
          <select class="ms-select" aria-label=${label}
            aria-describedby=${!local.length && !selected ? noteId : nothing}
            ?disabled=${held} @change=${(event: Event) => {
          change(event);
          (event.currentTarget as HTMLSelectElement).selectedIndex = 0;
        }}>
          <option disabled selected value="">${pickerLabel}</option>
          ${others.map(sensor => html`<option value=${sensor.entityId}>${names.get(sensor.entityId)?.full}</option>`)}
        </select></label>` : nothing}
      </details>`;
    })}
  </div>`;
}
