"""Which drives read as a way home, by the state codes robots reported."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire


@pytest.mark.parametrize(
    ("states", "activity"),
    [
        # Between two parts of a clean, for 22 seconds.
        ([101, 119, 212], RobotActivity.CLEANING),
        ([101, 104, 119, 212], RobotActivity.CLEANING),
        # Home at the end of it, with the task flag still set.
        ([105, 119, 212, 223], RobotActivity.CLEANING),
        ([104, 105, 119, 212, 223], RobotActivity.RETURNING),
        ([104, 105, 107, 119, 212, 223], RobotActivity.RETURNING),
        # Home after a Stop.
        ([104, 105, 109, 212], RobotActivity.RETURNING),
        ([104, 105, 212], RobotActivity.RETURNING),
        # To a room it was sent to, then waiting there.
        ([104, 212], RobotActivity.RETURNING),
        ([104, 109, 212], RobotActivity.READY),
        ([109, 212], RobotActivity.READY),
        # To the sink, at any charge.
        ([104, 119, 212, 301], RobotActivity.HEADING_TO_SINK),
        ([104, 119, 206, 212, 301], RobotActivity.HEADING_TO_SINK),
        # Low on charge: never recorded, so it stays a way home.
        ([104, 119, 206, 212], RobotActivity.RETURNING),
    ],
)
def test_only_a_drive_home_or_to_a_place_reads_as_returning(
    states: list[int], activity: RobotActivity
) -> None:
    state = decode_operational_state(
        KabukiOutputWire(states=states).SerializeToString()
    )

    assert state.activity is activity
    assert state.returning is (activity is RobotActivity.RETURNING)


def test_a_drive_inside_a_clean_is_still_that_clean() -> None:
    state = decode_operational_state(
        KabukiOutputWire(states=[101, 104, 119, 212]).SerializeToString()
    )

    assert state.cleaning is True
    assert state.native_session_activity() is True
