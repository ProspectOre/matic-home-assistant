"""Check native refill times before plan starts and photo trips."""

from datetime import UTC, datetime, timedelta

import pytest

from custom_components.matic_robot.client.schedule_edits import _stored
from custom_components.matic_robot.client.schedule_messages import (
    ScheduleKind,
    decode_refill_schedule,
)
from custom_components.matic_robot.native_schedules import refill_near
from tests.client.test_refill_schedule_timing import event


def stored(payload):
    return _stored(ScheduleKind.REFILL, b"synthetic-key", payload)


@pytest.mark.parametrize("offset", [-2, 0, 2, 3])
def test_unknown_fields_keep_readable_timing_without_enabling_edits(offset):
    now = datetime(2026, 12, 7, 9, tzinfo=UTC)
    item = stored(event(minute=540 + offset))
    assert decode_refill_schedule(event(minute=540 + offset)) is None
    assert item.schedule is None
    assert not item.editable
    assert refill_near((item,), "UTC", now, timedelta(minutes=2)) is (offset <= 2)


@pytest.mark.parametrize(
    ("options", "blocks"),
    [
        ({"enabled": 0}, False),
        ({"enabled": 0, "minute": None}, False),
        ({"days": (), "minute": None}, False),
        ({"days": ()}, False),
        ({"minute": None}, True),
        ({"enabled": None}, True),
        ({"enabled": 2}, True),
        ({"minute": 1440}, True),
    ],
)
def test_photo_tours_hold_only_when_a_refill_could_not_be_placed(options, blocks):
    now = datetime(2026, 12, 7, 9, tzinfo=UTC)
    item = stored(event(**options))
    assert (
        refill_near((item,), "UTC", now, timedelta(minutes=2), require_known=True)
        is blocks
    )
    assert not refill_near((item,), "UTC", now, timedelta(minutes=2)) or blocks


def test_unknown_payload_holds_only_when_timing_is_required():
    now = datetime(2026, 12, 7, 9, tzinfo=UTC)
    item = stored(b"\xff")
    assert not refill_near((item,), "UTC", now, timedelta(minutes=2))
    assert refill_near((item,), "UTC", now, timedelta(minutes=2), require_known=True)


@pytest.mark.parametrize("require_known", [False, True])
def test_a_known_enabled_refill_with_no_time_is_only_a_photo_hold(require_known):
    now = datetime(2026, 12, 7, 9, tzinfo=UTC)
    item = stored(event(minute=1440, extra=False))
    assert item.schedule is not None
    assert (
        refill_near(
            (item,), "UTC", now, timedelta(minutes=2), require_known=require_known
        )
        is require_known
    )
