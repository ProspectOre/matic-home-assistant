import { html } from "lit";
import type { HistoryCatalog } from "./backend-contracts";

export function floorSwitcher(
  activeFloor: string,
  floors: HistoryCatalog["floors"],
  t: (key: string, fallback: string, values?: { number: number }) => string,
  onSelect: (floorId: string) => void,
) {
  const floorChoices = floors.map((floor, index) => {
    const disabled = !floor.active && floor.snapshots.length === 0;
    const label = floor.label || (floor.active
      ? t("v4_current_floor", "Current floor")
      : t("v4_saved_floor", "Saved floor {number}", { number: floor.ordinal ?? index + 1 }));
    return {
      id: floor.active ? "current" : floor.id,
      label: disabled ? `${label} · ${t("v4_floor_not_captured", "No saved map for this floor yet")}` : label,
      disabled,
    };
  });
  // A saved map of the floor the robot is on is that floor, by its own ID.
  const chosen = floors.some((floor) => floor.active && floor.id === activeFloor) ? "current" : activeFloor;
  return html`
    <select
      class="ms-select"
      slot="floor"
      data-map-control
      name="map-floor"
      aria-label=${t("v4_choose_floor", "Choose floor")}
      .value=${chosen}
      @change=${(event: Event) => onSelect((event.currentTarget as HTMLSelectElement).value)}
    >${floorChoices.map((floor) => html`
      <option value=${floor.id} ?selected=${floor.id === chosen} ?disabled=${floor.disabled}>${floor.label}</option>
    `)}</select>
  `;
}

export { selectControls } from "./select-controls";
