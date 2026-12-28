"""Stop service responses distinguish deferred and superseded requests."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from custom_components.matic_robot.service_execution import _async_reserve_stop
from custom_components.matic_robot.stop_return import StopAdmission
from tests.runtime_fakes import executor_runtime


@pytest.mark.parametrize(
    ("behavior", "include_unmanaged", "expected"),
    [
        (None, False, "not_sent"),
        ("after_room", True, "after_room"),
        ("not_running", False, "not_sent"),
        ("not_running", True, (StopAdmission("run", "not_running", 3, 4), "run")),
        ("immediate", True, (StopAdmission("run", "immediate", 3, 4), "run")),
    ],
)
async def test_stop_reservation_reports_its_decision(
    behavior: str | None, include_unmanaged: bool, expected: object
) -> None:
    @asynccontextmanager
    async def admit(*_args, **_kwargs):
        yield None if behavior is None else StopAdmission("run", behavior, 3, 4)

    control = MagicMock()
    control.pending_stop_run_id.return_value = None
    manager = SimpleNamespace(control=control)
    with patch("custom_components.matic_robot.service_execution.admit_stop", admit):
        result = await _async_reserve_stop(
            manager, "serial", {"include_unmanaged": include_unmanaged}
        )
    assert result == expected
    if isinstance(expected, tuple):
        control.reserve_stop_dispatch.assert_called_once_with(
            "serial", expected_generation=3, expected_stop_generation=4
        )
    else:
        control.reserve_stop_dispatch.assert_not_called()


async def test_stop_service_reports_when_return_to_base_did_not_dispatch() -> None:
    from unittest.mock import AsyncMock

    from custom_components.matic_robot.service_execution import (
        _async_stop_intelligent_cleaning,
    )

    manager = MagicMock()
    manager.control.motion_generation.return_value = 3
    manager.control.stop_request_generation.return_value = 4
    hass = SimpleNamespace(services=SimpleNamespace(async_call=AsyncMock()))
    entry = MagicMock(runtime_data=executor_runtime(session=MagicMock()))
    call = SimpleNamespace(data={}, context=None)
    with (
        patch(
            "custom_components.matic_robot.service_execution.context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", None),
        ),
        patch(
            "custom_components.matic_robot.service_execution._async_reserve_stop",
            AsyncMock(return_value=(StopAdmission("run", "immediate", 3, 4), "run")),
        ),
    ):
        result = await _async_stop_intelligent_cleaning(hass, manager, call, [])
    assert result == {"stop_result": "not_sent"}


@pytest.mark.parametrize("outcome", ["not_sent", "after_room"])
async def test_stop_service_returns_without_a_dispatch(outcome: str) -> None:
    from unittest.mock import AsyncMock

    from custom_components.matic_robot.service_execution import (
        _async_stop_intelligent_cleaning,
    )

    hass = SimpleNamespace(services=SimpleNamespace(async_call=AsyncMock()))
    entry = MagicMock(runtime_data=executor_runtime())
    with (
        patch(
            "custom_components.matic_robot.service_execution.context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", None),
        ),
        patch(
            "custom_components.matic_robot.service_execution._async_reserve_stop",
            AsyncMock(return_value=outcome),
        ),
    ):
        result = await _async_stop_intelligent_cleaning(
            hass, MagicMock(), SimpleNamespace(data={}), []
        )
    assert result == {"stop_result": outcome}
    hass.services.async_call.assert_not_awaited()
