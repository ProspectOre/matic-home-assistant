"""Teardown must wake a paused managed start before waiting for its run."""

import asyncio

import pytest

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client import ConfirmationInterrupted
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.plans.fakes import memory_manager
from tests.test_confirmation_interruptions import SERIAL, SESSION
from tests.test_entities import _entry


@pytest.mark.parametrize("preserve_run", [False, True])
async def test_teardown_wakes_paused_managed_start(hass, preserve_run):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client
    token = manager.control.begin_managed_motion(SERIAL)
    wrote = asyncio.Event()
    confirmations = []
    writes = []

    async def hold(*args, confirmation_cancel, **kwargs):
        confirmations.append(confirmation_cancel)
        confirmation_cancel.transmitted = True
        confirmation_cancel.pause()
        writes.append("start")
        wrote.set()
        await confirmation_cancel.wait()
        raise ConfirmationInterrupted("teardown")

    client.async_start_coverage.side_effect = hold

    async def run():
        manager.control.register_run_task(SERIAL)
        await entity._commands.async_clean_rooms(
            list(entry.runtime_data.session.floor.value.rooms),
            motion_token=token,
            managed_session_id=SESSION,
        )
        writes.append("late update")

    task = asyncio.create_task(run())
    await asyncio.wait_for(wrote.wait(), 1)
    teardown = asyncio.create_task(
        manager.control.async_cancel_and_wait(SERIAL, preserve_run=preserve_run)
    )
    try:
        await asyncio.wait_for(asyncio.shield(teardown), 1)
        with pytest.raises(ManagedMotionReplacedError):
            await task
        assert manager.control.cancellation_reason(SERIAL) == (
            "home_assistant_shutdown" if preserve_run else "config_entry_unload"
        )
        assert writes == ["start"]
        client.async_start_coverage.assert_awaited_once()
        client.async_send_user_command.assert_not_awaited()
    finally:
        confirmations[0].set()
        await asyncio.gather(task, teardown, return_exceptions=True)
