"""Edits of what the robot stores: names of the robot, floors and rooms, and photos."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Collection

from google.protobuf.message import DecodeError

from .commands import (
    encode_floor_name,
    encode_photo_deletion,
    encode_robot_name,
    encode_room_name,
)
from .exceptions import (
    CannotConnectError,
    EndpointUnsupportedError,
    PhotoDeletionUnconfirmed,
    RequestTimeoutError,
    TransportError,
)
from .hermes_commands import HermesCommands
from .models import FloorPlan, Room
from .readback import async_confirm_readback
from .snaps import PHOTO_COLLECTION
from .wire import uuid_string

_EDIT_READBACK_TIMEOUT_SECONDS = 10.0
_EDIT_READBACK_INTERVAL_SECONDS = 0.5
# Each photo arrives with its image, so a full list takes longer to read.
_PHOTO_READBACK_TIMEOUT_SECONDS = 45.0
_PHOTO_SCAN_TIMEOUT_SECONDS = 30.0
_PHOTO_QUIET_SECONDS = 3.0
_PHOTO_MISSING_SECONDS = 10.0
_PHOTO_MISSING_READS = 2
_PHOTO_UNCONFIRMED = "The robot did not confirm the deletion"


class HermesEdits(HermesCommands):
    """Edits confirmed by reading the robot's own data back."""

    async def async_rename_robot(self, name: str) -> None:
        """Give the robot a new name and wait until it answers with it."""
        before = await self.async_get_info()
        if not before.name:
            raise EndpointUnsupportedError("The robot does not report its name")
        await self._connection._async_send_channel_payload(
            "new_bot_name", encode_robot_name(name)
        )

        async def shown() -> bool:
            if before.answered:
                return (await self.async_get_info()).name == name
            return await self.async_get_status_name() == name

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

    async def async_send_room_name(
        self, floor_plan: FloorPlan, room: Room, name: str
    ) -> None:
        """Send a new name for one room of ``floor_plan``."""
        await self._connection._async_send_channel_payload(
            "rename_area_command",
            encode_room_name(
                floor_plan.mission_id,
                floor_plan.partition_protocol_id,
                room.protocol_id,
                name,
            ),
        )

    async def async_confirm_room_name(
        self, floor_plan: FloorPlan, room: Room, name: str
    ) -> None:
        """Wait until the map shows the name sent for a room."""
        mission_id = floor_plan.mission_id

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
        """Delete one photo from the robot, for good."""
        await self.async_delete_photos((photo_id,))

    async def async_delete_photos(
        self,
        photo_ids: Collection[str],
        *,
        wanted: Callable[[str], bool] = lambda _photo_id: True,
    ) -> list[str]:
        """Delete photos from the robot, for good, and confirm them together.

        A quiet or cut-off read looks the same as a robot without photos, or
        without these. So the robot is told even when it did not list them, and
        they count as gone only when the robot withdraws them, lists every other
        photo it listed before and none of these or, when it listed no other,
        leaves them out twice in a row while it still answers.

        ``wanted`` is asked about each photo right before the robot is told,
        because the first read takes seconds. Return the deleted photos.
        """
        listed, _withdrawn = await self._async_scan_photos(set(photo_ids))
        sent: list[str] = []
        try:
            for photo_id in photo_ids:
                if wanted(photo_id):
                    await self._connection._async_send_channel_payload(
                        "delete_instamatic_snap", encode_photo_deletion(photo_id)
                    )
                    sent.append(photo_id)
            if sent:
                await self._async_confirm_photos_gone(set(sent), listed - set(sent))
        except CannotConnectError as err:
            raise PhotoDeletionUnconfirmed(_PHOTO_UNCONFIRMED) from err
        return sent

    async def _async_confirm_photos_gone(
        self, chosen: set[str], others: set[str]
    ) -> None:
        """Read until the robot shows ``chosen`` gone and still lists ``others``."""
        missing_reads = 0

        async def shown() -> bool:
            nonlocal missing_reads
            held, withdrawn = await self._async_scan_photos(others or chosen)
            if chosen <= withdrawn:
                return True
            if others:
                return others <= held and chosen.isdisjoint(held)
            if not chosen.isdisjoint(held):
                missing_reads = 0
                return False
            # Raises on a link that dropped, which would also look quiet.
            await self.async_get_state()
            missing_reads += 1
            return missing_reads == _PHOTO_MISSING_READS

        await async_confirm_readback(
            shown,
            within=_PHOTO_READBACK_TIMEOUT_SECONDS,
            interval=_EDIT_READBACK_INTERVAL_SECONDS,
            failure=_PHOTO_UNCONFIRMED,
        )

    async def _async_scan_photos(self, expected: set[str]) -> tuple[set[str], set[str]]:
        """Return the IDs the robot lists and those it withdraws, without images.

        The read goes on until the robot has been quiet for a while, longer
        while an ``expected`` photo is missing. One still busy at the time
        limit, or ended by the robot before that, is incomplete and raises.
        """
        held: set[str] = set()
        withdrawn: set[str] = set()
        entries = self.async_subscribe_collection_entries(PHOTO_COLLECTION)
        try:
            async with asyncio.timeout(_PHOTO_SCAN_TIMEOUT_SECONDS):
                while True:
                    quiet = (
                        _PHOTO_QUIET_SECONDS
                        if expected <= held
                        else _PHOTO_MISSING_SECONDS
                    )
                    try:
                        async with asyncio.timeout(quiet):
                            entry = await anext(entries)
                    except TimeoutError:
                        break
                    except StopAsyncIteration:
                        if expected <= held:
                            break
                        raise TransportError(_PHOTO_UNCONFIRMED) from None
                    try:
                        photo_id = uuid_string(entry.key)
                    except DecodeError:
                        continue
                    # An entry without a value withdraws the photo.
                    present, absent = (
                        (held, withdrawn) if entry.value else (withdrawn, held)
                    )
                    present.add(photo_id)
                    absent.discard(photo_id)
        except TimeoutError as err:
            raise RequestTimeoutError(_PHOTO_UNCONFIRMED) from err
        finally:
            await entries.aclose()
        return held, withdrawn
