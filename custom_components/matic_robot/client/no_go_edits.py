"""Edits of the robot's no-go areas."""

from __future__ import annotations

from collections.abc import Callable

from .commands import encode_no_go_addition, encode_no_go_removal
from .hermes_reads import HermesReads
from .models import MapZone


class NoGoEdits(HermesReads):
    """No-go edits for one robot session, which callers confirm by reading zones."""

    async def async_add_no_go_circle(
        self,
        mission_id: int,
        center: tuple[float, float],
        radius: float,
        *,
        on_transmitted: Callable[[], None] | None = None,
    ) -> None:
        """Ask the robot to keep out of one circle; the caller reads it back."""
        x, y = center
        await self._connection._async_send_channel_payload(
            "nogo_command",
            encode_no_go_addition(mission_id=mission_id, x=x, y=y, radius=radius),
            command_name="ADD_NO_GO",
            on_transmitted=on_transmitted,
        )

    async def async_remove_no_go_region(
        self, zone: MapZone, *, on_transmitted: Callable[[], None] | None = None
    ) -> None:
        """Ask the robot to drop one no-go region; the caller reads it back."""
        if zone.kind != "no_go":
            raise ValueError("only a no-go region can be removed")
        await self._connection._async_send_channel_payload(
            "nogo_command",
            encode_no_go_removal(mission_id=zone.mission_id, region_id=zone.region_id),
            command_name="REMOVE_NO_GO",
            on_transmitted=on_transmitted,
        )
