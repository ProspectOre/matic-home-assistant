"""A paused start must leave the robot free for other controls."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client import UserCommand
from custom_components.matic_robot.client.readback import async_interruptible_read
from custom_components.matic_robot.managed_dispatch import async_dispatch_leg_command
from custom_components.matic_robot.robot_port import RobotPort
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.plans.fakes import memory_manager
from tests.test_confirmation_interruptions import SERIAL, SESSION
from tests.test_dispatch_identity_recovery import ROOM
from tests.test_entities import _entry
from tests.wire_builders import _session_identity


def setup(hass):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    session = entry.runtime_data.session
    token = manager.control.begin_managed_motion(SERIAL)

    async def send(command, *, before_send=None, on_transmitted=None):
        if before_send:
            await before_send()
        if on_transmitted:
            on_transmitted()

    session.client.async_send_user_command.side_effect = send
    return entry, manager.control, entity, session, token


@pytest.mark.parametrize("action", ["robot", "resume", "stop", "dock", "replace"])
async def test_a_paused_read_releases_its_lease(hass, action):
    _entry, control, entity, session, token = setup(hass)
    entered = asyncio.Event()
    calls = []

    async def read():
        calls.append(True)
        if len(calls) == 1:
            entered.set()
            await asyncio.Event().wait()
        assert control.command_lock(SERIAL).locked()

    async def start(*args, confirmation_cancel, **kwargs):
        confirmation_cancel.transmitted = True
        state = session.state.value
        session.state.set(replace(state, session_active=not state.session_active))
        await async_interruptible_read(read, confirmation_cancel)

    session.client.async_start_coverage.side_effect = start
    pending = asyncio.create_task(
        entity._commands.async_clean_rooms(
            list(session.floor.value.rooms),
            motion_token=token,
            managed_session_id=SESSION,
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), 1)
        await asyncio.wait_for(entity.async_pause(), 1)
        if action == "dock":
            with patch.object(vacuum, "schedule_dock_after_stop"):
                await asyncio.wait_for(entity.async_return_to_base(), 1)
            assert session.client.async_send_user_command.await_args.args == (
                UserCommand.STOP,
            )
        else:
            async with asyncio.timeout(1):
                async with control.external_command(SERIAL):
                    assert not pending.done()
            if action == "robot":
                state = session.state.value
                # A delayed cleaning report from before Pause is not Resume.
                session.state.set(
                    replace(
                        state,
                        operational=replace(
                            state.operational,
                            cleaning=True,
                            paused=False,
                            current_area="in transit",
                        ),
                    )
                )
                assert control.actor(SERIAL).start_confirmation.paused
                session.state.set(
                    replace(
                        state,
                        session_active=None,
                        operational=replace(
                            state.operational,
                            cleaning=False,
                            paused=False,
                            current_area="waiting",
                        ),
                    )
                )
                assert control.actor(SERIAL).start_confirmation.paused
                session.state.set(
                    replace(
                        state,
                        operational=replace(
                            state.operational, paused=True, cleaning=False
                        ),
                    )
                )
                assert control.actor(SERIAL).start_confirmation.paused
                session.state.set(
                    replace(
                        state,
                        operational=replace(
                            state.operational, paused=False, cleaning=True
                        ),
                    )
                )
            elif action == "resume":
                await entity.async_start()
            elif action == "stop":
                with patch.object(vacuum, "schedule_dock_after_stop"):
                    await entity.async_stop()
            else:
                async with control.external_motion(SERIAL):
                    pass
        if action in ("resume", "robot"):
            await asyncio.wait_for(pending, 1)
            assert len(calls) == 2
        else:
            with pytest.raises(ManagedMotionReplacedError):
                await asyncio.wait_for(pending, 1)
        assert session.client.async_start_coverage.await_count == 1
        assert not control.command_lock(SERIAL).locked()
    finally:
        pending.cancel()
        await asyncio.gather(pending, return_exceptions=True)


@pytest.mark.parametrize("action", ["resume", "stop", "dock"])
async def test_pause_during_claim_keeps_the_plan_and_its_unsent_leg(hass, action):
    entry, control, entity, session, token = setup(hass)
    entry.runtime_data.client = MagicMock()
    session.heartbeat = MagicMock(async_request_refresh=AsyncMock())
    claimed = asyncio.Event()
    written = []

    async def claim(_session):
        await entity.async_pause()
        claimed.set()

    async def dispatch(command):
        written.append(command)

    async def identity():
        return _session_identity(written[0].session_id) if written else b""

    port = replace(
        RobotPort.for_entry(hass, entry, "vacuum.test"),
        start=dispatch,
        session_identity=identity,
        session_history=AsyncMock(return_value=()),
    )
    task = asyncio.create_task(
        async_dispatch_leg_command(
            port, [ROOM], token, floor_token="floor", on_claim=claim
        )
    )
    try:
        await asyncio.wait_for(claimed.wait(), 1)
        assert not task.done()
        assert not written
        assert control.managed_motion_is_current(SERIAL, token)
        if action == "resume":
            await entity.async_start()
            await asyncio.wait_for(task, 1)
            assert len(written) == 1
            assert session.client.async_send_user_command.await_count == 1
        else:
            with patch.object(vacuum, "schedule_dock_after_stop"):
                if action == "dock":
                    await entity.async_return_to_base()
                else:
                    await entity.async_stop()
            with pytest.raises(ManagedMotionReplacedError):
                await asyncio.wait_for(task, 1)
            assert not written
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("action", ["resume", "cancel"])
async def test_pause_while_the_owned_leg_waits_for_the_command_lock(hass, action):
    from custom_components.matic_robot.start_pause import preparing_start

    _, control, entity, session, token = setup(hass)
    lock = control.command_lock(SERIAL)
    with preparing_start(control, SERIAL, token):
        async with lock:
            start = asyncio.create_task(
                entity._commands.async_clean_rooms(
                    list(session.floor.value.rooms),
                    motion_token=token,
                    managed_session_id=SESSION,
                )
            )
            await asyncio.sleep(0)
            await asyncio.wait_for(entity.async_pause(), 1)
        try:
            async with asyncio.timeout(1):
                async with lock:
                    assert not start.done()
            state = session.state.value
            session.state.set(replace(state, session_active=True))
            session.client.async_start_coverage.assert_not_awaited()
            if action == "resume":
                await entity.async_start()
                await asyncio.wait_for(start, 1)
                session.client.async_start_coverage.assert_awaited_once()
            else:
                control.interrupt_confirmations(SERIAL)
                with pytest.raises(ManagedMotionReplacedError):
                    await asyncio.wait_for(start, 1)
                session.client.async_start_coverage.assert_not_awaited()
        finally:
            start.cancel()
            await asyncio.gather(start, return_exceptions=True)


async def test_pause_at_wire_rechecks_only_the_unsent_start(hass):
    from custom_components.matic_robot.client import ConfirmationInterrupted
    from custom_components.matic_robot.start_pause import (
        async_start_when_ready,
        preparing_start,
    )

    _, control, _, _, token = setup(hass)
    attempted = MagicMock()
    calls = []

    async def send():
        calls.append(True)
        if len(calls) == 1:
            start.pause()
            asyncio.get_running_loop().call_soon(start.resume)
            raise ManagedMotionReplacedError from ConfirmationInterrupted()
        attempted()

    with preparing_start(control, SERIAL, token) as start:
        await async_start_when_ready(start, send)
        assert len(calls) == 2
        attempted.assert_called_once()
    assert control.actor(SERIAL).start_confirmation is None


async def test_previous_confirmation_cannot_clear_the_next_start(hass):
    _, control, _, _, _ = setup(hass)
    with control.confirming_start(SERIAL) as first:
        with control.confirming_start(SERIAL) as second:
            assert control.actor(SERIAL).start_confirmation is second
            assert first is not second
    assert control.actor(SERIAL).start_confirmation is None


@pytest.mark.parametrize("action", ["stop", "dock"])
async def test_stop_cannot_pass_resume_on_a_released_lease(hass, action):
    _, control, entity, session, _ = setup(hass)
    writes = []
    started, release = asyncio.Event(), asyncio.Event()

    async def send(command, *, before_send=None, on_transmitted=None):
        if before_send:
            await before_send()
        if command is UserCommand.RESUME:
            started.set()
            await release.wait()
        writes.append(command)
        if on_transmitted:
            on_transmitted()

    session.client.async_send_user_command.side_effect = send
    with (
        control.confirming_start(SERIAL) as start,
        patch.object(vacuum, "schedule_dock_after_stop"),
    ):
        start.transmitted = True
        start.pause()
        resume = asyncio.create_task(entity.async_start())
        await asyncio.wait_for(started.wait(), 1)
        stop = asyncio.create_task(
            entity.async_stop() if action == "stop" else entity.async_return_to_base()
        )
        try:
            await asyncio.wait({stop}, timeout=0.05)
            assert not writes
            release.set()
            await asyncio.wait_for(asyncio.gather(resume, stop), 1)
            assert writes == [UserCommand.RESUME, UserCommand.STOP]
        finally:
            release.set()
            await asyncio.gather(stop, resume, return_exceptions=True)
