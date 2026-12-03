"""Privacy-safe client queue snapshots from synthetic goal sequences."""

from __future__ import annotations

from unittest.mock import patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    QueueChangeError,
)
from custom_components.matic_robot.client.coverage_goals import CoveragePlanGoal
from custom_components.matic_robot.client.queue_snapshot import (
    _visits,
    decode_queue_snapshot,
)

CURRENT = "11111111-1111-4111-8111-111111111111"
NEXT = "22222222-2222-4222-8222-222222222222"


def _goal(region: str, *, setting: int = 1, mode: int = 0) -> CoveragePlanGoal:
    return CoveragePlanGoal("synthetic-round", (region, setting, 0, mode, 0))


@pytest.mark.parametrize(
    ("goals", "expected_mode", "expected_setting"),
    [
        ((_goal(CURRENT),), CleaningMode.VACUUM, CoverageSetting.OPTIMAL),
        (
            (_goal(CURRENT, mode=0), _goal(CURRENT, mode=1)),
            CleaningMode.BOTH,
            CoverageSetting.OPTIMAL,
        ),
        ((_goal(CURRENT, mode=2),), None, CoverageSetting.OPTIMAL),
        (
            (_goal(CURRENT, mode=0), _goal(CURRENT, mode=2)),
            None,
            CoverageSetting.OPTIMAL,
        ),
        ((_goal(CURRENT, setting=5),), CleaningMode.VACUUM, None),
        (
            (_goal(CURRENT, setting=1), _goal(CURRENT, setting=5)),
            CleaningMode.VACUUM,
            None,
        ),
        (
            (_goal(CURRENT, setting=0), _goal(CURRENT, setting=1)),
            CleaningMode.VACUUM,
            None,
        ),
    ],
)
def test_snapshot_projects_only_known_consistent_room_settings(
    goals, expected_mode, expected_setting
):
    with patch(
        "custom_components.matic_robot.client.queue_snapshot.coverage_plan_goals",
        return_value=goals,
    ):
        snapshot = decode_queue_snapshot(b"synthetic", current_region_id=CURRENT)

    assert snapshot.current_region_id == CURRENT
    assert len(snapshot.rooms) == 1
    assert snapshot.rooms[0].region_id == CURRENT
    assert snapshot.rooms[0].cleaning_mode is expected_mode
    assert snapshot.rooms[0].coverage_setting is expected_setting


def test_snapshot_keeps_contiguous_repeated_goals_in_one_visit():
    goals = (_goal(CURRENT), _goal(CURRENT), _goal(NEXT))
    with patch(
        "custom_components.matic_robot.client.queue_snapshot.coverage_plan_goals",
        return_value=goals,
    ):
        snapshot = decode_queue_snapshot(b"synthetic", current_region_id=CURRENT)

    assert [room.region_id for room in snapshot.rooms] == [CURRENT, NEXT]


def test_snapshot_starts_from_the_current_room_last_visit():
    goals = (_goal(CURRENT), _goal(NEXT), _goal(CURRENT))
    with patch(
        "custom_components.matic_robot.client.queue_snapshot.coverage_plan_goals",
        return_value=goals,
    ):
        snapshot = decode_queue_snapshot(b"synthetic", current_region_id=CURRENT)

    assert [room.region_id for room in snapshot.rooms] == [CURRENT]


def test_snapshot_requires_a_remaining_visit():
    with pytest.raises(DecodeError, match="no remaining room visits"):
        _visits(())


def test_snapshot_rejects_a_current_room_absent_from_the_remaining_visits():
    with (
        patch(
            "custom_components.matic_robot.client.queue_snapshot.coverage_plan_goals",
            return_value=(_goal(NEXT),),
        ),
        pytest.raises(QueueChangeError, match="current_room_unknown"),
    ):
        decode_queue_snapshot(b"synthetic", current_region_id=CURRENT)
