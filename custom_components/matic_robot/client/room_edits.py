"""Merging, splitting and deleting the rooms of a floor plan."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import assert_never

from .commands import encode_room_deletion, encode_room_merge, encode_room_split
from .hermes_reads import HermesReads
from .models import FloorPlan, Room
from .readback import async_confirm_readback

# The robot draws the rooms' outlines again, which takes longer than a name.
_READBACK_TIMEOUT_SECONDS = 20.0
_READBACK_INTERVAL_SECONDS = 0.5


@dataclass(frozen=True, slots=True)
class MergeRooms:
    """Make adjacent rooms one room called ``name``."""

    rooms: tuple[Room, ...]
    name: str


@dataclass(frozen=True, slots=True)
class SplitRoom:
    """Cut a room in two along a line, in the map coordinates of its outline."""

    room: Room
    start: tuple[float, float]
    end: tuple[float, float]


@dataclass(frozen=True, slots=True)
class DeleteRoom:
    """Take a room off the map."""

    room: Room


type RoomEdit = MergeRooms | SplitRoom | DeleteRoom


def _encode(floor_plan: FloorPlan, edit: RoomEdit) -> bytes:
    mission_id, partition_id = floor_plan.mission_id, floor_plan.partition_protocol_id
    match edit:
        case MergeRooms(rooms, name):
            ids = [room.protocol_id for room in rooms]
            return encode_room_merge(mission_id, partition_id, ids, name)
        case SplitRoom(room, start, end):
            return encode_room_split(
                mission_id, partition_id, room.protocol_id, start, end
            )
        case DeleteRoom(room):
            return encode_room_deletion(mission_id, partition_id, room.protocol_id)
        case _:  # pragma: no cover
            assert_never(edit)


def room_edit_shown(before: FloorPlan, edit: RoomEdit, after: FloorPlan) -> bool:
    """Whether ``after`` is the map ``before`` with ``edit`` made.

    The robot can give a room it draws again a new ID, so the number of rooms
    is compared, and only the edited rooms' IDs.
    """
    if after.mission_id != before.mission_id or not after.room_inventory_complete:
        return False
    left = {room.protocol_id for room in after.rooms}
    added = len(after.rooms) - len(before.rooms)
    match edit:
        case MergeRooms(rooms, name):
            kept = [room for room in rooms if room.protocol_id in left]
            return (
                added == 1 - len(rooms)
                and len(kept) <= 1
                and any(room.name == name for room in after.rooms)
            )
        case SplitRoom():
            return added == 1
        case DeleteRoom(room):
            return added == -1 and room.protocol_id not in left
        case _:  # pragma: no cover
            assert_never(edit)


class RoomEdits(HermesReads):
    """Room edits for one robot session, sent and confirmed separately."""

    async def async_send_room_edit(
        self,
        floor_plan: FloorPlan,
        edit: RoomEdit,
        *,
        on_transmitted: Callable[[], None] | None = None,
    ) -> None:
        """Ask the robot to change the rooms of ``floor_plan``, once."""
        await self._connection._async_send_channel_payload(
            "rename_area_command",
            _encode(floor_plan, edit),
            on_transmitted=on_transmitted,
        )

    async def async_confirm_room_edit(
        self, floor_plan: FloorPlan, edit: RoomEdit
    ) -> None:
        """Wait until the robot's map shows an edit of ``floor_plan``."""
        mission_id = floor_plan.mission_id

        async def shown() -> bool:
            current = await self.async_get_floor_plan(expected_mission_id=mission_id)
            return room_edit_shown(floor_plan, edit, current)

        await async_confirm_readback(
            shown,
            within=_READBACK_TIMEOUT_SECONDS,
            interval=_READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the room edit",
        )
