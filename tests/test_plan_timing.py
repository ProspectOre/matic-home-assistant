"""Untrusted timing data cannot turn a stop decision into an exception."""

import pytest

from custom_components.matic_robot.plan_records import ActivePlan
from custom_components.matic_robot.plan_timing import (
    _estimated_progress,
    smart_stop_finishes_target,
)


@pytest.mark.parametrize(
    "expected",
    [True, False, float("nan"), float("inf"), -float("inf"), 0, -1, "100", None],
)
def test_progress_rejects_invalid_expected_duration(expected):
    active = ActivePlan.parse(
        {"plan_id": "plan", "room_id": "room", "active_elapsed_seconds": 50}
    )
    assert _estimated_progress(active, expected) is None


@pytest.mark.parametrize(
    ("threshold", "elapsed", "expected", "finish"),
    [
        (0, 0, None, True),
        (1, 50, None, False),
        (50, 49, 100, False),
        (50, 50, 100, True),
        (100, 99, 100, False),
        (100, 100, 100, True),
        (100, 120, 100, True),
        (100, 120, None, False),
    ],
)
def test_stop_checks_elapsed_room_time(threshold, elapsed, expected, finish):
    active = ActivePlan.parse(
        {"plan_id": "plan", "room_id": "room", "active_elapsed_seconds": elapsed}
    )
    progress = _estimated_progress(active, expected)
    assert smart_stop_finishes_target(threshold, progress) is finish
