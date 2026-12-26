"""Stop and Pause must interrupt every command confirmation under the lock."""

import asyncio
from uuid import UUID

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    QueueAction,
    UserCommand,
)
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.plans.fakes import memory_manager
from tests.test_entities import _entry
from tests.test_plan_area_commands import _plan_area_vacuum

SERIAL = "synthetic-serial"
SESSION = UUID("33333333-3333-4333-8333-333333333333")


def test_rearming_stop_preserves_owner_and_extends_deadline(hass):
    control = memory_manager(hass).control
    control.arm_stop_pending(SERIAL, 1)
    first = control.actor(SERIAL).stop_fence
    control.arm_stop_pending(SERIAL, 10)
    second = control.actor(SERIAL).stop_fence
    assert first is not None and second is not None
    assert first.token == second.token
    assert first.deadline < second.deadline


@pytest.mark.parametrize("confirmation", ["mixed", "normal", "area", "queue"])
@pytest.mark.parametrize("interrupt", ["stop", "pause"])
async def test_confirmation_yields_to_interrupt(hass, confirmation, interrupt):
    if confirmation == "area":
        entry, manager, commands, area = _plan_area_vacuum(hass)
    else:
        entry = _entry()
        manager = memory_manager(hass)
        entry.runtime_data.cleaning_plans = manager
        commands = vacuum.MaticVacuum(entry)._commands
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client
    entered, release = asyncio.Event(), asyncio.Event()

    async def hold_confirmation(*_args, **kwargs):
        entered.set()
        signal = kwargs.get("confirmation_cancel")
        if signal is None:
            await release.wait()
        else:
            await signal.wait()
            raise ConfirmationInterrupted("Interrupted readback")

    floor = entry.runtime_data.session.floor.value
    if confirmation == "area":
        client.async_start_custom_coverage.side_effect = hold_confirmation
        start = commands.async_start_plan_leg(area)
    elif confirmation == "queue":
        entry = _entry()
        # Queue edits require an actively cleaning robot.
        from dataclasses import replace

        entry.runtime_data.cleaning_plans = manager
        session = entry.runtime_data.session
        state = session.state.value
        session.state.set(
            replace(state, operational=replace(state.operational, cleaning=True))
        )
        entity = vacuum.MaticVacuum(entry)
        commands = entity._commands
        client = session.client
        client.async_change_queue = hold_confirmation
        start = commands.async_change_queue(QueueAction.SKIP, floor.rooms[0].id)
    else:
        token = manager.control.begin_managed_motion(SERIAL)
        if confirmation == "mixed":
            client.async_start_mixed_coverage = hold_confirmation
            options = {
                "ordered": True,
                "room_coverage": [CoverageSetting.QUICK, CoverageSetting.OPTIMAL],
                "room_modes": [CleaningMode.VACUUM, CleaningMode.MOP],
            }
        else:
            client.async_start_coverage.side_effect = hold_confirmation
            options = {}
        start = commands.async_clean_rooms(
            list(floor.rooms), motion_token=token, managed_session_id=SESSION, **options
        )
    task = asyncio.create_task(start)
    action = None
    try:
        await asyncio.wait_for(entered.wait(), 1)
        action = asyncio.create_task(
            entity.async_stop() if interrupt == "stop" else entity.async_pause()
        )
        await asyncio.wait_for(asyncio.shield(action), 1)
        assert not release.is_set()
        sent = [call.args[0] for call in client.async_send_user_command.await_args_list]
        assert sent == [UserCommand.STOP if interrupt == "stop" else UserCommand.PAUSE]
        with pytest.raises(
            HomeAssistantError
            if confirmation == "queue"
            else ManagedMotionReplacedError
        ):
            await task
    finally:
        release.set()
        for pending in (task, action):
            if pending is not None:
                if not pending.done():
                    pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
