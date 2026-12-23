"""Edits of the robot's zones that a person can draw."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

from .commands import (
    encode_floor_zone_addition,
    encode_floor_zone_removal,
    encode_zone_addition,
    encode_zone_removal,
)
from .hermes_reads import HermesReads
from .models import MapZone

type EditableZoneKind = Literal["no_go", "pass_through", "carpet", "hard_floor"]

# No-go and pass-through zones take the same payload, so the channel alone
# decides whether one keeps the robot out or only stops it cleaning there.
_CHANNELS: dict[str, str] = {
    "no_go": "nogo_command",
    "pass_through": "no_clean_command",
}
# Carpet and hard floor share a channel and carry their type.
_FLOOR_CHANNEL = "semantics_override"
_FLOOR_TYPES: dict[str, int] = {"hard_floor": 1, "carpet": 2}


class ZoneEdits(HermesReads):
    """Zone edits for one robot session, which callers confirm by reading zones."""

    async def async_add_zone_circle(
        self,
        kind: EditableZoneKind,
        mission_id: int,
        center: tuple[float, float],
        radius: float,
        *,
        on_transmitted: Callable[[], None] | None = None,
    ) -> None:
        """Ask the robot to make one circle a zone; the caller reads it back."""
        x, y = center
        floor_type = _FLOOR_TYPES.get(kind)
        await self._connection._async_send_channel_payload(
            _CHANNELS.get(kind, _FLOOR_CHANNEL),
            encode_zone_addition(mission_id=mission_id, x=x, y=y, radius=radius)
            if floor_type is None
            else encode_floor_zone_addition(
                mission_id=mission_id, floor_type=floor_type, x=x, y=y, radius=radius
            ),
            command_name="ADD_ZONE",
            on_transmitted=on_transmitted,
        )

    async def async_remove_zone_region(
        self, zone: MapZone, *, on_transmitted: Callable[[], None] | None = None
    ) -> None:
        """Ask the robot to drop one region; the caller reads it back."""
        if zone.kind not in _CHANNELS and zone.kind not in _FLOOR_TYPES:
            raise ValueError("this kind of zone can't be removed")
        encode = (
            encode_floor_zone_removal
            if zone.kind in _FLOOR_TYPES
            else encode_zone_removal
        )
        await self._connection._async_send_channel_payload(
            _CHANNELS.get(zone.kind, _FLOOR_CHANNEL),
            encode(mission_id=zone.mission_id, region_id=zone.region_id),
            command_name="REMOVE_ZONE",
            on_transmitted=on_transmitted,
        )
