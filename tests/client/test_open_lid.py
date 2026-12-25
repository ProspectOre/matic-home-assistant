"""What an open lid says about the robot."""

from __future__ import annotations

from dataclasses import replace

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


def test_a_clean_with_the_lid_open_is_paused_and_keeps_its_task() -> None:
    state = _report(OPEN, 207)
    assert state.activity is RobotActivity.PAUSED
    assert (state.held_by_lid, state.paused) == (True, False)
    assert state.native_session_activity() is True
    assert (state.alert, state.alerts) == ("lid_open", ("lid_open",))


def test_a_clean_paused_before_the_lid_opened_is_not_held_by_it() -> None:
    state = _report((*OPEN, 200), 207)
    assert state.activity is RobotActivity.PAUSED
    assert not state.held_by_lid


@pytest.mark.parametrize(
    ("states", "errors", "activity"),
    [
        (OPEN, (), RobotActivity.CLEANING),
        ((*OPEN, 131), (207,), RobotActivity.CLEANING),
        ((107, 119), (207,), RobotActivity.CHARGING),
        ((), (207,), RobotActivity.READY),
        ((), (207, 326), RobotActivity.ERROR),
    ],
)
def test_an_open_lid_pauses_only_a_clean_and_is_no_error(
    states, errors, activity
) -> None:
    assert _report(states, *errors).activity is activity


@pytest.mark.parametrize(
    ("lid_open", "cleared", "active"),
    [(True, False, None), (True, True, False), (False, False, False)],
)
def test_an_open_lid_does_not_say_that_the_task_ended(
    lid_open, cleared, active
) -> None:
    state = replace(_report((), 207), lid_open=lid_open)
    assert state.native_session_activity(identity_cleared=cleared) is active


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


def test_a_closed_lid_leaves_no_error_behind() -> None:
    """The confirmed codes keep 207 until the next sample."""
    closed = replace(_report((101, 212), 207), lid_open=False)
    assert closed.error_codes == (207,)
    assert closed.activity is RobotActivity.READY
    assert (closed.alert, closed.alerts) == ("none", ())
