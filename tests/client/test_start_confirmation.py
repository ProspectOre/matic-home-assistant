"""Managed starts survive pause without repeating a wire command."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot import client as client_package
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from custom_components.matic_robot.client.readback import async_interruptible_read


def _confirmation():
    return client_package.StartConfirmation()


async def test_paused_read_restarts_after_resume_without_repeating_write():
    signal = _confirmation()
    entered = asyncio.Event()
    calls = 0

    async def read():
        nonlocal calls
        calls += 1
        entered.set()
        if calls == 1:
            await asyncio.Event().wait()
        return 42

    task = asyncio.create_task(async_interruptible_read(read, signal))
    await entered.wait()
    signal.pause()
    await asyncio.sleep(0)
    assert not task.done()
    signal.resume()
    assert await asyncio.wait_for(task, 1) == 42
    assert calls == 2


async def test_stop_interrupts_even_while_paused():
    signal = _confirmation()
    signal.pause()
    read = AsyncMock()
    task = asyncio.create_task(async_interruptible_read(read, signal))
    await asyncio.sleep(0)
    signal.set()
    with pytest.raises(ConfirmationInterrupted):
        await asyncio.wait_for(task, 1)
    read.assert_not_awaited()


async def test_pause_resume_before_read_finishes_restarts_even_if_already_resumed():
    signal = _confirmation()
    entered = asyncio.Event()
    calls = 0

    async def read():
        nonlocal calls
        calls += 1
        entered.set()
        if calls == 1:
            await asyncio.Event().wait()
        return calls

    task = asyncio.create_task(async_interruptible_read(read, signal))
    await entered.wait()
    signal.pause()
    signal.resume()
    assert await asyncio.wait_for(task, 1) == 2


@pytest.mark.parametrize("kind", ["normal", "mixed"])
async def test_managed_start_retains_its_single_write_across_pause(kind):
    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.commands import (
        CleaningMode,
        CoverageSetting,
    )
    from tests.client.test_mixed_bootstrap_ended import (
        FLOOR,
        ROOMS,
        SESSION,
        SESSION_IDENTITY,
        _state,
    )

    signal = _confirmation()
    entered = asyncio.Event()
    reads = 0
    writes = []

    async def held_read(*_args, **_kwargs):
        nonlocal reads
        reads += 1
        entered.set()
        if reads == 1:
            await asyncio.Event().wait()
        return FLOOR if kind == "mixed" else None

    async def send(_payload, *, command_name, **_kwargs):
        writes.append(command_name)

    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    client._async_check_idle_session_revision = AsyncMock()
    client._connection._async_send_user_payload = send
    if kind == "mixed":
        client.async_get_cleaning_session_identity = AsyncMock(
            return_value=SESSION_IDENTITY
        )
        client.async_get_state = AsyncMock(
            return_value=_state(cleaning=True, room="First")
        )
        client.async_get_floor_plan = held_read
        client._async_wait_for_mixed_coverage_readback = AsyncMock()
        operation = client.async_start_mixed_coverage(
            FLOOR,
            list(ROOMS),
            [CoverageSetting.QUICK, CoverageSetting.STANDARD],
            [CleaningMode.VACUUM] * 2,
            first_room_name="First",
            require_current=lambda: None,
            require_owned=lambda: None,
            prepare_stop=AsyncMock(),
            rollback_stop=AsyncMock(),
            session_id=SESSION,
            confirmation_cancel=signal,
        )
    else:
        client._async_wait_for_coverage_readback = held_read
        operation = client.async_start_coverage(
            FLOOR,
            list(ROOMS),
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
            session_id=SESSION,
            confirmation_cancel=signal,
        )
    task = asyncio.create_task(operation)
    await asyncio.wait_for(entered.wait(), 1)
    signal.pause()
    await asyncio.sleep(0)
    assert writes == ["START_COVERAGE"]
    assert not task.done()
    signal.resume()
    await asyncio.wait_for(task, 1)
    assert reads == (3 if kind == "mixed" else 2)
    assert writes == (
        ["START_COVERAGE", "UPDATE_COVERAGE"] if kind == "mixed" else ["START_COVERAGE"]
    )


@pytest.mark.parametrize(
    "command", ["START_COVERAGE", "START_CUSTOM_COVERAGE", "UPDATE_COVERAGE"]
)
async def test_wire_is_released_before_ack_and_marks_only_start(monkeypatch, command):
    from types import SimpleNamespace

    from custom_components.matic_robot.client import MaticHermesClient
    from tests.client.test_api_paths import _OpenMethod, _Stream

    signal = _confirmation()
    receiving, release = asyncio.Event(), asyncio.Event()
    sends = []
    callbacks = []

    class Stream(_Stream):
        async def send_message(self, request, *, end):
            sends.append(request.value)

        async def recv_message(self):
            receiving.set()
            await release.wait()
            return None

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(Stream())),
    )
    task = asyncio.create_task(
        client._connection._async_send_user_payload(
            b"payload",
            command_name=command,
            confirmation_cancel=signal,
            on_transmitted=lambda: callbacks.append(command),
        )
    )
    await asyncio.wait_for(receiving.wait(), 1)
    assert callbacks == [command]
    async with signal.wire:
        assert signal.transmitted == (command != "UPDATE_COVERAGE")
        signal.pause()
    release.set()
    await asyncio.wait_for(task, 1)
    assert sends == [b"payload"]


@pytest.mark.parametrize("command", ["START_COVERAGE", "UPDATE_COVERAGE"])
@pytest.mark.parametrize("interrupt", ["stop", "pause", "resume"])
async def test_wire_rechecks_after_waiting_for_lock(monkeypatch, command, interrupt):
    from types import SimpleNamespace

    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.start_confirmation import (
        StartChecksChanged,
    )
    from tests.client.test_api_paths import _OpenMethod, _Stream

    signal = _confirmation()
    entered = asyncio.Event()
    stream = _Stream()
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(stream)),
    )

    async def before_send():
        entered.set()

    await signal.wire.acquire()
    task = asyncio.create_task(
        client._connection._async_send_user_payload(
            b"payload",
            command_name=command,
            confirmation_cancel=signal,
            before_send=before_send,
        )
    )
    await asyncio.wait_for(entered.wait(), 1)
    if interrupt == "stop":
        signal.set()
    else:
        signal.pause()
        if interrupt == "resume":
            signal.resume()
    signal.wire.release()
    expected = (
        StartChecksChanged
        if command == "UPDATE_COVERAGE" and interrupt != "stop"
        else ConfirmationInterrupted
    )
    with pytest.raises(expected):
        await asyncio.wait_for(task, 1)
    assert stream.request is None


async def test_dispatch_guard_rejects_stale_mixed_checks():
    from custom_components.matic_robot.client.command_dispatch import dispatch_options
    from custom_components.matic_robot.client.start_confirmation import (
        StartChecksChanged,
    )

    signal = _confirmation()
    guard = dispatch_options(signal, None, revision=signal.revision)["before_send"]
    signal.pause()
    signal.resume()
    with pytest.raises(StartChecksChanged):
        await guard()
    guard = dispatch_options(signal, None)["before_send"]
    signal.pause()
    with pytest.raises(ConfirmationInterrupted):
        await guard()


async def test_mixed_update_rechecks_identity_and_floor_after_pause():
    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.commands import (
        CleaningMode,
        CoverageSetting,
    )
    from tests.client.test_mixed_bootstrap_ended import (
        FLOOR,
        ROOMS,
        SESSION,
        SESSION_IDENTITY,
        _state,
    )

    signal = _confirmation()
    writes = []
    attempts = 0
    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    client._async_check_idle_session_revision = AsyncMock()
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=SESSION_IDENTITY
    )
    client.async_get_state = AsyncMock(return_value=_state(cleaning=True, room="First"))
    client.async_get_floor_plan = AsyncMock(return_value=FLOOR)
    client._async_wait_for_mixed_coverage_readback = AsyncMock()

    async def send(_payload, *, command_name, before_send, **_kwargs):
        nonlocal attempts
        if command_name == "UPDATE_COVERAGE":
            attempts += 1
            if attempts == 1:
                signal.pause()
                signal.resume()
        await before_send()
        writes.append(command_name)

    client._connection._async_send_user_payload = send
    await client.async_start_mixed_coverage(
        FLOOR,
        list(ROOMS),
        [CoverageSetting.QUICK, CoverageSetting.STANDARD],
        [CleaningMode.VACUUM] * 2,
        first_room_name="First",
        require_current=lambda: None,
        require_owned=lambda: None,
        prepare_stop=AsyncMock(),
        rollback_stop=AsyncMock(),
        session_id=SESSION,
        confirmation_cancel=signal,
    )
    assert attempts == 2
    assert writes == ["START_COVERAGE", "UPDATE_COVERAGE"]
    assert client.async_get_floor_plan.await_count == 2


async def test_stop_interrupts_active_managed_read():
    signal = _confirmation()
    entered = asyncio.Event()

    async def read():
        entered.set()
        await asyncio.Event().wait()

    task = asyncio.create_task(async_interruptible_read(read, signal))
    await entered.wait()
    signal.set()
    with pytest.raises(ConfirmationInterrupted):
        await asyncio.wait_for(task, 1)


async def test_mixed_repeats_checks_when_pause_occurs_during_floor_read():
    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.commands import (
        CleaningMode,
        CoverageSetting,
    )
    from tests.client.test_mixed_bootstrap_ended import (
        FLOOR,
        ROOMS,
        SESSION,
        SESSION_IDENTITY,
        _state,
    )

    signal = _confirmation()
    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    client._async_check_idle_session_revision = AsyncMock()
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=SESSION_IDENTITY
    )
    client.async_get_state = AsyncMock(return_value=_state(cleaning=True, room="First"))
    calls = 0
    writes = []

    async def floor():
        nonlocal calls
        calls += 1
        if calls == 1:
            signal.pause()
            signal.resume()
        return FLOOR

    async def send(_payload, *, command_name, **_kwargs):
        writes.append(command_name)

    client.async_get_floor_plan = floor
    client._connection._async_send_user_payload = send
    client._async_wait_for_mixed_coverage_readback = AsyncMock()
    await client.async_start_mixed_coverage(
        FLOOR,
        list(ROOMS),
        [CoverageSetting.QUICK, CoverageSetting.STANDARD],
        [CleaningMode.VACUUM] * 2,
        first_room_name="First",
        require_current=lambda: None,
        require_owned=lambda: None,
        prepare_stop=AsyncMock(),
        rollback_stop=AsyncMock(),
        session_id=SESSION,
        confirmation_cancel=signal,
    )
    assert calls == 3
    assert writes == ["START_COVERAGE", "UPDATE_COVERAGE"]


async def test_mixed_rejects_replaced_identity_after_update():
    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.commands import (
        CleaningMode,
        CoverageSetting,
    )
    from custom_components.matic_robot.client.exceptions import MaticError
    from tests.client.test_mixed_bootstrap_ended import (
        FLOOR,
        REPLACEMENT_IDENTITY,
        ROOMS,
        SESSION,
        SESSION_IDENTITY,
        _state,
    )

    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    client._async_check_idle_session_revision = AsyncMock()
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=SESSION_IDENTITY
    )
    client.async_get_state = AsyncMock(return_value=_state(cleaning=True, room="First"))
    client.async_get_floor_plan = AsyncMock(return_value=FLOOR)
    client.async_send_user_command = AsyncMock()
    client._async_wait_for_mixed_coverage_readback = AsyncMock()
    writes = []

    async def send(_payload, *, command_name, **_kwargs):
        writes.append(command_name)
        if command_name == "UPDATE_COVERAGE":
            client.async_get_cleaning_session_identity.return_value = (
                REPLACEMENT_IDENTITY
            )

    client._connection._async_send_user_payload = send
    with pytest.raises(
        MaticError, match="Native mission changed after coverage update"
    ):
        await client.async_start_mixed_coverage(
            FLOOR,
            list(ROOMS),
            [CoverageSetting.QUICK, CoverageSetting.STANDARD],
            [CleaningMode.VACUUM] * 2,
            first_room_name="First",
            require_current=lambda: None,
            require_owned=lambda: None,
            prepare_stop=AsyncMock(),
            rollback_stop=AsyncMock(),
            session_id=SESSION,
            confirmation_cancel=_confirmation(),
        )
    assert writes == ["START_COVERAGE", "UPDATE_COVERAGE"]
    client._async_wait_for_mixed_coverage_readback.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
