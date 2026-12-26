"""Native history results require time and retain room identities."""

import pytest

from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSessionRecord,
)
from custom_components.matic_robot.run_history import MAX_HISTORY_ROOMS, native_entry
from tests.test_run_history import _session


@pytest.mark.parametrize("duration", [None, 0])
def test_completed_native_room_without_positive_time_is_unknown(duration) -> None:
    session = _session(
        rooms=("Kitchen",),
        mode_results=(
            CleaningModeResult("Kitchen", "vacuum", "completed", duration, "room-1"),
        ),
        completed_rooms=("Kitchen",),
    )
    assert native_entry(CleaningSessionRecord(b"key", session))["rooms"] == [
        {"name": "Kitchen", "result": "unknown"}
    ]


def test_native_room_results_follow_id_when_names_are_shared() -> None:
    session = _session(
        rooms=("Kitchen",),
        mode_results=(
            CleaningModeResult("Kitchen", "vacuum", "completed", 20, "room-1"),
            CleaningModeResult("Kitchen", "vacuum", "partial", 10, "room-2"),
        ),
    )
    assert native_entry(CleaningSessionRecord(b"key", session))["rooms"] == [
        {"name": "Kitchen", "result": "completed"},
        {"name": "Kitchen", "result": "partial"},
    ]


def test_native_room_ids_are_bounded_even_when_names_are_shared() -> None:
    session = _session(
        rooms=("Kitchen",),
        mode_results=tuple(
            CleaningModeResult("Kitchen", "vacuum", "completed", 20, str(index))
            for index in range(MAX_HISTORY_ROOMS + 1)
        ),
    )
    assert (
        len(native_entry(CleaningSessionRecord(b"key", session))["rooms"])
        == MAX_HISTORY_ROOMS
    )
