"""A warning carried over from the dock is not what stopped the robot."""

import pytest

from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire
from custom_components.matic_robot.client.standing_errors import StandingErrors

CHARGING = 107
CLEANING = 119
STOPPED = (105, 223, 212)


def _observe(tracker: StandingErrors, states, errors=()):
    payload = KabukiOutputWire(states=states, errors=errors).SerializeToString()
    return tracker.observe(decode_operational_state(payload))


def _docked_twice(errors) -> StandingErrors:
    tracker = StandingErrors()
    for _ in range(2):
        _observe(tracker, [CHARGING], errors)
    return tracker


def test_a_code_from_the_dock_does_not_make_a_stopped_robot_failed() -> None:
    tracker = _docked_twice([323])
    assert _observe(tracker, [CLEANING], [323]).activity is RobotActivity.CLEANING

    stopped = _observe(tracker, STOPPED, [323])

    assert stopped.activity is RobotActivity.READY
    assert stopped.error_codes == (323,)
    assert stopped.native_session_activity(identity_cleared=True) is False


def test_a_code_dropped_for_a_moment_on_the_floor_still_stands() -> None:
    tracker = _docked_twice([323])
    assert _observe(tracker, STOPPED).activity is RobotActivity.READY
    assert _observe(tracker, STOPPED, [323]).activity is RobotActivity.READY


def test_one_docked_report_without_the_code_does_not_end_it() -> None:
    tracker = _docked_twice([323])
    for _ in range(2):
        missing = _observe(tracker, [CHARGING])
        assert missing.standing_error_codes == {323}
        assert _observe(tracker, [CHARGING], [323]).blocking_error_codes == ()
    assert _observe(tracker, STOPPED, [323]).activity is RobotActivity.READY


def test_reports_without_the_code_only_count_in_a_row() -> None:
    tracker = _docked_twice([323])
    _observe(tracker, [CHARGING])
    _observe(tracker, [CLEANING])
    _observe(tracker, [CHARGING])
    assert _observe(tracker, STOPPED, [323]).activity is RobotActivity.READY


def test_two_docked_reports_without_the_code_end_it() -> None:
    tracker = _docked_twice([323])
    for _ in range(2):
        _observe(tracker, [CHARGING])
    assert _observe(tracker, STOPPED, [323]).activity is RobotActivity.ERROR


@pytest.mark.parametrize("code", [205, 206, 220])
def test_a_code_with_a_known_meaning_never_stands(code: int) -> None:
    tracker = _docked_twice([code])
    assert _observe(tracker, STOPPED, [code]).activity is RobotActivity.ERROR


def test_one_docked_report_is_not_enough() -> None:
    tracker = StandingErrors()
    _observe(tracker, [CHARGING], [323])
    assert _observe(tracker, STOPPED, [323]).activity is RobotActivity.ERROR


def test_a_new_code_beside_a_standing_one_is_an_error() -> None:
    stopped = _observe(_docked_twice([323]), STOPPED, [323, 999])
    assert stopped.activity is RobotActivity.ERROR
    assert stopped.blocking_error_codes == (999,)
