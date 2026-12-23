"""Edits of what the robot stores: names of the robot, floors and rooms, and photos."""

from __future__ import annotations

from google.protobuf.message import DecodeError

from .commands import (
    encode_floor_name,
    encode_photo_deletion,
    encode_robot_name,
    encode_room_name,
)
from .exceptions import EndpointUnsupportedError
from .hermes_commands import HermesCommands
from .models import FloorPlan, Room
from .readback import async_confirm_readback
from .snaps import PHOTO_COLLECTION
from .wire import uuid_string

_EDIT_READBACK_TIMEOUT_SECONDS = 10.0
_EDIT_READBACK_INTERVAL_SECONDS = 0.5


class HermesEdits(HermesCommands):
    """Edits confirmed by reading the robot's own data back."""

    async def async_rename_robot(self, name: str) -> None:
        """Give the robot a new name and wait until it answers with it."""
        if not (await self.async_get_info()).answered:
            raise EndpointUnsupportedError("The robot does not report its name")
        await self._connection._async_send_channel_payload(
            "new_bot_name", encode_robot_name(name)
        )

        async def shown() -> bool:
            info = await self.async_get_info()
            return info.answered and info.name == name

        await async_confirm_readback(
            shown,
            within=_EDIT_READBACK_TIMEOUT_SECONDS,
            interval=_EDIT_READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm its new name",
        )

    async def async_rename_floor(self, mission_id: int, name: str) -> None:
        """Rename one mapped floor and wait until the robot lists it so."""
        await self._connection._async_send_channel_payload(
            "floor_command", encode_floor_name(mission_id, name)
        )

        async def shown() -> bool:
            state = await self.async_get_displayed_mission()
            return any(
                floor.mission_id == mission_id and floor.label == name
                for floor in state.mapped_floors
            )

        await async_confirm_readback(
            shown,
            within=_EDIT_READBACK_TIMEOUT_SECONDS,
            interval=_EDIT_READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the floor's new name",
        )

    async def async_rename_room(
        self, floor_plan: FloorPlan, room: Room, name: str
    ) -> None:
        """Rename one room of ``floor_plan`` and wait until the map shows it."""
        mission_id = floor_plan.mission_id
        await self._connection._async_send_channel_payload(
            "rename_area_command",
            encode_room_name(
                mission_id, floor_plan.partition_protocol_id, room.protocol_id, name
            ),
        )

        async def shown() -> bool:
            current = await self.async_get_floor_plan(expected_mission_id=mission_id)
            return current.mission_id == mission_id and any(
                item.protocol_id == room.protocol_id and item.name == name
                for item in current.rooms
            )

        await async_confirm_readback(
            shown,
            within=_EDIT_READBACK_TIMEOUT_SECONDS,
            interval=_EDIT_READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the room's new name",
        )

    async def async_delete_photo(self, photo_id: str) -> None:
        """Delete one photo from the robot, for good.

        A read that ended early looks like a deletion, so the photo counts as
        gone only when every other photo listed before is listed again. A photo
        the robot does not list in two reads is already gone.
        """
        before = await self._async_photo_ids()
        if photo_id not in before:
            before |= await self._async_photo_ids()
        if photo_id not in before:
            return
        await self._connection._async_send_channel_payload(
            "delete_instamatic_snap", encode_photo_deletion(photo_id)
        )
        others = before - {photo_id}

        async def shown() -> bool:
            held = await self._async_photo_ids()
            return photo_id not in held and others <= held

        await async_confirm_readback(
            shown,
            within=_EDIT_READBACK_TIMEOUT_SECONDS,
            interval=_EDIT_READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the deletion",
        )

    async def _async_photo_ids(self) -> set[str]:
        """Return the IDs of the photos the robot lists now."""
        held: set[str] = set()
        for entry in await self.async_get_tracked_collection_entries(
            PHOTO_COLLECTION, limit=4096, idle_timeout=1.0
        ):
            try:
                photo_id = uuid_string(entry.key)
            except DecodeError:
                continue
            # A later entry without a value withdraws the photo.
            if entry.value:
                held.add(photo_id)
            else:
                held.discard(photo_id)
        return held
