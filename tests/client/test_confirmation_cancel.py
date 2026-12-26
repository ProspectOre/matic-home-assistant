"""Readback interruption never resends or updates a superseded command."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.command_dispatch import dispatch_options
from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
)
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from custom_components.matic_robot.client.mixed_commands import (
    _async_recover_mixed_stop,
)
from custom_components.matic_robot.client.readback import async_interruptible_read
from tests.client.test_mixed_bootstrap_ended import (
    FLOOR,
    ROOMS,
    SESSION,
    SESSION_IDENTITY,
)


@pytest.mark.parametrize("kind", ["mixed", "normal", "area"])
async def test_interrupt_cancels_reads_without_late_writes(monkeypatch, kind):
    cancel, entered, released = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def hold(*_args, **_kwargs):
        entered.set()
        await released.wait()
        raise AssertionError("Interrupted read must not finish")

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    if kind == "mixed":
        client.async_get_cleaning_session_identity = hold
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
        )
    elif kind == "normal":
        client._async_wait_for_coverage_readback = hold
        operation = client.async_start_coverage(
            FLOOR,
            list(ROOMS),
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
            session_id=SESSION,
            confirmation_cancel=cancel,
        )
    else:
        client._async_require_idle_native_session = hold
        operation = client.async_start_custom_coverage(
            FLOOR,
            [(1, 2, 0.35)],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            session_id=SESSION,
            confirmation_cancel=cancel,
        )
    task = asyncio.create_task(operation)
    await asyncio.wait_for(entered.wait(), 1)
    cancel.set()
    with pytest.raises(ConfirmationInterrupted):
        await asyncio.wait_for(task, 1)
    writes = client._connection._async_send_user_payload.await_args_list
    assert [call.kwargs["command_name"] for call in writes] == (
        [] if kind == "area" else ["START_COVERAGE"]
    )
    released.set()


async def test_readback_and_transport_guard_cover_all_outcomes():
    read = AsyncMock(return_value=42)
    cancel = asyncio.Event()
    assert await async_interruptible_read(read, None) == 42
    assert await async_interruptible_read(read, cancel) == 42
    require = Mock()
    transmitted = Mock()
    options = dispatch_options(cancel, require, transmitted)
    await options["before_send"]()
    require.assert_called_once_with()
    assert options["on_transmitted"] is transmitted
    await dispatch_options(cancel, None)["before_send"]()
    cancel.set()
    with pytest.raises(ConfirmationInterrupted):
        await async_interruptible_read(read, cancel)
    with pytest.raises(ConfirmationInterrupted):
        await options["before_send"]()
    assert read.await_count == 2


async def test_recovery_stop_transmission_callback_is_optional_and_idempotent():
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=SESSION_IDENTITY
    )

    async def send(_command, *, on_transmitted):
        on_transmitted()
        on_transmitted()

    client.async_send_user_command = send
    await _async_recover_mixed_stop(
        client, str(SESSION), Mock(), AsyncMock(), AsyncMock(), None
    )


@pytest.mark.parametrize("interrupted", [True, False])
async def test_quiet_start_rechecks_interrupt_at_transport(monkeypatch, interrupted):
    client = MaticHermesClient("robot.invalid", 16320)
    cancel, sent = asyncio.Event(), Mock()
    client._async_require_idle_native_session = AsyncMock(return_value=b"idle")
    client._async_check_idle_session_revision = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()
    client.async_get_property = AsyncMock(return_value=b"tiptoe")
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.decode_tiptoe",
        lambda _: SimpleNamespace(enabled=True, active=True),
    )

    async def send(_payload, *, before_send, on_transmitted, **_kwargs):
        if interrupted:
            cancel.set()
        await before_send()
        on_transmitted()

    client._connection._async_send_user_payload = send
    operation = client.async_start_coverage(
        FLOOR,
        list(ROOMS),
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        require_settings_readback=True,
        require_tiptoe=True,
        session_id=SESSION,
        confirmation_cancel=cancel,
        on_transmitted=sent,
    )
    if interrupted:
        with pytest.raises(ConfirmationInterrupted):
            await operation
        sent.assert_not_called()
    else:
        await operation
        sent.assert_called_once_with()
