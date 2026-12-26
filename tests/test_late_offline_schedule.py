"""A scheduled start that becomes unavailable before sending can wait."""

from types import SimpleNamespace
from uuid import UUID

import pytest

from custom_components.matic_robot.managed_dispatch import ScheduleContext
from custom_components.matic_robot.robot_commands import CleanRooms, RobotCommands
from custom_components.matic_robot.run_control import RunControl
from custom_components.matic_robot.scheduled_start import ScheduledStartDeferred
from custom_components.matic_robot.service_execution import _async_start
from tests.test_entities import _entry


def _command(on_transmitted=None):
    return CleanRooms(
        rooms=("Kitchen",),
        cleaning_mode="vacuum",
        coverage="quick",
        ordered=False,
        motion_token=1,
        session_id=UUID("33333333-3333-4333-8333-333333333333"),
        floor_token="floor",
        on_transmitted=on_transmitted,
    )


async def test_late_offline_scheduled_start_is_deferred(hass) -> None:
    entry = _entry()
    commands = RobotCommands(hass, entry, "vacuum.test")
    context = ScheduleContext()
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def run(_started):
        # The robot became unavailable after the schedule's initial check.
        entry.runtime_data.session.error.set(ConnectionError("unreachable"))
        context.attempted = True
        await commands.async_start_plan_leg(_command(context.mark_sent))
        return "run"

    with pytest.raises(ScheduledStartDeferred) as error:
        await _async_start(hass, SimpleNamespace(control=RunControl(None)), call, run)
    assert error.value.reason == "robot_unavailable"
    assert not context.sent
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()


async def test_unscheduled_offline_start_still_sends_nothing(hass) -> None:
    entry = _entry()
    entry.runtime_data.session.error.set(ConnectionError("unreachable"))
    await RobotCommands(hass, entry, "vacuum.test").async_start_plan_leg(_command())
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()
