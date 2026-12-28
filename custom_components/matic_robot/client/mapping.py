"""Map a floor, map on from a spot, find the map again and label rooms anew.

The commands are the ones the Matic app builds. None has been sent to a robot
from here yet. Mapping a floor again from nothing stays in the app, because it
deletes the map first.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Final
from uuid import uuid4

from google.protobuf.message import DecodeError

from .commands import encode_go_to_posture_command, encode_mission_id
from .exceptions import MaticError, ProtocolError
from .mission import MissionGround, decode_mission_ground
from .models import RobotOperationalState
from .send_once import (
    CLEARING_MAP,
    EXPLORING,
    IDLE_ACTIVITIES,
    LABELING_ROOMS,
    NAVIGATING,
    async_require_idle,
    async_send_once,
)
from .wire_encoding import bytes_field, varint_field, wrapped_uuid

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands
    from .models import FloorPlan

_DISPLAYED_MISSION_LIMIT = 256
# The app's Explore, and Explore until the robot finds itself on a saved map.
_EXPLORE = bytes.fromhex("7a0a0a082a060a021a001002")
_FIND_ITSELF = bytes.fromhex("7a0e0a0c2a0a0a02220010031a020a00")
_KEEP_NEXT_MISSION = bytes_field(1, bytes_field(2, b""))
# Replace the rooms the robot has with ones it finds itself.
_LABEL_ANEW = bytes_field(3, bytes_field(1, bytes_field(1, b"")) + varint_field(2, 1))

# What the robot says it does with its map, by its state code.
_STAGES: Final = {
    EXPLORING: "mapping",
    LABELING_ROOMS: "labeling_rooms",
    CLEARING_MAP: "clearing_map",
}


class MappingRefusedError(MaticError):
    """The robot stands where this can't be done; nothing was sent."""


def mapping_stage(
    state: RobotOperationalState, ground: MissionGround | None
) -> str | None:
    """Return what the robot does with its map, or which map work it waits for.

    ``new_area`` means that the robot doesn't recognize the floor it stands on,
    ``unmapped`` that this floor's map was never finished.
    """
    for code, stage in _STAGES.items():
        if code in state.state_codes:
            return stage
    if ground is None or ground.mapped or state.activity not in IDLE_ACTIVITIES:
        return None
    return "new_area" if ground.unknown else "unmapped"


def encode_keep_mission(ground: MissionGround) -> bytes:
    """Encode the ``floor_command`` that makes the robot keep what it maps next."""
    if ground.active_id is None:
        return _KEEP_NEXT_MISSION
    return bytes_field(1, bytes_field(1, encode_mission_id(ground.active_id)))


def encode_label_rooms(mission_id: int, partition_id: str) -> bytes:
    """Encode ``build_regions``: divide a floor into rooms again, under a new ID."""
    return (
        bytes_field(1, encode_mission_id(mission_id))
        + bytes_field(2, wrapped_uuid(partition_id))
        + _LABEL_ANEW
    )


class RobotMapping:
    """Work on one robot's maps; each command is sent once and read back."""

    def __init__(self, client: HermesCommands) -> None:
        self._client = client

    async def async_get_ground(self) -> MissionGround:
        """Read which map the robot is on."""
        grounds = []
        for entry in await self._client.async_get_tracked_collection_entries(
            "displayed_mission", limit=_DISPLAYED_MISSION_LIMIT
        ):
            try:
                grounds.append(decode_mission_ground(entry.value))
            except DecodeError:
                continue
        if not grounds:
            raise ProtocolError("The robot did not say which map it is on")
        # The last one is the current one, as in async_get_displayed_mission.
        return grounds[-1]

    async def async_map_floor(self, require_current: Callable[[], None]) -> None:
        """Map the floor the robot stands on, unless it knows that floor."""
        ground = await self.async_get_ground()
        if ground.mapped:
            raise MappingRefusedError("The robot is on a floor it has mapped")
        await self._async_explore(ground, _EXPLORE, require_current)

    async def async_map_from(
        self, floor_plan: FloorPlan, posture: bytes, require_current: Callable[[], None]
    ) -> None:
        """Drive to a place on this floor and map on from there."""
        ground = await self.async_get_ground()
        if ground.unknown or ground.active_id != floor_plan.mission_id:
            raise MappingRefusedError("The robot is not on this floor")
        drive = encode_go_to_posture_command(
            mission_id=floor_plan.mission_id, posture=posture
        )
        await self._async_explore(ground, drive + _EXPLORE, require_current)

    async def async_find_itself(self, require_current: Callable[[], None]) -> None:
        """Drive around until the robot finds itself on a map it saved."""
        if not (await self.async_get_ground()).unknown:
            raise MappingRefusedError("The robot knows which floor it is on")
        await self._async_drive(_FIND_ITSELF, require_current)

    async def async_label_rooms(
        self, floor_plan: FloorPlan, require_current: Callable[[], None]
    ) -> None:
        """Let the robot divide this floor into rooms again, as if newly mapped."""
        partition_id = str(uuid4())

        async def check() -> None:
            await async_require_idle(self._client)
            require_current()

        async def shown() -> bool:
            if LABELING_ROOMS in (await self._client.async_get_state()).state_codes:
                return True
            current = await self._client.async_get_floor_plan(
                expected_mission_id=floor_plan.mission_id
            )
            return current.partition_protocol_id == partition_id

        await async_send_once(
            self._client,
            "build_regions",
            encode_label_rooms(floor_plan.mission_id, partition_id),
            shown,
            "The robot did not start labeling rooms",
            check,
        )

    async def _async_explore(
        self,
        ground: MissionGround,
        command: bytes,
        require_current: Callable[[], None],
    ) -> None:
        """Have the robot keep the map, then send it off, as the app does."""

        async def check() -> None:
            await async_require_idle(self._client)
            require_current()

        await self._client._connection._async_send_channel_payload(
            "floor_command", encode_keep_mission(ground), before_send=check
        )
        await self._async_drive(command, require_current)

    async def _async_drive(
        self, command: bytes, require_current: Callable[[], None]
    ) -> None:
        async def check() -> None:
            await async_require_idle(self._client)
            require_current()

        async def shown() -> bool:
            codes = (await self._client.async_get_state()).state_codes
            return EXPLORING in codes or NAVIGATING in codes

        await async_send_once(
            self._client,
            "user_command",
            command,
            shown,
            "The robot did not start mapping",
            check,
        )
