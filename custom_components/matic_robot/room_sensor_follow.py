"""Keep a room's sensors when the Matic app re-creates the room."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .const import DOMAIN
from .entity import MaticEntity

ROOM_SENSOR_SUFFIXES = ("clean_duration", "last_cleaned", "wifi_signal")


def _unique_id(serial: str, room_id: str, suffix: str) -> str:
    return f"{serial}_room_{room_id}_{suffix}"


class RoomSensor(MaticEntity):
    """A sensor of one room, which keeps its entity under the room's next ID."""

    room_suffix: str
    _room_id: str

    @callback
    def follow_room(self, room_id: str) -> None:
        """Read the room under this ID, unless another entity holds it."""
        unique_id = _unique_id(self._matic_serial, room_id, self.room_suffix)
        if self.hass is not None and self.entity_id != er.async_get(
            self.hass
        ).async_get_entity_id("sensor", DOMAIN, unique_id):
            return
        self._room_id = room_id
        self._attr_unique_id = unique_id
        # A sensor the user has not enabled is never added.
        if self.hass is not None:
            self.async_write_ha_state()


@callback
def async_follow_room_sensors(
    hass: HomeAssistant, serial: str, moves: Mapping[str, str]
) -> None:
    """Give a re-created room's registered sensors the room's new ID.

    A sensor registered under the new ID gives way only while it is still
    disabled by default, so nobody has used it. Of several old IDs the latest
    goes first.
    """
    registry = er.async_get(hass)
    for old, new in reversed([*moves.items()]):
        for suffix in ROOM_SENSOR_SUFFIXES:
            entity_id = registry.async_get_entity_id(
                "sensor", DOMAIN, _unique_id(serial, old, suffix)
            )
            if entity_id is None:
                continue
            unique_id = _unique_id(serial, new, suffix)
            if taken := registry.async_get_entity_id("sensor", DOMAIN, unique_id):
                disabled_by = registry.entities[taken].disabled_by
                if disabled_by is not er.RegistryEntryDisabler.INTEGRATION:
                    continue
                registry.async_remove(taken)
            registry.async_update_entity(entity_id, new_unique_id=unique_id)


@callback
def async_merge_room_sensors(
    room_id: str, followers: Sequence[RoomSensor], newer: Sequence[RoomSensor]
) -> list[RoomSensor]:
    """Return a re-created room's sensors, moving the old ones to its new ID.

    The map can show the new ID before the move is known. A sensor made for it
    then stays only when it is loaded, as the user enabled it.
    """
    kept = {sensor.room_suffix: sensor for sensor in newer if sensor.hass is not None}
    for sensor in followers:
        if sensor.room_suffix not in kept:
            sensor.follow_room(room_id)
            kept[sensor.room_suffix] = sensor
    return list(kept.values())
