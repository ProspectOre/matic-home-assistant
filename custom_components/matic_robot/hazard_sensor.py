"""How many cords, cloths and pet waste spots lie on the floor, and where."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from homeassistant.components.sensor import (
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.core import callback

from . import MaticConfigEntry
from .entity import MaticEntity
from .hazard_tracker import count_by_room
from .slam_view_data import map_session_key
from .stores import Store

_DESCRIPTION = SensorEntityDescription(
    key="floor_hazards",
    translation_key="floor_hazards",
    state_class=SensorStateClass.MEASUREMENT,
)


class MaticFloorHazardsSensor(MaticEntity, SensorEntity):
    """The tidy-up list for the map the robot is on."""

    entity_description = _DESCRIPTION
    _unrecorded_attributes = frozenset({"hazards"})

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{self._matic_serial}_floor_hazards"
        self._map_key: str | None = None

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.floor,)

    async def async_added_to_hass(self) -> None:
        """Follow the items, and which map the robot is on."""
        await super().async_added_to_hass()
        runtime = self._config_entry.runtime_data
        self.async_on_remove(
            runtime.hazards.async_add_listener(self._handle_store_update)
        )
        self.async_on_remove(
            runtime.slam_map.async_add_listener(self._async_map_updated)
        )
        self._refresh()

    @callback
    def _handle_store_update(self) -> None:
        self._refresh()
        super()._handle_store_update()

    @callback
    def _async_map_updated(self) -> None:
        """Write only for another map: this runs for every tile a clean adds."""
        if map_session_key(self._config_entry.runtime_data) != self._map_key:
            self._handle_store_update()

    def _refresh(self) -> None:
        """Count the items by kind and room; unknown until the map was read once."""
        runtime = self._config_entry.runtime_data
        floor_plan = self.session.floor.value
        self._map_key = map_session_key(runtime)
        hazards = runtime.hazards.on_map(self._map_key)
        self._attr_native_value = None if hazards is None else len(hazards)
        found = count_by_room(hazards, floor_plan) if hazards and floor_plan else {}
        self._attr_extra_state_attributes = {
            "hazards": [
                {"kind": kind, "room_id": room_id, "room": room, "count": count}
                for (kind, room_id, room), count in found.items()
            ]
        }
