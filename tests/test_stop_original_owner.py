"""An accepted Stop still reaches the robot if its run finishes first."""

import asyncio
from unittest.mock import patch

import pytest
from homeassistant.core import ServiceCall

from custom_components.matic_robot import service_execution, vacuum
from custom_components.matic_robot.client import UserCommand
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.stop_return import admit_stop, mark_stop_transmitted
from tests.plans.fakes import memory_manager
from tests.test_entities import _entry

SERIAL = "synthetic-serial"


@pytest.mark.parametrize("route", ["vacuum", "service"])
@pytest.mark.parametrize(
    "intervening",
    [
        "none",
        "active_original",
        "unregister",
        "reason",
        "motion",
        "stop",
        "active_run",
        "finished_run",
        "completed",
        "wrong_reason",
    ],
)
async def test_stop_waiting_for_lock_checks_original_owner(hass, route, intervening):
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    await manager.ledger.async_begin_run(
        SERIAL,
        "plan",
        "original",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        SERIAL,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="original",
    )
    manager.control.begin_managed_motion(SERIAL)
    plan_lock = manager.control.lock(SERIAL)
    command_lock = manager.control.command_lock(SERIAL)
    await plan_lock.acquire()
    await command_lock.acquire()
    if intervening == "unregister":
        manager.control.register_run_task(SERIAL)
    call = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )

    async def dispatch(*args, **kwargs):
        await entity.async_return_to_base()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, {}),
        ),
        patch.object(type(hass.services), "async_call", side_effect=dispatch),
        patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop") as watch,
    ):
        task = asyncio.create_task(
            entity.async_stop()
            if route == "vacuum"
            else service_execution._async_stop_intelligent_cleaning(
                hass, manager, call, ["vacuum.test"]
            )
        )
        try:
            await asyncio.sleep(0)
            assert manager.control.cancellation_reason(SERIAL) == "managed_stop"
            if intervening != "active_original":
                assert await manager.ledger.async_finish_run(
                    SERIAL,
                    "original",
                    "completed" if intervening == "completed" else "cancelled",
                    "other" if intervening == "wrong_reason" else "managed_stop",
                    0,
                    cause="managed_cancellation",
                )
            plan_lock.release()
            if intervening == "unregister":
                manager.control.unregister_run_task(SERIAL)
                assert manager.control.cancellation_reason(SERIAL) is None
            if intervening == "reason":
                manager.control.actor(
                    SERIAL
                ).cancellation_reason = "config_entry_unload"
            elif intervening == "motion":
                manager.control.begin_managed_motion(SERIAL)
            elif intervening == "stop":
                manager.control.actor(SERIAL).stop_request_generation += 1
            elif intervening in {"active_run", "finished_run"}:
                await manager.ledger.async_begin_run(
                    SERIAL,
                    "plan",
                    "replacement",
                    1,
                    trigger="user",
                    service="run_selected_plan",
                )
                if intervening == "finished_run":
                    assert await manager.ledger.async_finish_run(
                        SERIAL, "replacement", "completed", "all_rooms_verified", 1
                    )
            command_lock.release()
            await task
        finally:
            if command_lock.locked():
                command_lock.release()
            if plan_lock.locked():
                plan_lock.release()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    commands = entry.runtime_data.session.client.async_send_user_command
    if intervening in {"none", "active_original", "unregister"}:
        assert commands.await_count == 1
        assert commands.await_args.args == (UserCommand.STOP,)
        assert manager.control.pending_stop_run_id(SERIAL) == "original"
        watch.assert_called_once()
    else:
        commands.assert_not_awaited()
        watch.assert_not_called()


@pytest.mark.parametrize(
    "intervening", ["finished", "replacement", "reason", "unregister"]
)
async def test_owner_change_during_stop_checkpoint(hass, intervening):
    manager = memory_manager(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "original", 1, trigger="user", service="run_selected_plan"
    )
    await manager.ledger.async_mark_started(
        SERIAL,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="original",
    )
    lock = manager.control.lock(SERIAL)
    await lock.acquire()
    if intervening == "unregister":
        manager.control.register_run_task(SERIAL)
    entered = asyncio.Event()
    release = asyncio.Event()

    async def checkpoint(*args, **kwargs):
        entered.set()
        await release.wait()

    async def stop():
        async with admit_stop(manager, SERIAL) as admission:
            return admission

    with patch.object(manager.recovery, "async_checkpoint_stop_intent", checkpoint):
        task = asyncio.create_task(stop())
        try:
            await asyncio.wait_for(entered.wait(), 1)
            assert await manager.ledger.async_finish_run(
                SERIAL, "original", "cancelled", "managed_stop", 0
            )
            lock.release()
            if intervening == "unregister":
                manager.control.unregister_run_task(SERIAL)
                assert manager.control.cancellation_reason(SERIAL) is None
            if intervening == "replacement":
                await manager.ledger.async_begin_run(
                    SERIAL,
                    "plan",
                    "replacement",
                    1,
                    trigger="user",
                    service="run_selected_plan",
                )
            elif intervening == "reason":
                manager.control.actor(
                    SERIAL
                ).cancellation_reason = "config_entry_unload"
            release.set()
            admission = await task
        finally:
            release.set()
            if lock.locked():
                lock.release()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    if intervening not in {"finished", "unregister"}:
        assert admission is None
    else:
        assert admission is not None and admission.run_id == "original"


async def test_unmanaged_idle_service_stop_docks_directly(hass):
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    call = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "include_unmanaged": True},
    )

    async def dispatch(*args, **kwargs):
        await entity.async_return_to_base()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, {}),
        ),
        patch.object(type(hass.services), "async_call", side_effect=dispatch),
        patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop") as watch,
    ):
        await service_execution._async_stop_intelligent_cleaning(
            hass, manager, call, ["vacuum.test"]
        )
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.DOCK, on_transmitted=mark_stop_transmitted
    )
    watch.assert_not_called()


async def test_a_deferred_stop_does_not_adopt_a_finished_run(hass):
    from custom_components.matic_robot.plan_model import PlanStopDecision

    manager = memory_manager(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "original", 1, trigger="user", service="run_selected_plan"
    )

    async def stop():
        async with admit_stop(manager, SERIAL) as admission:
            return admission

    with patch.object(
        manager.control, "request_stop", return_value=PlanStopDecision("after_room")
    ):
        async with manager.control.command_lock(SERIAL):
            waiting = asyncio.create_task(stop())
            await asyncio.sleep(0)
            assert not waiting.done()
            assert await manager.ledger.async_finish_run(
                SERIAL, "original", "cancelled", "managed_stop", 0
            )
        assert await asyncio.wait_for(waiting, 1) is None
