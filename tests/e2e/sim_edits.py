"""Edits the simulated robot takes: settings, new names and photo deletions.

Each message is read with the simulator's own reader, so an integration that
encoded one wrongly would change nothing here. The settings are the shapes a
robot reported. The others are the ones the robot's app builds; they have not
been recorded from a robot.
"""

from __future__ import annotations

import datetime
import struct
from collections.abc import Callable
from dataclasses import replace
from typing import TYPE_CHECKING
from uuid import UUID

from .sim_floor_edits import divided, merged
from .sim_mission import (
    SimFloor,
    bytes_field,
    displayed_mission,
    message,
    read_fields,
    read_uuid,
    varint_field,
)

if TYPE_CHECKING:
    from .hermes_sim import SimPhoto, SimulatedRobot


def photo_value(photo: SimPhoto) -> bytes:
    """Encode one photo as it appears in ``instamatic_snaps``."""
    assert photo.captured_at is not None
    captured_at = photo.captured_at.astimezone(datetime.UTC)
    timestamp = varint_field(1, int(captured_at.timestamp()))
    timestamp += varint_field(2, captured_at.microsecond * 1000)
    value = bytes_field(1, timestamp) + bytes_field(2, bytes_field(1, photo.image))
    if photo.preview is not None:
        value += bytes_field(3, bytes_field(1, photo.preview))
    return value


# The robot reports a setting in the shape it is written.
_SETTINGS = {
    "child_lock_enabled_command": "child_lock_enabled_state",
    "deep_mop_override_setting_command": "deep_mop_override_setting_state",
    "petwaste_enabled_command": "petwaste_enabled_state",
    "voice_enabled_command": "voice_enabled_state",
    "water_flow_override_command": "water_flow_override_state",
}


def apply_edit(robot: SimulatedRobot, channel: str, payload: bytes) -> None:
    """Make the change ``payload`` asks for; other channels do nothing."""
    if channel in _SETTINGS:
        robot.set_property(_SETTINGS[channel], payload)
    elif channel == "new_bot_name":
        robot.name = _text(payload, 1)
        robot.set_property("kabuki_state", robot.kabuki_state())
    elif channel == "floor_command":
        edit = _part(payload, 3)
        mission_id = _mission_id(_part(edit, 1))
        _replace_floors(
            robot,
            lambda floor: (
                replace(floor, label=_text(edit, 2))
                if floor.mission_id == mission_id
                else floor
            ),
        )
    elif channel == "rename_area_command":
        _replace_floors(robot, lambda floor: _with_room_edit(floor, payload))
    elif channel == "delete_instamatic_snap":
        photo_id = _sparse_uuid(_part(payload, 1))
        photos = robot.entries("instamatic_snaps") or []
        robot.set_collection(
            "instamatic_snaps",
            [entry for entry in photos if read_uuid(entry[0]) != photo_id],
        )


def _with_room_edit(floor: SimFloor, payload: bytes) -> SimFloor:
    if floor.mission_id != _mission_id(_part(payload, 1)) or (
        floor.partition_id != _sparse_uuid(_part(payload, 4, 1))
    ):
        return floor
    ((action, _wire_type, _edit),) = (
        field for field in read_fields(payload) if field[0] > 4
    )
    edit = _part(payload, action)
    if action == 6:
        rooms = [
            floor.room(_sparse_uuid(_part(value, 2)))
            for number, _wire_type, value in read_fields(edit)
            if number == 4 and isinstance(value, bytes)
        ]
        return merged(floor, rooms, _text(_part(edit, 3), 2))
    room = floor.room(_sparse_uuid(_part(edit, 1, 2)))
    if action == 7:
        return divided(floor, room, _point(edit, 1), _point(edit, 2))
    others = tuple(other for other in floor.rooms if other is not room)
    if action == 8:
        return replace(floor, rooms=others)
    assert action == 5
    named = replace(room, name=_text(_part(edit, 2), 2))
    return replace(
        floor, rooms=tuple(named if each is room else each for each in floor.rooms)
    )


def _point(edit: bytes, number: int) -> tuple[float, float]:
    """Read one end of a line, which leaves out a coordinate that is 0."""
    axes = {1: 0.0, 2: 0.0}
    for axis, wire_type, value in read_fields(_part(edit, 2, number)):
        assert wire_type == 5 and isinstance(value, bytes)
        axes[axis] = struct.unpack("<f", value)[0]
    return axes[1], axes[2]


def _replace_floors(
    robot: SimulatedRobot, edit: Callable[[SimFloor], SimFloor]
) -> None:
    """Change the mapped floors and serve the map's names again."""
    assert robot.floor is not None
    robot.floor = edit(robot.floor)
    robot._mapped_floors = tuple(edit(floor) for floor in robot._mapped_floors)
    robot._refresh_plan()
    robot.set_collection(
        "displayed_mission",
        [(b"current", displayed_mission(robot._mapped_floors, robot.floor))],
    )


def _part(payload: bytes, *path: int) -> bytes:
    part = message(payload, *path)
    assert part is not None, f"no message at {path}"
    return part


def _text(payload: bytes, number: int) -> str:
    return _part(payload, number).decode()


def _mission_id(payload: bytes) -> int:
    ((number, wire_type, value),) = read_fields(payload)
    assert (number, wire_type) == (2, 5) and isinstance(value, bytes)
    return int(struct.unpack("<I", value)[0])


def _sparse_uuid(payload: bytes) -> UUID:
    """Read a UUID whose zero words are left out."""
    words = {1: 0, 2: 0}
    for number, wire_type, value in read_fields(_part(payload, 2)):
        assert wire_type == 1 and isinstance(value, bytes)
        words[number] = struct.unpack("<Q", value)[0]
    return UUID(int=(words[1] << 64) | words[2])
