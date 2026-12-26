"""A queue confirmation yields to Stop without resending the queue edit."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot.client.commands import QueueAction
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from tests.client.test_api_paths import _OpenMethod, _Stream
from tests.test_queue_actions import _cleaning_entity
from tests.test_queue_changes import FLOOR, LIVE, ROOMS, _client, _readback


async def test_queue_confirmation_is_interrupted(monkeypatch):
    cancel, entered = asyncio.Event(), asyncio.Event()
    client = _client(monkeypatch, _readback(LIVE))
    original = client.async_get_property

    async def queue_read(name):
        if client._connection._async_send_user_payload.await_count:
            entered.set()
            await asyncio.Event().wait()
        return await original(name)

    client.async_get_property = queue_read
    task = asyncio.create_task(
        client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=cancel
        )
    )
    await asyncio.wait_for(entered.wait(), 1)
    cancel.set()
    with pytest.raises(ConfirmationInterrupted):
        await asyncio.wait_for(task, 1)
    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["UPDATE_QUEUE"]


async def test_queue_ack_can_be_interrupted_after_the_write(monkeypatch):
    cancel, entered = asyncio.Event(), asyncio.Event()

    class SilentStream(_Stream):
        async def recv_message(self):
            entered.set()
            await asyncio.Event().wait()

    client = _client(monkeypatch, _readback(LIVE))
    del client._connection._async_send_user_payload
    client._connection.async_channel = AsyncMock(return_value=object())
    stream = SilentStream()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(stream)),
    )
    task = asyncio.create_task(
        client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=cancel
        )
    )
    await asyncio.wait_for(entered.wait(), 1)
    cancel.set()
    with pytest.raises(ConfirmationInterrupted):
        await asyncio.wait_for(task, 1)
    assert stream.request.channel_name == "user_command"


@pytest.mark.parametrize("interrupt", ["stop", "pause"])
async def test_waiting_queue_edit_cannot_dispatch_after_interrupt(hass, interrupt):
    entity, session, manager = _cleaning_entity(hass)
    lock = manager.control.command_lock("synthetic-serial")
    await lock.acquire()
    queue = asyncio.create_task(
        entity._commands.async_change_queue(QueueAction.SKIP, "Study")
    )
    for _ in range(50):
        if getattr(lock, "_waiters", None):
            break
        await asyncio.sleep(0)
    action = asyncio.create_task(
        entity.async_stop() if interrupt == "stop" else entity.async_pause()
    )
    for _ in range(50):
        if len(getattr(lock, "_waiters", ()) or ()) >= 2:
            break
        await asyncio.sleep(0)
    lock.release()
    try:
        with pytest.raises(HomeAssistantError):
            await queue
        await action
        session.client.async_change_queue.assert_not_awaited()
    finally:
        for task in (queue, action):
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)


async def test_waiting_plan_queue_edit_yields_to_pause(hass):
    entity, _session, manager = _cleaning_entity(hass)
    actor = manager.control.actor("synthetic-serial")
    editor = SimpleNamespace(
        waits_for_room=lambda _room: True,
        area_names=dict,
        async_edit=AsyncMock(),
    )
    actor.queue_editor = editor
    await actor.command_lock.acquire()
    queue = asyncio.create_task(
        entity._commands.async_change_queue(QueueAction.SKIP, "Study")
    )
    for _ in range(50):
        if getattr(actor.command_lock, "_waiters", None):
            break
        await asyncio.sleep(0)
    pause = asyncio.create_task(entity.async_pause())
    for _ in range(50):
        if len(getattr(actor.command_lock, "_waiters", ()) or ()) >= 2:
            break
        await asyncio.sleep(0)
    actor.command_lock.release()
    with pytest.raises(HomeAssistantError):
        await queue
    await pause
    editor.async_edit.assert_not_awaited()


async def test_current_plan_queue_edit_still_runs(hass):
    entity, _session, manager = _cleaning_entity(hass)
    editor = SimpleNamespace(
        waits_for_room=lambda _room: True,
        area_names=dict,
        async_edit=AsyncMock(),
        run=SimpleNamespace(run_id="run"),
    )
    manager.control.actor("synthetic-serial").queue_editor = editor
    await entity._commands.async_change_queue(QueueAction.SKIP, "Study")
    editor.async_edit.assert_awaited_once()
    assert editor.async_edit.await_args.kwargs["revision_current"]()
