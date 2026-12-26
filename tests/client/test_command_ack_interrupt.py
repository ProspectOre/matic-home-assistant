"""A transmitted command's missing acknowledgement cannot hold Stop or Pause."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from tests.client.test_api_paths import _OpenMethod, _Stream
from tests.client.test_mixed_bootstrap_ended import FLOOR, ROOMS, SESSION


@pytest.mark.parametrize("kind", ["mixed", "normal", "area"])
async def test_stop_interrupts_missing_command_ack(monkeypatch, kind):
    entered, cancel = asyncio.Event(), asyncio.Event()
    transmitted = Mock()

    class SilentStream(_Stream):
        async def send_message(self, request, *, end):
            assert end

        async def recv_message(self):
            entered.set()
            await asyncio.Event().wait()

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(SilentStream())),
    )
    if kind == "mixed":
        operation = client.async_start_mixed_coverage(
            FLOOR,
            list(ROOMS),
            [CoverageSetting.QUICK, CoverageSetting.STANDARD],
            [CleaningMode.VACUUM] * 2,
            first_room_name="First",
            require_current=Mock(),
            require_owned=Mock(),
            prepare_stop=AsyncMock(),
            rollback_stop=AsyncMock(),
            session_id=SESSION,
            confirmation_cancel=cancel,
            on_transmitted=transmitted,
        )
    elif kind == "normal":
        operation = client.async_start_coverage(
            FLOOR,
            list(ROOMS),
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
            session_id=SESSION,
            confirmation_cancel=cancel,
            on_transmitted=transmitted,
        )
    else:
        operation = client.async_start_custom_coverage(
            FLOOR,
            [(1, 2, 0.35)],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            session_id=SESSION,
            confirmation_cancel=cancel,
            on_transmitted=transmitted,
        )
    task = asyncio.create_task(operation)
    try:
        await asyncio.wait_for(entered.wait(), 1)
        transmitted.assert_called_once_with()
        cancel.set()
        with pytest.raises(ConfirmationInterrupted):
            await asyncio.wait_for(asyncio.shield(task), 0.2)
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
