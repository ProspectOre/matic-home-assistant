"""A robot waiting in front of its dock is still on its way home."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.paused_returns import PausedReturns
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire

DRIVING = (104, 105, 212)
WAITING = (105, 212)


class _Robot:
    """Reports in order, with a clock the test moves."""

    def __init__(self) -> None:
        self.now = 0.0
        self._returns = PausedReturns(lambda: self.now)

    def report(self, *codes: int) -> RobotActivity:
        payload = KabukiOutputWire(states=codes).SerializeToString()
        return self._returns.observe(decode_operational_state(payload)).activity


def test_a_wait_in_front_of_the_dock_is_still_a_return() -> None:
    """The codes and times of one return recorded on firmware v189.8."""
    robot = _Robot()
    assert robot.report(119, 212) is RobotActivity.CLEANING
    # The clean has ended, and nothing drives home yet.
    assert robot.report(*WAITING) is RobotActivity.READY
    assert robot.report(*DRIVING) is RobotActivity.RETURNING
    for robot.now in (77.0, 197.0):
        assert robot.report(*WAITING) is RobotActivity.RETURNING
    assert robot.report(*DRIVING) is RobotActivity.RETURNING
    assert robot.report(105, 107, 212) is RobotActivity.CHARGING
    # The next stop off the dock is not that return.
    assert robot.report(*WAITING) is RobotActivity.READY


@pytest.mark.parametrize(
    "stayed", [(109, 212), (105, 109, 212), (105, 223, 212), (212,)]
)
def test_a_robot_that_stays_put_is_idle(stayed: tuple[int, ...]) -> None:
    robot = _Robot()
    robot.report(*DRIVING)
    assert robot.report(*stayed) is RobotActivity.READY
    assert robot.report(*WAITING) is RobotActivity.READY


def test_a_pause_or_a_new_clean_ends_the_return() -> None:
    for codes, activity in (
        ((105, 200, 212), RobotActivity.PAUSED),
        ((105, 119, 212), RobotActivity.CLEANING),
    ):
        robot = _Robot()
        robot.report(*DRIVING)
        assert robot.report(*codes) is activity
        assert robot.report(*WAITING) is RobotActivity.READY


def test_a_robot_that_never_drives_on_is_idle_again() -> None:
    robot = _Robot()
    robot.report(*DRIVING)
    robot.now = 300.0
    assert robot.report(*WAITING) is RobotActivity.RETURNING
    robot.now = 300.1
    assert robot.report(*WAITING) is RobotActivity.READY


def test_a_robot_stuck_on_its_way_home_shows_its_problem() -> None:
    returns = PausedReturns(lambda: 0.0)
    driving = decode_operational_state(
        KabukiOutputWire(states=DRIVING).SerializeToString()
    )
    returns.observe(driving)
    stuck = replace(driving, state_codes=WAITING, returning=False, error_codes=(7,))
    assert returns.observe(stuck).activity is RobotActivity.ERROR
    # Once it is freed it stands there, and no longer drives home by itself.
    freed = replace(stuck, error_codes=())
    assert returns.observe(freed).activity is RobotActivity.READY
