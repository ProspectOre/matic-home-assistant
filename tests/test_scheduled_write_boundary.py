"""A scheduled start is uncertain only after reaching the transport write."""

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.managed_dispatch import (
    ScheduleContext,
    async_dispatch_leg_command,
    mark_scheduled_dispatch,
    scheduled_transmission_callback,
)
from custom_components.matic_robot.plan_model import CleaningRoom
from tests.session_fakes import FakeRobot

ROOM = CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard")


async def test_preflight_refusal_does_not_mark_a_scheduled_attempt():
    context = ScheduleContext()
    call = type("Call", (), {"context": context})()
    robot = FakeRobot()

    async def refuse(_command):
        raise ServiceValidationError("Map changed", translation_key="area_map_changed")

    with pytest.raises(ServiceValidationError):
        await async_dispatch_leg_command(
            robot.port(start=refuse),
            [ROOM],
            7,
            floor_token="floor",
            on_dispatch=lambda: mark_scheduled_dispatch(call),
            on_transmitted=scheduled_transmission_callback(call),
        )
    assert not context.attempted
    assert not context.sent


@pytest.mark.parametrize("attempted", [False, True])
@pytest.mark.parametrize("error_type", ["connection", "timeout"])
@pytest.mark.parametrize("wrapped", [False, True])
async def test_channel_failure_defers_only_before_write(
    monkeypatch, attempted, error_type, wrapped
):
    from unittest.mock import AsyncMock

    from homeassistant.exceptions import HomeAssistantError

    from custom_components.matic_robot.client import CannotConnectError
    from custom_components.matic_robot.client.exceptions import RequestTimeoutError
    from custom_components.matic_robot.managed_run import RobotConnectionLostError

    error = CannotConnectError if error_type == "connection" else RequestTimeoutError
    context = ScheduleContext()
    call = type("Call", (), {"context": context})()

    async def start(command):
        if attempted:
            command.on_attempted()
        if wrapped:
            raise HomeAssistantError("command failed") from error("channel failed")
        raise error("channel failed")

    monkeypatch.setattr(
        "custom_components.matic_robot.managed_dispatch._async_recover_managed_dispatch_identity",
        AsyncMock(return_value=(None, None)),
    )
    expected = (
        (HomeAssistantError if wrapped else error)
        if attempted
        else RobotConnectionLostError
    )
    with pytest.raises(expected) as caught:
        await async_dispatch_leg_command(
            FakeRobot().port(start=start),
            [ROOM],
            7,
            floor_token="floor",
            on_dispatch=lambda: mark_scheduled_dispatch(call),
            on_transmitted=scheduled_transmission_callback(call),
        )
    assert context.attempted is attempted
    assert not context.sent
    if not attempted:
        assert not caught.value.sent


@pytest.mark.parametrize("tracked", [False, True])
async def test_write_attempt_precedes_send_and_success_precedes_transmission(
    monkeypatch,
    tracked,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.exceptions import RequestTimeoutError
    from tests.client.test_api_paths import _OpenMethod, _Stream

    events = []

    class FailedStream(_Stream):
        async def send_message(self, request, *, end):
            events.append("write")
            raise TimeoutError

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(FailedStream())),
    )
    with pytest.raises(RequestTimeoutError):
        await client._connection._async_send_user_payload(
            b"payload",
            command_name="START_COVERAGE",
            on_attempted=(lambda: events.append("attempted")) if tracked else None,
            on_transmitted=lambda: events.append("sent"),
        )
    assert events == (["attempted", "write"] if tracked else ["write"])


def test_dispatch_options_include_attempt_callback_only_when_requested():
    from unittest.mock import Mock

    from custom_components.matic_robot.client.command_dispatch import dispatch_options

    attempted = Mock()
    assert "on_attempted" not in dispatch_options(None, None)
    assert (
        dispatch_options(None, None, on_attempted=attempted)["on_attempted"]
        is attempted
    )


async def test_unscheduled_write_attempt_needs_no_schedule_callback(monkeypatch):
    from unittest.mock import AsyncMock

    async def failed_start(_command):
        raise ValueError("write failed")

    robot = FakeRobot()
    robot.on_start = failed_start
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_dispatch._async_recover_managed_dispatch_identity",
        AsyncMock(return_value=(None, None)),
    )
    with pytest.raises(ValueError, match="write failed"):
        await async_dispatch_leg_command(robot.port(), [ROOM], 7, floor_token="floor")
    assert len(robot.started) == 1
