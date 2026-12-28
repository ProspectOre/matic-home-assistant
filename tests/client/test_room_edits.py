"""Merging, splitting and deleting rooms: exact messages and what confirms them.

The messages are built by hand from the fields the app's own encoder writes.
None was recorded from a robot.
"""

from __future__ import annotations

from dataclasses import replace
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest

from custom_components.matic_robot.client import (
    DeleteRoom,
    FloorPlan,
    MaticHermesClient,
    MergeRooms,
    Room,
    RoomEdit,
    SplitRoom,
    room_edits,
)
from custom_components.matic_robot.client.exceptions import RequestTimeoutError


def _room(number: int, name: str) -> Room:
    return Room(f"room_{number}", name, str(UUID(int=number)), b"", ())


KITCHEN, DINING, HALL = _room(7, "Kitchen"), _room(8, "Dining"), _room(9, "Hall")
PLAN = FloorPlan(42, str(UUID(int=1)), b"", (KITCHEN, DINING, HALL))
MERGE = MergeRooms((KITCHEN, DINING), "Test")
SPLIT = SplitRoom(KITCHEN, (1.5, 0.0), (1.5, -2.0))
DELETE = DeleteRoom(KITCHEN)

# Mission 42 and partition 1, as in the app's rename.
FLOOR = "0a05152a000000220d0a0b1209110100000000000000"


def _reference(tag: str, room: int) -> str:
    return f"{tag}0d120b120911{room:02x}00000000000000"


@pytest.mark.parametrize(
    ("edit", "action"),
    [
        (
            MERGE,
            "3226" + "1a06120454657374" + _reference("22", 7) + _reference("22", 8),
        ),
        # A coordinate that is 0 is left out.
        (
            SPLIT,
            "3a24"
            + _reference("0a", 7)
            + "1213"
            + "0a050d0000c03f"
            + "120a0d0000c03f15000000c0",
        ),
        (DELETE, "420f" + _reference("0a", 7)),
    ],
)
async def test_each_edit_is_the_apps_message_sent_once(
    edit: RoomEdit, action: str
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_channel_payload = sent = AsyncMock()
    await client.async_send_room_edit(PLAN, edit)
    sent.assert_awaited_once()
    channel, payload = sent.await_args.args
    assert (channel, payload.hex()) == ("rename_area_command", FLOOR + action)


@pytest.mark.parametrize(
    ("edit", "rooms", "shown"),
    [
        (MERGE, (HALL, _room(10, "Test")), True),
        (MERGE, (HALL, replace(KITCHEN, name="Test")), True),
        (MERGE, (HALL, _room(10, "Kitchen")), False),
        (MERGE, (KITCHEN, DINING, replace(HALL, name="Test")), False),
        (MERGE, (KITCHEN, replace(DINING, name="Test")), False),
        (SPLIT, (DINING, HALL, _room(10, "Kitchen"), _room(11, "")), True),
        (SPLIT, PLAN.rooms, False),
        (DELETE, (DINING, HALL), True),
        (DELETE, (KITCHEN, HALL), False),
        (DELETE, PLAN.rooms, False),
    ],
)
def test_an_edit_shows_only_on_the_map_it_makes(
    edit: RoomEdit, rooms: tuple[Room, ...], shown: bool
) -> None:
    after = replace(PLAN, rooms=rooms)
    assert room_edits.room_edit_shown(PLAN, edit, after) is shown
    another_floor = replace(after, mission_id=43)
    assert not room_edits.room_edit_shown(PLAN, edit, another_floor)
    incomplete = replace(after, room_inventory_complete=False)
    assert not room_edits.room_edit_shown(PLAN, edit, incomplete)


async def test_an_edit_waits_for_the_map_to_show_it() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    after = replace(PLAN, rooms=(DINING, HALL))
    client.async_get_floor_plan = AsyncMock(side_effect=[PLAN, after])
    with patch.object(room_edits, "_READBACK_INTERVAL_SECONDS", 0):
        await client.async_confirm_room_edit(PLAN, DELETE)
        client.async_get_floor_plan = AsyncMock(return_value=PLAN)
        with (
            patch.object(room_edits, "_READBACK_TIMEOUT_SECONDS", 0.05),
            pytest.raises(RequestTimeoutError, match="room edit"),
        ):
            await client.async_confirm_room_edit(PLAN, DELETE)
    client.async_get_floor_plan.assert_awaited_with(expected_mission_id=42)
