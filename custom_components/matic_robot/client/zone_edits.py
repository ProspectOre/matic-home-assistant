"""Edits of the robot's zones that a person can draw."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Literal

from google.protobuf.message import DecodeError

from .commands import (
    encode_floor_zone_addition,
    encode_floor_zone_removal,
    encode_zone_addition,
    encode_zone_removal,
)
from .exceptions import MaticError
from .hermes_reads import HermesReads
from .models import HermesCollectionEntry, MapZone
from .zones import MAX_ZONES, decode_floor_zone, decode_zone, stored_zones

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

# A command holds the lock that Stop needs, so its last look stays short.
_REREAD_SECONDS = 2.0


class ZoneChangedError(MaticError):
    """The region a command would name is no longer the one that was meant."""


class ZoneEdits(HermesReads):
    """Zone edits for one robot session, which callers confirm by reading zones."""

    async def async_add_drawn_zone(
        self,
        kind: EditableZoneKind,
        mission_id: int,
        circles: Sequence[tuple[float, float, float]],
        *,
        on_transmitted: Callable[[], None] | None = None,
    ) -> None:
        """Ask the robot to make one drawn shape a zone; the caller reads it back."""
        floor_type = _FLOOR_TYPES.get(kind)
        await self._connection._async_send_channel_payload(
            _CHANNELS.get(kind, _FLOOR_CHANNEL),
            encode_zone_addition(mission_id=mission_id, circles=circles)
            if floor_type is None
            else encode_floor_zone_addition(
                mission_id=mission_id, floor_type=floor_type, circles=circles
            ),
            command_name="ADD_ZONE",
            on_transmitted=on_transmitted,
        )

    async def async_remove_zone_region(
        self, zone: MapZone, *, on_transmitted: Callable[[], None] | None = None
    ) -> None:
        """Ask the robot to drop one region; the caller reads it back.

        The command names the region by its number alone. Raises
        ``ZoneChangedError``, unsent, when that number now names another shape.
        """
        if zone.kind not in _CHANNELS and zone.kind not in _FLOOR_TYPES:
            raise ValueError("this kind of zone can't be removed")
        encode = (
            encode_floor_zone_removal
            if zone.kind in _FLOOR_TYPES
            else encode_zone_removal
        )

        async def before_send() -> None:
            if await self._async_reread_zone(zone) != zone:
                raise ZoneChangedError("The zone changed before it was removed")

        await self._connection._async_send_channel_payload(
            _CHANNELS.get(zone.kind, _FLOOR_CHANNEL),
            encode(mission_id=zone.mission_id, region_id=zone.region_id),
            command_name="REMOVE_ZONE",
            on_transmitted=on_transmitted,
            before_send=before_send,
        )

    async def _async_reread_zone(self, zone: MapZone) -> MapZone | None:
        """Read this region again; Stop may be waiting, so no longer than needed."""
        collection, decode = (
            (_FLOOR_CHANNEL, decode_floor_zone)
            if zone.kind in _FLOOR_TYPES
            else ("zones", decode_zone)
        )

        def numbered(entry: HermesCollectionEntry) -> bool:
            try:
                read = decode(entry)
            except DecodeError:
                return False
            return (read.mission_id, read.class_value, read.region_id) == (
                zone.mission_id,
                zone.class_value,
                zone.region_id,
            )

        updates = await self.async_get_tracked_collection_entries(
            collection,
            limit=2 * MAX_ZONES,
            read_timeout=_REREAD_SECONDS,
            wait_for_entry=numbered,
        )
        return next(
            (decode(entry) for entry in stored_zones(updates) if numbered(entry)), None
        )
