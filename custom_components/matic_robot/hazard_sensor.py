"""How many cords, cloths and pet waste spots lie on the floor, and where."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import Any

from homeassistant.components.sensor import (
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)

from . import MaticConfigEntry
from .entity import MaticEntity
from .floor_hazards import hazard_room
from .hazard_tracker import FloorHazard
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

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.floor,)

    async def async_added_to_hass(self) -> None:
        """Follow the items, and which map the robot is on."""
        await super().async_added_to_hass()
        runtime = self._config_entry.runtime_data
        for source in (runtime.hazards, runtime.slam_map):
            self.async_on_remove(source.async_add_listener(self._handle_store_update))

    def _hazards(self) -> tuple[FloorHazard, ...] | None:
        runtime = self._config_entry.runtime_data
        return runtime.hazards.on_map(map_session_key(runtime))

    @property
    def native_value(self) -> int | None:
        """Return the number of items, unknown until the map was read once."""
        hazards = self._hazards()
        return None if hazards is None else len(hazards)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the items by kind and room."""
        floor_plan = self.session.floor.value
        if floor_plan is None:
            return {"hazards": []}
        found = Counter(
            (item.kind, *hazard_room(floor_plan, *item.point))
            for item in self._hazards() or ()
        )
        return {
            "hazards": [
                {"kind": kind, "room_id": room_id, "room": room, "count": count}
                for (kind, room_id, room), count in found.items()
            ]
        }
