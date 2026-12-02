"""Go to room and summon to sink with an active or idle robot."""

from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.exceptions import (
    SinkLocationUnavailableError,
)
from custom_components.matic_robot.robot_controls import RobotControls
from tests.entity_test_support import _entry
from tests.plans.fakes import memory_manager


@pytest.mark.parametrize(
    "held_task",
    [
        {"cleaning": True},
        {"cleaning": False, "paused": True},
        {"cleaning": True, "charging": True},
    ],
    ids=["cleaning", "paused", "docked_to_recharge"],
)
async def test_sink_summon_keeps_the_plan_driving_the_task_it_joins(
    hass, held_task: dict[str, bool]
) -> None:
    """The robot carries its task, and the owning plan, through the sink visit."""
    entry = _entry()
    state = entry.runtime_data.session.state.value
    entry.runtime_data.session.state.set(
        replace(state, operational=replace(state.operational, **held_task))
    )
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    try:
        await vacuum.MaticVacuum(entry).async_send_command("sink_summon")
    finally:
        plan_lock.release()

    entry.runtime_data.session.client.async_go_to_posture.assert_awaited_once()
    assert manager.control.managed_motion_is_current(serial_number, token)
    assert not manager.control.cancellation_event(serial_number).is_set()


async def test_sink_summon_refuses_when_the_task_ends_while_queued(hass) -> None:
    """A task ending behind the command lock must not send motion under it."""
    entry = _entry()
    session = entry.runtime_data.session
    state = session.state.value
    session.state.set(
        replace(state, operational=replace(state.operational, cleaning=True))
    )
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    command_lock = manager.control.command_lock(serial_number)
    await command_lock.acquire()
    task = asyncio.create_task(
        vacuum.MaticVacuum(entry).async_send_command("sink_summon")
    )
    try:
        for _ in range(30):
            waiters = getattr(command_lock, "_waiters", None)
            if waiters is not None and any(not waiter.done() for waiter in waiters):
                break
            await asyncio.sleep(0)
        else:
            pytest.fail("Sink summon never queued for the command lock")

        session.state.set(
            replace(state, operational=replace(state.operational, cleaning=False))
        )
        command_lock.release()
        with pytest.raises(HomeAssistantError) as raised:
            await task
    finally:
        if command_lock.locked():
            command_lock.release()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    assert raised.value.translation_key == "robot_task_changed"
    session.client.async_go_to_posture.assert_not_awaited()
    assert manager.control.managed_motion_is_current(serial_number, token)


async def test_sink_summon_without_a_task_replaces_a_docked_plan(hass) -> None:
    """A plan docked between rooms holds no task, so the summon is new motion."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    try:
        await vacuum.MaticVacuum(entry).async_send_command("sink_summon")
    finally:
        plan_lock.release()

    entry.runtime_data.session.client.async_go_to_posture.assert_awaited_once()
    assert not manager.control.managed_motion_is_current(serial_number, token)
    assert manager.control.cancellation_event(serial_number).is_set()


async def test_sink_summon_decides_ownership_after_the_lookup(hass) -> None:
    """A task that ends while the sink posture is read leaves new motion."""
    entry = _entry()
    session = entry.runtime_data.session
    state = session.state.value
    session.state.set(
        replace(state, operational=replace(state.operational, cleaning=True))
    )
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)

    async def task_ends(_floor_plan):
        session.state.set(
            replace(state, operational=replace(state.operational, cleaning=False))
        )
        return b"synthetic-posture"

    session.client.async_get_sink_posture.side_effect = task_ends
    await vacuum.MaticVacuum(entry).async_send_command("sink_summon")

    session.client.async_go_to_posture.assert_awaited_once()
    assert not manager.control.managed_motion_is_current(serial_number, token)


@pytest.mark.parametrize("failure", ["no_sink", "stale_map"])
async def test_sink_summon_that_cannot_go_keeps_a_docked_plan(
    hass, failure: str
) -> None:
    """A refused summon never takes ownership from a plan docked between rooms."""
    entry = _entry(idle=True)
    if failure == "no_sink":
        entry.runtime_data.session.client.async_get_sink_posture.side_effect = (
            SinkLocationUnavailableError("synthetic")
        )
    else:
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)

    with pytest.raises(ServiceValidationError):
        await vacuum.MaticVacuum(entry).async_send_command("sink_summon")

    entry.runtime_data.session.client.async_go_to_posture.assert_not_awaited()
    assert manager.control.managed_motion_is_current(serial_number, token)
    assert not manager.control.cancellation_event(serial_number).is_set()


async def test_sink_summon_without_a_task_cancels_a_recovering_plan(hass) -> None:
    """A plan reconnecting after a restart is replaced like any direct motion."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    await manager.ledger.async_begin_run(
        serial_number, "plan", "run", 2, trigger="user", service="run_selected_plan"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        serial_number, "run", {"version": 1, "phase": "handoff", "leg_index": 1}
    )
    generation = manager.control.motion_generation(serial_number)

    await vacuum.MaticVacuum(entry).async_send_command("sink_summon")

    entry.runtime_data.session.client.async_go_to_posture.assert_awaited_once()
    assert manager.control.cancellation_event(serial_number).is_set()
    assert manager.control.motion_generation(serial_number) != generation


async def test_go_to_room_keeps_the_plan_driving_the_task_it_joins(hass) -> None:
    """Go to room follows the sink summon: a held task keeps its plan."""
    entry = _entry()
    state = entry.runtime_data.session.state.value
    entry.runtime_data.session.state.set(
        replace(state, operational=replace(state.operational, cleaning=True))
    )
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    try:
        await RobotControls(None, entry, None).async_go_to_room("Kitchen")
    finally:
        plan_lock.release()

    entry.runtime_data.session.client.async_go_to_room.assert_awaited_once()
    assert manager.control.managed_motion_is_current(serial_number, token)
    assert not manager.control.cancellation_event(serial_number).is_set()


@pytest.mark.parametrize("room", ["Kitchen", "Attic"])
async def test_go_to_room_without_a_task_owns_motion_only_when_it_goes(
    hass, room: str
) -> None:
    """An unknown room is refused before it can replace a docked plan."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)

    if room == "Attic":
        with pytest.raises(ServiceValidationError):
            await RobotControls(None, entry, None).async_go_to_room(room)
        entry.runtime_data.session.client.async_go_to_room.assert_not_awaited()
        assert manager.control.managed_motion_is_current(serial_number, token)
        return
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    try:
        await RobotControls(None, entry, None).async_go_to_room(room)
    finally:
        plan_lock.release()
    entry.runtime_data.session.client.async_go_to_room.assert_awaited_once()
    assert not manager.control.managed_motion_is_current(serial_number, token)
    assert manager.control.cancellation_event(serial_number).is_set()
