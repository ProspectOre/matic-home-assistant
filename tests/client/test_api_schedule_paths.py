"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

from uuid import UUID

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client.cleaning_schedule import (
    _schedule_room_ids,
    decode_schedule,
)
from custom_components.matic_robot.client.cleaning_session import (
    decode_cleaning_session,
)
from custom_components.matic_robot.client.telemetry_fields import decode_text_field
from custom_components.matic_robot.client.wire import (
    WireFieldBudgetExceeded,
)
from tests.client.api_path_fakes import _schedule_block
from tests.wire_builders import _bfield, _vfield


def test_decode_text_field_rejects_non_bytes_payloads() -> None:
    assert decode_text_field(None, 1) is None
    assert decode_text_field(_bfield(1, b"x" * 513), 1) is None


@pytest.mark.parametrize(
    ("marker", "expected"),
    [
        (_bfield(8, b""), True),
        (_bfield(9, b""), False),
        (_bfield(10, b""), None),
        (_bfield(11, b""), None),
        (b"", None),
        (_vfield(3, 1), True),
        (_vfield(3, 0), False),
        (_vfield(3, 2), None),
        (_bfield(3, b""), None),
        (_vfield(3, 1) + _vfield(3, 0), None),
        (_vfield(3, 1) + _bfield(9, b""), False),
        (_vfield(3, 1) + _bfield(10, b""), None),
        (_bfield(8, b"") + _bfield(9, b""), None),
        (_bfield(8, b"") + _bfield(8, b""), None),
        (_vfield(8, 1), None),
        (_bfield(9, _bfield(1, b"")), None),
    ],
)
def test_decode_schedule_reads_native_enabled_markers(marker, expected) -> None:
    weekly = _bfield(1, _vfield(2, 1)) + _bfield(3, _vfield(1, 510))
    schedule = decode_schedule(_bfield(1, weekly) + marker)
    assert schedule is not None
    assert schedule.enabled is expected
    # The legacy enabled bool must never be exposed as room ordering.
    assert schedule.ordered is None


def test_decode_schedule_reads_room_ids_from_per_room_blocks() -> None:
    blocks = b"".join(
        _bfield(1, _schedule_block(room, other))
        for room, other in ((1, 11), (1, 12), (2, 13), (2, 14))
    )
    # A block without a room target and a container that is not a message are
    # skipped rather than discarding the schedule.
    blocks += _bfield(1, _bfield(6, b""))
    weekly = _bfield(1, _vfield(2, 1)) + _bfield(3, _vfield(1, 510))
    payload = _bfield(1, weekly) + _bfield(7, b"\xff") + _bfield(7, blocks)

    schedule = decode_schedule(payload)

    assert schedule is not None
    assert schedule.room_ids == (str(UUID(int=1)), str(UUID(int=2)))


@pytest.mark.parametrize("goal_field", [1, 2])
def test_schedule_room_ids_fit_a_whole_floor_of_room_blocks(goal_field) -> None:
    # Eight blocks per room, as observed, for seventeen rooms; the last block's
    # room ID is malformed and is skipped.
    blocks = b"".join(
        _bfield(goal_field, _schedule_block(index // 8 + 1, index))
        for index in range(136)
    )
    blocks += _bfield(goal_field, _bfield(7, _bfield(3, _bfield(3, b"\x09"))))
    weekly = _bfield(1, _vfield(2, 1)) + _bfield(3, _vfield(1, 510))

    schedule = decode_schedule(_bfield(1, weekly) + _bfield(7, blocks))

    assert schedule is not None
    assert schedule.room_ids == tuple(str(UUID(int=room)) for room in range(1, 18))
    assert schedule.ordered is (goal_field == 1)


@pytest.mark.parametrize(
    "goals",
    [
        _vfield(7, 1),
        _bfield(7, b"\xff"),
        _bfield(7, _vfield(1, 1)),
        _bfield(7, _bfield(1, b"") + _bfield(2, b"")),
        _bfield(7, _bfield(3, b"")),
    ],
)
def test_schedule_ordering_rejects_unknown_or_conflicting_goals(goals) -> None:
    weekly = _bfield(1, _vfield(2, 1)) + _bfield(3, _vfield(1, 510))
    schedule = decode_schedule(_bfield(1, weekly) + _bfield(8, b"") + goals)
    assert schedule is not None
    assert schedule.enabled is True
    assert schedule.ordered is None


def test_schedule_room_ids_bound_distinct_rooms(monkeypatch) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.client.cleaning_schedule._SCHEDULE_MAX_UUIDS",
        1,
    )
    payload = _bfield(
        7, _bfield(1, _schedule_block(1, 11)) + _bfield(1, _schedule_block(2, 12))
    )
    with pytest.raises(DecodeError, match="too many room identifiers"):
        _schedule_room_ids(payload)


def test_schedule_room_ids_share_the_schedule_field_budget(monkeypatch) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.client.cleaning_schedule._SCHEDULE_ROOM_MAX_FIELDS",
        1024,
    )
    too_many_blocks = _bfield(7, _bfield(1, b"") * 1100)
    with pytest.raises(WireFieldBudgetExceeded):
        _schedule_room_ids(too_many_blocks)

    wide_block = _vfield(1, 0) + _vfield(2, 0) + _vfield(3, 0) + _vfield(4, 0)
    too_wide_blocks = _bfield(7, _bfield(1, wide_block) * 300)
    with pytest.raises(WireFieldBudgetExceeded):
        _schedule_room_ids(too_wide_blocks)


def test_decode_cleaning_session_rejects_malformed_summaries() -> None:
    assert decode_cleaning_session(_bfield(5, b"\x0a\xff")) is None


def test_decode_cleaning_session_skips_unusable_room_entries() -> None:
    rooms_group = (
        _vfield(2, 1)
        + _bfield(1, _vfield(1, 1))
        + _bfield(1, _bfield(2, b""))
        + _bfield(1, _bfield(2, _bfield(3, b"Hallway")))
    )
    summary = (
        _bfield(3, _bfield(1, _vfield(1, 1_700_000_000)))
        + _bfield(4, _bfield(1, _vfield(1, 1_700_000_600)))
        + _bfield(6, rooms_group)
    )

    session = decode_cleaning_session(_bfield(5, summary))
    assert session is not None
    assert session.rooms == ("Hallway",)
    assert session.room_durations == ()
    assert session.duration_seconds == 600
