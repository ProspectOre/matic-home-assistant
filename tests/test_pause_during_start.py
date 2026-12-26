"""Pausing a started plan must leave its confirmation and ownership intact."""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client import ConfirmationInterrupted, UserCommand
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.plans.fakes import memory_manager
from tests.test_confirmation_interruptions import SERIAL, SESSION
from tests.test_entities import _entry
from tests.test_plan_area_commands import _plan_area_vacuum


@pytest.mark.parametrize("kind", ["area", "normal", "mixed"])
async def test_pause_before_lease_rejects_the_waiting_start(hass, kind):
    entry, manager, commands, area = _plan_area_vacuum(hass)
    entity = vacuum.MaticVacuum(entry)
    session = entry.runtime_data.session
    client = session.client
    client.async_start_mixed_coverage = AsyncMock()
    room = session.floor.value.rooms
    token = area.motion_token
    options = {}
    if kind == "mixed":
        from custom_components.matic_robot.client import CleaningMode, CoverageSetting

        options = {
            "ordered": True,
            "room_coverage": [CoverageSetting.QUICK, CoverageSetting.OPTIMAL],
            "room_modes": [CleaningMode.VACUUM, CleaningMode.MOP],
        }
    start = (
        commands.async_start_plan_leg(area)
        if kind == "area"
        else commands.async_clean_rooms(
            list(room), motion_token=token, managed_session_id=SESSION, **options
        )
    )
    async with manager.control.command_lock(SERIAL):
        started = asyncio.create_task(start)
        await asyncio.sleep(0)
        pause = asyncio.create_task(entity.async_pause())
        await asyncio.sleep(0)
    await asyncio.wait_for(pause, 1)
    with pytest.raises(ManagedMotionReplacedError):
        await started
    client.async_start_custom_coverage.assert_not_awaited()
    client.async_start_coverage.assert_not_awaited()
    client.async_start_mixed_coverage.assert_not_awaited()
    client.async_send_user_command.assert_awaited_once_with(UserCommand.PAUSE)


@pytest.mark.parametrize("outcome", ["resume", "stop", "refused"])
async def test_a_pause_after_the_write_keeps_the_managed_start(hass, outcome):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    session = entry.runtime_data.session
    client = session.client
    token = manager.control.begin_managed_motion(SERIAL)
    wrote = asyncio.Event()
    release = asyncio.Event()
    confirmations = []

    async def hold(*args, confirmation_cancel, **kw):
        confirmations.append(confirmation_cancel)
        confirmation_cancel.transmitted = True
        wrote.set()
        async with asyncio.timeout(3):
            while not release.is_set():
                if confirmation_cancel.is_set():
                    raise ConfirmationInterrupted("stopped")
                await asyncio.sleep(0)

    async def user(command, *, on_transmitted=None, before_send=None):
        if before_send is not None:
            await before_send()
        if outcome == "refused" and command is UserCommand.PAUSE:
            raise HomeAssistantError("refused")
        if on_transmitted:
            on_transmitted()

    client.async_start_coverage.side_effect = hold
    client.async_send_user_command.side_effect = user
    start = asyncio.create_task(
        entity._commands.async_clean_rooms(
            list(session.floor.value.rooms),
            motion_token=token,
            managed_session_id=SESSION,
        )
    )
    await asyncio.wait_for(wrote.wait(), 1)
    try:
        if outcome == "refused":
            with pytest.raises(HomeAssistantError, match="refused"):
                await asyncio.wait_for(entity.async_pause(), 1)
        else:
            await asyncio.wait_for(entity.async_pause(), 1)
        assert not start.done()
        assert manager.control.managed_motion_is_current(SERIAL, token)
        if outcome == "stop":
            await asyncio.wait_for(entity.async_stop(), 1)
            with pytest.raises(ManagedMotionReplacedError):
                await start
        else:
            if outcome == "resume":
                assert confirmations[0].paused
                # The heartbeat has not reported the pause yet.
                await asyncio.wait_for(entity.async_start(), 1)
            assert not confirmations[0].paused
            release.set()
            await asyncio.wait_for(start, 1)
        assert [c.args[0] for c in client.async_send_user_command.await_args_list] == {
            "resume": [UserCommand.PAUSE, UserCommand.RESUME],
            "stop": [UserCommand.PAUSE, UserCommand.STOP],
            "refused": [UserCommand.PAUSE],
        }[outcome]
        assert client.async_start_coverage.await_count == 1
    finally:
        release.set()
        await asyncio.gather(start, return_exceptions=True)


async def test_pause_while_saving_the_claim_never_starts_a_leg(hass):
    from dataclasses import replace

    from custom_components.matic_robot.managed_dispatch import (
        async_dispatch_leg_command,
    )
    from custom_components.matic_robot.robot_port import RobotPort
    from tests.test_dispatch_identity_recovery import ROOM

    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)

    entry.runtime_data.client = MagicMock()
    entry.runtime_data.session.heartbeat = MagicMock(async_request_refresh=AsyncMock())
    port = replace(
        RobotPort.for_entry(hass, entry, "vacuum.test"),
        start=AsyncMock(),
        session_identity=AsyncMock(return_value=b""),
        session_history=AsyncMock(return_value=()),
    )

    async def save(_session):
        await entity.async_pause()

    with pytest.raises(ManagedMotionReplacedError):
        await async_dispatch_leg_command(
            port, [ROOM], 1, floor_token="floor", on_claim=save
        )
    port.start.assert_not_awaited()


async def test_start_guard_rejects_pause_while_claiming_a_direct_clean(hass):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client

    async def claim(*args):
        manager.control.actor(SERIAL).start_confirmation.set()

    manager.ledger.async_claim_native_session = claim
    with pytest.raises(ManagedMotionReplacedError):
        await entity.async_start()
    client.async_start_coverage.assert_not_awaited()


@pytest.mark.parametrize("case", ["unsent", "superseded", "lost", "slow"])
async def test_controls_use_the_start_write_boundary(hass, case):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client
    sent, ack = asyncio.Event(), asyncio.Event()
    writes = []

    async def write(command, *, on_transmitted=None, before_send=None):
        if before_send:
            if case == "superseded":
                manager.control.interrupt_confirmations(SERIAL)
            await before_send()
        writes.append(command)
        if on_transmitted:
            on_transmitted()
        if command is UserCommand.PAUSE:
            sent.set()
            if case == "lost":
                raise TimeoutError
            await ack.wait()

    client.async_send_user_command.side_effect = write
    with manager.control.confirming_start(SERIAL) as start:
        if case == "unsent":
            await entity._commands.async_send_user_command(UserCommand.RESUME)
            assert not start.is_set()
            assert writes == [UserCommand.RESUME]
            return
        start.transmitted = True
        if case == "superseded":
            with pytest.raises(ManagedMotionReplacedError):
                await entity.async_pause()
            assert not writes
            return
        if case == "lost":
            with pytest.raises(TimeoutError):
                await entity.async_pause()
            assert start.paused
        else:
            pause = asyncio.create_task(entity.async_pause())
            try:
                await asyncio.wait_for(sent.wait(), 1)
                await asyncio.wait_for(entity.async_start(), 1)
                assert not start.paused
            finally:
                ack.set()
                await pause
            assert writes == [UserCommand.PAUSE, UserCommand.RESUME]


async def test_stop_never_overtakes_a_resume_write_or_waits_for_its_reply(hass):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client
    token = manager.control.begin_managed_motion(SERIAL)
    started, sending, send, ack = (asyncio.Event() for _ in range(4))
    commands = []

    async def hold(*args, confirmation_cancel, **kwargs):
        confirmation_cancel.transmitted = True
        confirmation_cancel.pause()
        started.set()
        await confirmation_cancel.wait()
        raise ConfirmationInterrupted("stopped")

    async def user(command, *, before_send=None, on_transmitted=None):
        if before_send:
            await before_send()
        if command is UserCommand.RESUME:
            sending.set()
            await send.wait()
        commands.append(command)
        if on_transmitted:
            on_transmitted()
        if command is UserCommand.RESUME:
            await ack.wait()

    client.async_start_coverage.side_effect = hold
    client.async_send_user_command.side_effect = user
    start = asyncio.create_task(
        entity._commands.async_clean_rooms(
            list(entry.runtime_data.session.floor.value.rooms),
            motion_token=token,
            managed_session_id=SESSION,
        )
    )
    await asyncio.wait_for(started.wait(), 1)
    resume = asyncio.create_task(entity.async_start())
    await asyncio.wait_for(sending.wait(), 1)
    stop = asyncio.create_task(entity.async_stop())
    try:
        await asyncio.wait({stop}, timeout=0.05)
        assert not commands
        send.set()
        await asyncio.wait_for(asyncio.shield(stop), 1)
        assert commands == [UserCommand.RESUME, UserCommand.STOP]
        assert not resume.done()
        with pytest.raises(ManagedMotionReplacedError):
            await start
    finally:
        send.set()
        ack.set()
        await asyncio.gather(start, resume, stop, return_exceptions=True)


@pytest.mark.parametrize("action", ["pause", "stop"])
async def test_direct_clean_yields_while_waiting_for_ack(hass, monkeypatch, action):
    from dataclasses import replace
    from types import SimpleNamespace

    from custom_components.matic_robot.client import MaticHermesClient
    from tests.client.test_api_paths import _OpenMethod, _Stream
    from tests.client.test_mixed_bootstrap_ended import FLOOR, ROOMS

    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    session = entry.runtime_data.session
    session.floor.set(
        replace(
            FLOOR, rooms=(replace(session.floor.value.rooms[0], protocol_id=ROOMS[0]),)
        )
    )
    client = MaticHermesClient("robot.invalid", 16320)
    session.client.async_start_coverage = client.async_start_coverage
    client._connection.async_channel = AsyncMock(return_value=object())
    receiving, reply = asyncio.Event(), asyncio.Event()
    sent = []

    class Stream(_Stream):
        async def send_message(self, request, *, end):
            sent.append(request.value)

        async def recv_message(self):
            receiving.set()
            await reply.wait()
            return None

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(Stream())),
    )

    async def user(command, *, before_send=None, on_transmitted=None):
        if before_send:
            await before_send()
        if on_transmitted:
            on_transmitted()

    session.client.async_send_user_command.side_effect = user
    start = asyncio.create_task(entity.async_start())
    try:
        await asyncio.wait_for(receiving.wait(), 1)
        await asyncio.wait_for(
            entity.async_stop() if action == "stop" else entity.async_pause(), 1
        )
        assert len(sent) == 1
        assert session.client.async_send_user_command.await_args.args == (
            UserCommand.STOP if action == "stop" else UserCommand.PAUSE,
        )
        if action == "stop":
            with pytest.raises(ManagedMotionReplacedError):
                await start
        else:
            reply.set()
            await start
    finally:
        reply.set()
        await asyncio.gather(start, return_exceptions=True)
