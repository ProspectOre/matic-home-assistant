"""A scheduled plan waits for positive idle evidence before creating a run."""

from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import MaticError, MaticHermesClient
from custom_components.matic_robot.scheduled_start import ScheduledStartDeferred
from tests.test_plan_schedules import MINUTE, NINE, Robot
from tests.test_plan_schedules import robot as robot
from tests.test_plan_schedules import utc as utc


@pytest.mark.parametrize(
    ("obstacle", "reason"),
    [
        ("active", "robot_busy"),
        ("changed", "robot_busy"),
        ("unreadable", "robot_unavailable"),
        ("offline", "robot_unavailable"),
    ],
)
async def test_native_guard_waits_before_creating_runs(
    robot: Robot, obstacle: str, reason: str
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.schedules.async_read = robot.refills
    robot.entry.runtime_data.client = client
    identity = AsyncMock(return_value=b"")
    activity = AsyncMock(return_value=False)
    client.async_get_cleaning_session_identity = identity
    client.async_get_active_cleaning_session_state = activity
    if obstacle == "active":
        activity.return_value = True
    elif obstacle == "changed":
        identity.side_effect = [b"", b"other"] * 3
    elif obstacle == "unreadable":
        activity.return_value = None
    else:
        identity.side_effect = MaticError
    # The dispatch guard would reject this run after its ledger and events.
    robot.refusal = ScheduledStartDeferred(reason)
    for minute in range(3):
        await robot.at(NINE + minute * MINUTE)
        assert robot.schedules.waiting == {"s-1": reason}
    assert robot.calls == []
    assert robot.schedules.all[0].last is None
    robot.refusal = None
    activity.return_value = False
    identity.side_effect = None
    last = await robot.at(NINE + 5 * MINUTE)
    assert last.result == "started"
    assert len(robot.calls) == 1
