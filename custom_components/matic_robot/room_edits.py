"""Merge, split and delete the rooms of the robot's current floor.

The robot answers an edit without saying what it did, so its map is read
before and after each one. Nothing here retries an edit: once it was sent,
only a person looking at the map can say whether to send another.
"""

from __future__ import annotations

import math
from typing import TYPE_CHECKING

import numpy as np

from .client import (
    MAX_MAP_COORDINATE,
    DeleteRoom,
    FloorPlan,
    MaticError,
    MergeRooms,
    Room,
    RoomEdit,
    SplitRoom,
    room_name_key,
)
from .motion_status_view import at_rest
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticRuntimeData

# Outlines on both sides of a wall or a doorway are closer than this. The
# Matic app asks for adjacent rooms; room-editor.ts offers the same ones.
ADJACENT_METERS = 0.3

type Point = tuple[float, float]


class RoomEditError(Exception):
    """An edit was refused or could not be confirmed; ``reason`` says which.

    ``room_unconfirmed`` means the robot may have made the change. Every other
    reason means nothing was sent.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


async def async_merge_rooms(
    hass: HomeAssistant,
    runtime: MaticRuntimeData,
    map_key: str,
    room_ids: list[str],
    name: str,
) -> None:
    """Make adjacent rooms one room called ``name``."""
    async with runtime.map_edits:
        floor_plan = await _async_floor_plan(runtime, map_key)
        rooms = tuple(_room(floor_plan, room_id) for room_id in room_ids)
        # Services, photo checks and the assistant find rooms and photo spots
        # by name. The merged rooms give theirs up.
        others = [room.name for room in floor_plan.rooms if room not in rooms]
        spots = [spot.name for spot in runtime.viewpoints.all]
        taken = {room_name_key(other) for other in (*others, *spots)}
        if room_name_key(name) in taken:
            raise RoomEditError("name_taken")
        if not await hass.async_add_executor_job(_adjacent, rooms):
            raise RoomEditError("rooms_not_adjacent")
        await _async_edit(runtime, map_key, floor_plan, MergeRooms(rooms, name))


async def async_split_room(
    runtime: MaticRuntimeData, map_key: str, room_id: str, start: Point, end: Point
) -> None:
    """Cut a room in two along the line from ``start`` to ``end``."""
    if not all(abs(value) <= MAX_MAP_COORDINATE for value in (*start, *end)):
        raise RoomEditError("invalid_request")
    async with runtime.map_edits:
        floor_plan = await _async_floor_plan(runtime, map_key)
        room = _room(floor_plan, room_id)
        if _crossings(room, start, end) < 2:
            raise RoomEditError("line_not_across")
        await _async_edit(runtime, map_key, floor_plan, SplitRoom(room, start, end))


async def async_delete_room(
    runtime: MaticRuntimeData, map_key: str, room_id: str
) -> None:
    """Take a room off the map, for good."""
    async with runtime.map_edits:
        floor_plan = await _async_floor_plan(runtime, map_key)
        room = _room(floor_plan, room_id)
        if len(floor_plan.rooms) == 1:
            raise RoomEditError("only_room")
        await _async_edit(runtime, map_key, floor_plan, DeleteRoom(room))


async def _async_floor_plan(runtime: MaticRuntimeData, map_key: str) -> FloorPlan:
    """Read the rooms now, and check they are the ones Matic Map shows."""
    shown = _shown_floor(runtime, map_key)
    try:
        floor_plan = await runtime.client.async_get_floor_plan(
            expected_mission_id=shown.mission_id
        )
    except MaticError as err:
        raise RoomEditError("map_unreadable") from err
    if not floor_plan.room_inventory_complete:
        raise RoomEditError("map_unreadable")
    if _outlines(floor_plan) != _outlines(shown):
        await runtime.session.heartbeat.async_reread_floor_plan()
        raise RoomEditError("map_changed")
    return floor_plan


def _shown_floor(runtime: MaticRuntimeData, map_key: str) -> FloorPlan:
    floor_plan = runtime.session.floor.value
    if (
        floor_plan is None
        or map_session_key(runtime) != map_key
        or not runtime.slam_map.floor_plan_is_current(floor_plan)
    ):
        raise RoomEditError("map_changed")
    return floor_plan


def _outlines(floor_plan: FloorPlan) -> dict[str, tuple[Point, ...]]:
    return {room.id: room.boundary for room in floor_plan.rooms}


def _room(floor_plan: FloorPlan, room_id: str) -> Room:
    room = next((room for room in floor_plan.rooms if room.id == room_id), None)
    if room is None:
        raise RoomEditError("map_changed")
    return room


async def _async_edit(
    runtime: MaticRuntimeData, map_key: str, floor_plan: FloorPlan, edit: RoomEdit
) -> None:
    """Send an edit to a resting robot, once, and wait for its map to show it.

    The command lock is held so that no clean starts between the checks and the
    edit, and let go before the readback, so that Stop never waits for that.
    """
    client = runtime.client
    transmitted = False

    def sent() -> None:
        nonlocal transmitted
        transmitted = True

    serial_number = runtime.session.info.serial_number
    async with runtime.cleaning_plans.control.external_command(serial_number):
        if await _async_busy(runtime):
            raise RoomEditError("robot_busy")
        if _outlines(_shown_floor(runtime, map_key)) != _outlines(floor_plan):
            raise RoomEditError("map_changed")
        try:
            await client.async_send_room_edit(floor_plan, edit, on_transmitted=sent)
        except MaticError as err:
            if not transmitted:
                raise RoomEditError("not_sent") from err
            # The robot may have taken it; the readback decides.
    try:
        await client.async_confirm_room_edit(floor_plan, edit)
    except MaticError as err:
        raise RoomEditError("room_unconfirmed") from err
    finally:
        await runtime.session.heartbeat.async_reread_floor_plan()


async def _async_busy(runtime: MaticRuntimeData) -> bool:
    """Whether a clean starts or runs, or one that ended still waits for its result.

    The robot reports a clean by room, so a room that goes would lose it.
    """
    serial_number = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    if (
        runtime.photo_tours.running
        or plans.control.lock(serial_number).locked()
        or plans.control.stop_pending(serial_number)
        or plans.ledger.active_run_id(serial_number) is not None
        or plans.ledger.pending_native_reconciliation(serial_number) is not None
    ):
        return True
    try:
        return not at_rest(await runtime.client.async_get_state())
    except MaticError as err:
        raise RoomEditError("not_sent") from err


def _crossings(room: Room, start: Point, end: Point) -> int:
    """Count the walls of a room that a line goes through."""

    def side(a: Point, b: Point, at: Point) -> bool:
        return (b[0] - a[0]) * (at[1] - a[1]) - (b[1] - a[1]) * (at[0] - a[0]) > 0

    corners = room.boundary
    return sum(
        side(start, end, a) != side(start, end, b)
        and side(a, b, start) != side(a, b, end)
        for a, b in zip(corners, (*corners[1:], corners[0]), strict=True)
    )


def _adjacent(rooms: tuple[Room, ...]) -> bool:
    """Whether every room can be reached from the first through adjacent ones."""
    waiting, apart = [rooms[0]], set(rooms[1:])
    while waiting:
        room = waiting.pop()
        found = {other for other in apart if _gap(room, other) <= ADJACENT_METERS}
        apart -= found
        waiting += found
    return not apart


def _gap(room: Room, other: Room) -> float:
    """Return the distance between two outlines, at the corners of either."""
    return min(_corner_gap(room, other), _corner_gap(other, room))


def _corner_gap(room: Room, other: Room) -> float:
    corners = np.array(room.boundary)
    starts = np.array(other.boundary)
    edges = np.roll(starts, -1, axis=0) - starts
    lengths = np.maximum((edges**2).sum(axis=1), 1e-12)
    nearest = math.inf
    for start, edge, length in zip(starts, edges, lengths, strict=True):
        along = np.clip((corners - start) @ edge / length, 0, 1)
        gaps = corners - start - along[:, None] * edge
        nearest = min(nearest, float((gaps**2).sum(axis=1).min()))
    return math.sqrt(nearest)
