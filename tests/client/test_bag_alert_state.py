"""What a full bag does and doesn't say about the clean behind it."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.models import RobotOperationalState


def _parked(*errors: int, paused: bool = False) -> RobotOperationalState:
    return RobotOperationalState(
        battery_percentage=60,
        state_codes=(109, 212),
        error_codes=errors,
        charging_idle=False,
        charging=False,
        low_charge=False,
        paused=paused,
        cleaning=paused,
        returning=False,
    )


@pytest.mark.parametrize(
    ("errors", "cleared", "active"),
    [
        ((206,), True, False),
        ((205, 206, 220), True, False),
        ((206,), False, None),
        ((206, 999), True, None),
        ((), True, False),
        ((), False, None),
    ],
)
def test_a_known_alert_leaves_the_robots_own_answer_about_its_clean(
    errors: tuple[int, ...], cleared: bool, active: bool | None
) -> None:
    state = _parked(*errors)

    assert state.native_session_activity(identity_cleared=cleared) is active


def test_a_clean_paused_by_a_full_bag_is_still_a_clean() -> None:
    state = _parked(206, paused=True)

    assert state.native_session_activity(identity_cleared=True) is True
    assert state.halting_bag_codes == (206,)
