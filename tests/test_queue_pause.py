"""Pause and Resume while a queue edit holds the command lock."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot.client import StartConfirmation, UserCommand
from custom_components.matic_robot.client.commands import QueueAction
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from custom_components.matic_robot.robot_commands import RobotCommands
from tests.client.test_api_paths import _OpenMethod, _Stream
from tests.test_queue_actions import SERIAL, _cleaning_entity
from tests.test_queue_changes import FLOOR, LIVE, ROOMS, _client, _readback


class _Edit:
    """A robot client that keeps a queue edit in confirmation until released."""

    def __init__(self, client: Any, *, transmitted: bool) -> None:
        self.transmitted = transmitted
        self.signal: StartConfirmation | None = None
        self.running = asyncio.Event()
        self.release = asyncio.Event()
        self.writes: list[UserCommand] = []
        # Runs between a user command's request and its last check.
        self.before_check = AsyncMock()
        client.async_change_queue = self.hold
        client.async_end_after_current_room = self.hold
        client.async_send_user_command = AsyncMock(side_effect=self.write)

    async def hold(self, *_args: object, confirmation_cancel, **_kwargs) -> None:
        self.signal = confirmation_cancel
        confirmation_cancel.transmitted = self.transmitted
        self.running.set()
        released = asyncio.create_task(self.release.wait())
        stopped = asyncio.create_task(confirmation_cancel.wait())
        await asyncio.wait((released, stopped), return_when=asyncio.FIRST_COMPLETED)
        released.cancel()
        stopped.cancel()
        if confirmation_cancel.is_set():
            raise ConfirmationInterrupted("interrupted")

    async def write(self, command, *, on_transmitted=None, before_send=None) -> None:
        if before_send is not None:
            await self.before_check()
            await before_send()
        self.writes.append(command)
        if on_transmitted is not None:
            on_transmitted()


async def _skipping(hass, *, transmitted: bool = True):
    entity, session, manager = _cleaning_entity(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    edit = _Edit(session.client, transmitted=transmitted)
    skip = asyncio.create_task(
        entity._commands.async_change_queue(QueueAction.SKIP, "Study")
    )
    async with asyncio.timeout(1):
        await edit.running.wait()
    return entity, manager, edit, skip


async def test_a_sent_skip_is_still_recorded_after_a_pause(hass) -> None:
    entity, manager, edit, skip = await _skipping(hass)

    async with asyncio.timeout(1):
        await entity.async_pause()
        await entity._commands.async_send_user_command(UserCommand.RESUME)
    assert edit.writes == [UserCommand.PAUSE, UserCommand.RESUME]
    assert not skip.done()

    edit.release.set()
    await skip
    assert manager.ledger.skipped_room_ids(SERIAL, "run-1") == {"room-2"}
    assert manager.control.actor(SERIAL).queue_confirmation is None


async def test_an_unsent_skip_gives_way_to_a_pause(hass) -> None:
    entity, manager, edit, skip = await _skipping(hass, transmitted=False)

    async with asyncio.timeout(1):
        await entity.async_pause()
    with pytest.raises(HomeAssistantError):
        await skip
    assert edit.writes == [UserCommand.PAUSE]
    assert manager.ledger.skipped_room_ids(SERIAL, "run-1") == frozenset()


async def test_a_resume_waits_for_an_unsent_skip(hass) -> None:
    entity, _manager, edit, skip = await _skipping(hass, transmitted=False)
    resume = asyncio.create_task(
        entity._commands.async_send_user_command(UserCommand.RESUME)
    )
    await asyncio.sleep(0.01)
    assert edit.writes == []

    edit.release.set()
    async with asyncio.timeout(1):
        await skip
        await resume
    assert edit.writes == [UserCommand.RESUME]


async def test_a_stop_still_ends_the_confirmation(hass) -> None:
    _entity, manager, edit, skip = await _skipping(hass)

    manager.control.interrupt_confirmations(SERIAL)
    with pytest.raises(HomeAssistantError):
        await skip
    assert edit.signal is not None
    assert edit.signal.is_set()


async def test_a_pause_is_sent_when_the_skip_is_confirmed_meanwhile(hass) -> None:
    """The lease is free again by the time the Pause reaches its last check."""
    entity, _manager, edit, skip = await _skipping(hass)

    async def confirmed() -> None:
        edit.release.set()
        await skip

    edit.before_check.side_effect = confirmed
    async with asyncio.timeout(1):
        await entity.async_pause()
    assert edit.writes == [UserCommand.PAUSE]


async def test_a_pause_goes_to_a_start_waiting_beside_an_unsent_edit(hass) -> None:
    entity, manager, edit, skip = await _skipping(hass, transmitted=False)
    with manager.control.confirming_start(SERIAL) as start:
        start.transmitted = True
        async with asyncio.timeout(1):
            await entity.async_pause()
        assert start.paused
    with pytest.raises(HomeAssistantError):
        await skip
    assert edit.writes == [UserCommand.PAUSE]


async def test_a_pause_does_not_wait_for_the_end_after_this_room(hass) -> None:
    entity, session, manager = _cleaning_entity(hass)
    edit = _Edit(session.client, transmitted=True)
    token = manager.control.begin_managed_motion(SERIAL)
    commands: RobotCommands = entity._commands
    end = asyncio.create_task(
        commands.async_end_after_current_room(token, None, b"session")
    )
    async with asyncio.timeout(1):
        await edit.running.wait()
        await entity.async_pause()
    assert edit.writes == [UserCommand.PAUSE]
    assert not end.done()

    edit.release.set()
    await end


async def test_the_end_after_this_room_is_asked_again_after_a_pause(hass) -> None:
    """A Pause before the request was sent delays it and does not lose it."""
    entity, session, manager = _cleaning_entity(hass)
    edit = _Edit(session.client, transmitted=False)
    token = manager.control.begin_managed_motion(SERIAL)

    def report(*, paused: bool) -> None:
        state = session.state.value
        operational = replace(state.operational, paused=paused)
        session.state.set(replace(state, operational=operational))

    async def refresh() -> None:
        report(paused=edit.writes[-1] is UserCommand.PAUSE)

    session.heartbeat.async_request_refresh = AsyncMock(side_effect=refresh)
    end = asyncio.create_task(
        entity._commands.async_end_after_current_room(token, None, b"session")
    )
    async with asyncio.timeout(1):
        await edit.running.wait()
        edit.running.clear()
        await entity.async_pause()
    await asyncio.sleep(0.01)
    # Any other report while the robot is paused changes nothing.
    report(paused=True)
    await asyncio.sleep(0.01)
    assert edit.writes == [UserCommand.PAUSE]
    assert not edit.running.is_set()

    async with asyncio.timeout(1):
        await entity._commands.async_send_user_command(UserCommand.RESUME)
        await edit.running.wait()
        edit.release.set()
        await end
    assert edit.writes == [UserCommand.PAUSE, UserCommand.RESUME]


@pytest.mark.parametrize("transmitted", [False, True])
async def test_a_stop_ends_the_request_to_end_after_this_room(
    hass, transmitted: bool
) -> None:
    entity, session, manager = _cleaning_entity(hass)
    edit = _Edit(session.client, transmitted=transmitted)
    token = manager.control.begin_managed_motion(SERIAL)
    end = asyncio.create_task(
        entity._commands.async_end_after_current_room(token, None, b"session")
    )
    async with asyncio.timeout(1):
        await edit.running.wait()
        await entity.async_stop()
        with pytest.raises((HomeAssistantError, ConfirmationInterrupted)):
            await end
    assert edit.writes == [UserCommand.STOP]


async def test_a_written_queue_edit_counts_as_sent_and_reads_through_a_pause(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = StartConfirmation()
    sent: list[bool] = []

    class PausedBeforeTheAnswer(_Stream):
        async def recv_message(self):
            sent.append(signal.transmitted)
            signal.pause()
            return await super().recv_message()

    client = _client(monkeypatch, _readback(LIVE), _readback(LIVE[:4] + LIVE[6:]))
    del client._connection._async_send_user_payload
    client._connection.async_channel = AsyncMock(return_value=object())
    stream = PausedBeforeTheAnswer()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(stream)),
    )
    async with asyncio.timeout(1):
        await client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=signal
        )
    assert sent == [True]
    assert signal.paused
