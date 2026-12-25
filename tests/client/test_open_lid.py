"""What an open lid says about the robot."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.models import (
    RobotActivity,
    RobotOperationalState,
)
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire

OPEN = (101, 119, 212)


def _report(states: tuple[int, ...], *errors: int) -> RobotOperationalState:
    return decode_operational_state(
        KabukiOutputWire(states=states, errors=errors).SerializeToString()
    )


def test_a_clean_with_the_lid_open_shows_paused_and_keeps_its_task() -> None:
    state = _report(OPEN, 207)
    assert state.shown_activity is RobotActivity.PAUSED
    assert state.activity is RobotActivity.CLEANING
    assert state.native_session_activity() is True
    assert (state.alert, state.alerts) == ("lid_open", ("lid_open",))


@pytest.mark.parametrize(
    ("states", "errors", "shown"),
    [
        (OPEN, (), RobotActivity.CLEANING),
        ((*OPEN, 131), (207,), RobotActivity.CLEANING),
        ((107, 119), (207,), RobotActivity.CHARGING),
        ((), (207,), RobotActivity.ERROR),
    ],
)
def test_only_a_lid_that_stops_a_clean_shows_paused(states, errors, shown) -> None:
    assert _report(states, *errors).shown_activity is shown


@pytest.mark.parametrize(
    ("errors", "alert"),
    [((206, 207), "bag_full"), ((207, 304), "lid_open"), ((304,), "unknown")],
)
def test_a_bag_alert_comes_before_the_lid(errors: tuple[int, ...], alert: str) -> None:
    assert _report(OPEN, *errors).alert == alert


@pytest.mark.parametrize(
    ("states", "errors", "stopped"),
    [
        ((101, 212), (207,), True),
        ((101, 212), (207, 326), False),
        ((101, 212), (326,), False),
        (OPEN, (207,), False),
        ((107,), (207,), False),
    ],
)
def test_only_the_lid_leaves_the_end_open(states, errors, stopped) -> None:
    assert _report(states, *errors).stopped_by_lid is stopped
