"""Edits of the robot's no-go and pass-through areas."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

from .commands import encode_zone_addition, encode_zone_removal
from .hermes_reads import HermesReads
from .models import MapZone

type EditableZoneKind = Literal["no_go", "pass_through"]

# Both kinds take the same payload, so the channel alone decides whether an
# area keeps the robot out or only stops it cleaning there.
_CHANNELS: dict[str, str] = {
    "no_go": "nogo_command",
    "pass_through": "no_clean_command",
}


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
        await self._connection._async_send_channel_payload(
            _CHANNELS[kind],
            encode_zone_addition(mission_id=mission_id, x=x, y=y, radius=radius),
            command_name="ADD_ZONE",
            on_transmitted=on_transmitted,
        )

    async def async_remove_zone_region(
        self, zone: MapZone, *, on_transmitted: Callable[[], None] | None = None
    ) -> None:
        """Ask the robot to drop one region; the caller reads it back."""
        if zone.kind not in _CHANNELS:
            raise ValueError("only a no-go or pass-through region can be removed")
        await self._connection._async_send_channel_payload(
            _CHANNELS[zone.kind],
            encode_zone_removal(mission_id=zone.mission_id, region_id=zone.region_id),
            command_name="REMOVE_ZONE",
            on_transmitted=on_transmitted,
        )
