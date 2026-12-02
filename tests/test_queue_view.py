"""Safe room labels and settings in the live queue projection."""

from types import SimpleNamespace

from custom_components.matic_robot.client import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import Room
from custom_components.matic_robot.client.queue_snapshot import QueueRoom
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.queue_view import _managed_rows, _robot_rows

CURRENT = "11111111-1111-4111-8111-111111111111"
NEXT = "22222222-2222-4222-8222-222222222222"
LAST = "33333333-3333-4333-8333-333333333333"


def _room(identity: str, label: str, room_id: str) -> Room:
    return Room(room_id, label, identity, bytes.fromhex(identity.replace("-", "")), ())


def test_robot_queue_maps_wire_ids_to_private_room_labels_and_settings():
    rooms = {
        room.protocol_id: room
        for room in (
            _room(CURRENT, "Room A", "room_1"),
            _room(NEXT, "Room B", "room_2"),
        )
    }
    visits = (
        QueueRoom(CURRENT, CleaningMode.MOP, CoverageSetting.OPTIMAL),
        QueueRoom(NEXT, CleaningMode.VACUUM, CoverageSetting.QUICK),
    )

    rows = _robot_rows(visits, rooms, "room_1")

    assert [row["name"] for row in rows] == ["Room A", "Room B"]
    assert [row["position"] for row in rows] == ["current", "waiting"]
    assert rows[0]["cleaning_mode"] == "mop"
    assert rows[1]["coverage_setting"] == "quick"


def test_robot_queue_refuses_unmapped_region_ids():
    rows = _robot_rows(
        (QueueRoom(LAST, None, None),),
        {CURRENT: _room(CURRENT, "Room A", "room_1")},
        "room_1",
    )

    assert rows == []


def test_executor_fallback_starts_at_current_unsettled_room_and_keeps_settings():
    checkpoint = SimpleNamespace(
        cleaning_rooms=lambda: [
            CleaningRoom("old", "Old", "vacuum", "quick"),
            CleaningRoom("room_2", "Current", "mop", "standard"),
            CleaningRoom("room_3", "Next", "vacuum", "heavy_duty"),
        ],
        completed_room_ids=frozenset({"old"}),
        settled_room_ids=frozenset(),
    )
    run = SimpleNamespace(live_checkpoint=checkpoint)
    rooms = {
        "room_2": _room(NEXT, "Current", "room_2"),
        "room_3": _room(LAST, "Next", "room_3"),
    }

    rows = _managed_rows(run, rooms, "room_2")

    assert [row["room_id"] for row in rows] == ["room_2", "room_3"]
    assert [row["position"] for row in rows] == ["current", "waiting"]
    assert [row["cleaning_mode"] for row in rows] == ["mop", "vacuum"]


def test_executor_fallback_does_not_guess_when_current_room_is_not_in_plan():
    checkpoint = SimpleNamespace(
        cleaning_rooms=lambda: [CleaningRoom("room_1", "A", "vacuum", "standard")],
        completed_room_ids=frozenset(),
        settled_room_ids=frozenset(),
    )

    assert (
        _managed_rows(SimpleNamespace(live_checkpoint=checkpoint), {}, "room_2") == []
    )
