"""Managed Stop policy must preserve graceful starts and report its own cause."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.matic_robot.managed_executor import PlanRun
from custom_components.matic_robot.managed_leg import _LegRun
from custom_components.matic_robot.managed_run import PlanCancelledError
from custom_components.matic_robot.plan_model import CleaningRoom, PlanStopDecision
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from custom_components.matic_robot.service_execution import _async_reserve_stop
from custom_components.matic_robot.stop_return import admit_stop
from tests.plans.fakes import memory_manager

SERIAL = "serial"


@pytest.mark.parametrize("behavior", ["after_room", "immediate"])
async def test_stop_interrupts_confirmation_only_for_immediate_policy(hass, behavior):
    manager = memory_manager(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run", 1, trigger="user", service="run_selected_plan"
    )
    await manager.ledger.async_mark_started(
        SERIAL,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="run",
    )
    plan_lock = manager.control.lock(SERIAL)
    command_lock = manager.control.command_lock(SERIAL)
    await plan_lock.acquire()
    await command_lock.acquire()
    signal = manager.control.confirmation_signal(SERIAL)

    async def stop():
        async with admit_stop(manager, SERIAL) as admission:
            return admission

    try:
        with (
            patch.object(
                manager.control,
                "smart_stop_decision",
                return_value=PlanStopDecision(behavior),
            ),
            patch.object(manager.recovery, "async_checkpoint_stop_intent", AsyncMock()),
        ):
            task = asyncio.create_task(stop())
            await asyncio.sleep(0)
            assert not task.done()
            assert signal.is_set() is (behavior == "immediate")
            command_lock.release()
            admission = await task
            assert admission is not None and admission.behavior == behavior
    finally:
        if command_lock.locked():
            command_lock.release()
        plan_lock.release()


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("managed_stop", "managed_stop"),
        ("motion_replaced", "managed_replaced"),
        (None, "managed_replaced"),
    ],
)
async def test_cancelled_run_prefers_explicit_stop_reason(hass, reason, expected):
    manager = memory_manager(hass)
    manager.control.actor(SERIAL).cancellation_reason = reason
    execution = SimpleNamespace(hass=hass, manager=manager, serial_number=SERIAL)
    error = PlanCancelledError()
    error.__cause__ = ManagedMotionReplacedError("confirmation interrupted")
    PlanRun.cancelled(execution, error)
    assert execution.ending[1] == expected


async def test_managed_only_stop_without_a_run_does_not_interrupt(hass):
    manager = memory_manager(hass)
    signal = manager.control.confirmation_signal(SERIAL)
    assert await _async_reserve_stop(manager, SERIAL, {}) == "not_sent"
    assert not signal.is_set()


@pytest.mark.parametrize(
    ("reason", "cause"),
    [
        ("managed_stop", "managed_cancellation"),
        ("motion_replaced", "replacement"),
        (None, "replacement"),
    ],
)
async def test_interrupted_confirmation_announces_its_stop_cause(hass, reason, cause):
    manager = memory_manager(hass)
    manager.control.actor(SERIAL).cancellation_reason = reason
    manager.ledger.async_mark_cancelled = AsyncMock()
    room = CleaningRoom("kitchen", "Kitchen", "vacuum", "standard")
    announce = patch.object(_LegRun, "announce")
    with announce as recorded:
        leg = SimpleNamespace(
            hass=hass,
            manager=manager,
            serial_number=SERIAL,
            active_room=room,
            plan_id="plan",
            announce=recorded,
        )
        with pytest.raises(PlanCancelledError):
            await _LegRun.async_end_failed(leg, ManagedMotionReplacedError())
    manager.ledger.async_mark_cancelled.assert_awaited_once_with(SERIAL, "plan", room)
    recorded.assert_called_once_with(
        room, "cancelled", reason_code="managed_cancelled", cause=cause
    )
