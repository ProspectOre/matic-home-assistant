"""Vacuum Stop ownership across pending, managed and external motion."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.commands import (
    UserCommand,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    PlanStopDecision,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.robot_commands import RobotCommands
from custom_components.matic_robot.stop_return import admit_stop
from tests.entity_test_support import _entry
from tests.plans.fakes import memory_manager


@pytest.mark.parametrize(
    "operational_changes",
    [
        {"cleaning": False, "returning": True},
        {"cleaning": False, "error_codes": (327,)},
        {"cleaning": False, "charging": True, "low_charge": True},
        {"cleaning": True, "charging": True, "low_charge": False},
        {"cleaning": True, "charging_idle": True, "low_charge": False},
        {"cleaning": False, "paused": True, "charging": True},
        {"cleaning": False, "paused": True, "charging": True, "error_codes": (999,)},
    ],
)
async def test_return_to_base_stops_resumable_firmware_task(
    hass, operational_changes
) -> None:
    """OEM STOP owns the graceful return after an active task."""
    entry = _entry(idle=True)
    state = entry.runtime_data.session.state.value
    entry.runtime_data.session.state.set(
        replace(state, operational=replace(state.operational, **operational_changes))
    )
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)

    await entity.async_return_to_base()

    client = entry.runtime_data.session.client
    assert [
        item.args[0] for item in client.async_send_user_command.await_args_list
    ] == [UserCommand.STOP]
    assert "stop_fence_expires_at" in manager.repository.robot("synthetic-serial")
    manager.repository.store.async_save.assert_awaited_once()


async def test_return_to_base_stops_idle_robot_with_managed_plan(hass) -> None:
    """Persisted managed ownership also uses OEM STOP for the final return."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    lock = manager.control.lock("synthetic-serial")
    await lock.acquire()
    try:
        await entity.async_return_to_base()
    finally:
        lock.release()

    client = entry.runtime_data.session.client
    assert [
        item.args[0] for item in client.async_send_user_command.await_args_list
    ] == [UserCommand.STOP]
    assert "stop_fence_expires_at" in manager.repository.robot("synthetic-serial")
    manager.repository.store.async_save.assert_awaited_once()


@pytest.mark.parametrize("action", ["async_stop", "async_return_to_base"])
async def test_entity_stop_persists_original_run_owner(hass, action):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    await manager.ledger.async_begin_run(
        "synthetic-serial",
        "plan",
        "run",
        1,
        trigger="user",
        service="run_selected_plan",
    )
    await manager.ledger.async_mark_started(
        "synthetic-serial",
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="run",
    )
    entity = vacuum.MaticVacuum(entry)
    await getattr(entity, action)()
    restored = CleaningPlanManager(hass)
    restored.repository.store = SimpleNamespace(
        async_save=AsyncMock(),
        async_load=AsyncMock(return_value=deepcopy(manager.repository.data)),
    )
    await restored.async_load()
    assert restored.control.pending_stop_run_id("synthetic-serial") == "run"
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


@pytest.mark.parametrize(
    ("action", "managed_stop_dispatch", "expected_reason"),
    [
        ("async_stop", True, "managed_stop"),
        ("async_return_to_base", True, "managed_stop"),
        ("async_return_to_base", False, "motion_replaced"),
    ],
)
async def test_stop_dispatch_preserves_managed_stop_reason(
    hass, action, managed_stop_dispatch, expected_reason
) -> None:
    """A dispatched STOP keeps the managed cancellation classification."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    await manager.catalog.async_save_plan(
        serial_number,
        "plan",
        {
            "name": "Plan",
            "enabled": True,
            "finish_current_room": False,
            "rooms": [],
        },
    )
    await manager.ledger.async_begin_run(
        serial_number,
        "plan",
        "run",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="run",
    )
    manager.control.begin_managed_motion(serial_number)
    entity = vacuum.MaticVacuum(entry)
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    try:
        manager.control.mark_managed_stop(serial_number)
        if managed_stop_dispatch:
            with manager.control.managed_stop_dispatch(serial_number):
                await getattr(entity, action)()
        else:
            await getattr(entity, action)()
    finally:
        plan_lock.release()

    assert manager.control.cancellation_reason(serial_number) == expected_reason
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


async def test_stop_marks_oem_fence_and_blocks_new_motion_until_docked(hass) -> None:
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.entity_id = "vacuum.test"
    entity.hass = hass
    native_active = AsyncMock(return_value=False)
    entry.runtime_data.session.client.async_get_active_cleaning_session_state = (
        native_active
    )
    entry.runtime_data.session.client.async_get_state = AsyncMock(
        return_value=replace(
            entry.runtime_data.session.state.value.operational, charging=True
        )
    )

    await entity.async_stop()
    assert manager.control.stop_pending("synthetic-serial") is True
    assert "stop_fence_expires_at" in manager.repository.robot("synthetic-serial")
    manager.repository.store.async_save.assert_awaited_once()
    state = entry.runtime_data.session.state.value
    entry.runtime_data.session.state.set(
        replace(
            state,
            operational=replace(
                state.operational,
                cleaning=True,
                charging=False,
                returning=False,
            ),
        )
    )
    hass.states.async_set("vacuum.test", "cleaning")
    with pytest.raises(ServiceValidationError) as blocked:
        await entity._commands.async_ensure_stop_settled("synthetic-serial")
    assert blocked.value.translation_key == "robot_stop_pending"

    state = entry.runtime_data.session.state.value
    entry.runtime_data.session.state.set(
        replace(
            state,
            operational=replace(
                state.operational,
                cleaning=False,
                charging=True,
                returning=False,
            ),
        )
    )
    hass.states.async_set("vacuum.test", "charging")
    native_active.return_value = True
    with pytest.raises(ServiceValidationError) as native_blocked:
        await entity._commands.async_ensure_stop_settled("synthetic-serial")
    assert native_blocked.value.translation_key == "robot_stop_pending"
    assert manager.control.stop_pending("synthetic-serial") is True

    native_active.return_value = False
    await entity._commands.async_ensure_stop_settled("synthetic-serial")
    assert manager.control.stop_pending("synthetic-serial") is False
    assert "stop_fence_expires_at" not in manager.repository.robot("synthetic-serial")
    assert manager.repository.store.async_save.await_count == 2


async def test_queued_stop_fence_is_rechecked_inside_command_lock(hass) -> None:
    """Commands queued behind STOP cannot bypass its newly created fence."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    lock = manager.control.command_lock("synthetic-serial")
    await lock.acquire()

    async def wait_for_queued_commands(count: int) -> None:
        for _ in range(30):
            waiters = getattr(lock, "_waiters", None)
            if (
                waiters is not None
                and sum(not waiter.done() for waiter in waiters) >= count
            ):
                return
            await asyncio.sleep(0)
        pytest.fail(f"{count} commands did not reach the command lock")

    stop_task = asyncio.create_task(entity.async_stop())
    await wait_for_queued_commands(1)
    clean_task = asyncio.create_task(entity.async_start())
    await wait_for_queued_commands(2)
    pause_task = asyncio.create_task(entity.async_pause())
    await wait_for_queued_commands(3)
    lock.release()

    await stop_task
    for task in (clean_task, pause_task):
        with pytest.raises(ServiceValidationError) as blocked:
            await task
        assert blocked.value.translation_key == "robot_stop_pending"

    client = entry.runtime_data.session.client
    assert [
        item.args[0] for item in client.async_send_user_command.await_args_list
    ] == [UserCommand.STOP]
    client.async_start_coverage.assert_not_awaited()


async def test_unload_drains_accepted_stop_before_closing_metadata(hass) -> None:
    """An admitted policy decision and checkpoint finish across teardown."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    checkpoint_started = asyncio.Event()
    release_checkpoint = asyncio.Event()
    entered_send = asyncio.Event()
    release_send = asyncio.Event()
    client = entry.runtime_data.session.client
    checkpoint = manager.recovery.async_checkpoint_stop_intent

    async def delayed_checkpoint(serial_number: str, behavior: str, **kwargs) -> None:
        checkpoint_started.set()
        await release_checkpoint.wait()
        await checkpoint(serial_number, behavior, **kwargs)

    manager.recovery.async_checkpoint_stop_intent = delayed_checkpoint

    async def delayed_send(command: UserCommand) -> None:
        assert command is UserCommand.STOP
        entered_send.set()
        await release_send.wait()

    client.async_send_user_command.side_effect = delayed_send
    stop = asyncio.create_task(entity.async_stop())
    close: asyncio.Task[None] | None = None
    try:
        await checkpoint_started.wait()
        manager.control.begin_command_teardown("synthetic-serial")
        release_checkpoint.set()
        await entered_send.wait()
        close = asyncio.create_task(
            manager.control.async_close_command_admission_and_wait("synthetic-serial")
        )
        await asyncio.sleep(0)
        assert not close.done()

        release_send.set()
        await stop
        await close
        assert manager.control.stop_pending("synthetic-serial")
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            await entity._commands.async_send_user_command(UserCommand.PAUSE)
        assert [
            call.args[0] for call in client.async_send_user_command.call_args_list
        ] == [UserCommand.STOP]
    finally:
        release_checkpoint.set()
        release_send.set()
        pending = [stop]
        if close is not None:
            pending.append(close)
        await asyncio.gather(*pending, return_exceptions=True)


async def test_stop_retains_run_id_when_run_finishes_during_checkpoint(hass) -> None:
    """The accepted Stop owns its run correlation across checkpoint waits."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    await manager.ledger.async_begin_run(
        serial_number,
        "plan",
        "run",
        1,
        trigger="user",
        service="run_selected_plan",
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="run",
    )
    entity = vacuum.MaticVacuum(entry)
    entity.entity_id = "vacuum.test"
    entity.hass = hass
    checkpoint = manager.recovery.async_checkpoint_stop_intent
    checkpoint_started = asyncio.Event()
    release_checkpoint = asyncio.Event()

    async def delayed_checkpoint(serial: str, behavior: str, **kwargs) -> None:
        checkpoint_started.set()
        await release_checkpoint.wait()
        await checkpoint(serial, behavior, **kwargs)

    manager.recovery.async_checkpoint_stop_intent = delayed_checkpoint
    with patch.object(vacuum, "schedule_dock_after_stop") as schedule_dock:
        stop = asyncio.create_task(entity.async_stop())
        try:
            await checkpoint_started.wait()
            assert manager.ledger.active_run_id(serial_number) == "run"
            assert await manager.ledger.async_finish_run(
                serial_number,
                "run",
                "cancelled",
                "managed_stop",
                0,
                cause="managed_cancellation",
            )
            assert manager.ledger.active_run_id(serial_number) is None
            release_checkpoint.set()
            await stop
        finally:
            release_checkpoint.set()
            if not stop.done():
                await asyncio.gather(stop, return_exceptions=True)

    assert manager.control.pending_stop_run_id(serial_number) == "run"
    schedule_dock.assert_called_once()
    assert schedule_dock.call_args.kwargs["run_id"] == "run"
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


async def test_late_stop_after_teardown_does_not_mutate_managed_run(hass) -> None:
    """A rejected late Stop cannot alter the run it is meant to preserve."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    generation = manager.control.motion_generation(serial_number)
    cancellation = manager.control.cancellation_event(serial_number)
    assert not cancellation.is_set()
    manager.control.begin_command_teardown(serial_number)
    checkpoint = AsyncMock()
    manager.recovery.async_checkpoint_stop_intent = checkpoint

    with patch.object(
        manager.control, "request_stop", wraps=manager.control.request_stop
    ) as request_stop:
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            await entity.async_stop()

    request_stop.assert_not_called()
    assert manager.control.motion_generation(serial_number) == generation
    assert manager.control.managed_motion_is_current(serial_number, token)
    assert not cancellation.is_set()
    checkpoint.assert_not_awaited()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_after_room_stop_keeps_managed_owner(hass) -> None:
    """The graceful policy checkpoints intent without replacing the active run."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    serial_number = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial_number)
    decision = SimpleNamespace(behavior="after_room")

    with (
        patch.object(
            manager.control, "request_stop", return_value=decision
        ) as request_stop,
        patch.object(
            manager.recovery, "async_checkpoint_stop_intent", new_callable=AsyncMock
        ) as checkpoint,
    ):
        await entity.async_stop()

    request_stop.assert_called_once_with(serial_number)
    checkpoint.assert_awaited_once_with(serial_number, "after_room", run_id=None)
    assert manager.control.managed_motion_is_current(serial_number, token)
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_after_room_stop_freezes_its_target_in_the_admission_checkpoint(
    hass,
) -> None:
    manager = memory_manager(hass)
    serial_number = "synthetic-serial"
    run_id = "smart-stop-run"
    await manager.ledger.async_begin_run(
        serial_number,
        "plan",
        run_id,
        1,
        trigger="user",
        service="run_selected_plan",
    )
    manager.repository.robot(serial_number)["last_run"]["recovery_checkpoint"] = {
        "stop_intent": None
    }
    target = {"kind": "room", "id": "kitchen", "name": "Kitchen"}
    with patch.object(
        manager.control,
        "request_stop",
        return_value=PlanStopDecision("after_room", target=target),
    ):
        async with admit_stop(manager, serial_number) as admitted:
            assert admitted is not None
            assert admitted.target == target

    stored_run = manager.repository.robot(serial_number)["last_run"]
    assert stored_run["recovery_checkpoint"]["stop_intent"] == "after_room"
    assert stored_run["stop_intent"] == "after_room"
    assert stored_run["smart_stop_target"] == target


async def test_queued_stop_rechecks_teardown_before_stop_policy(hass) -> None:
    """A Stop queued before teardown is rejected before changing plan state."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    serial_number = "synthetic-serial"
    lock = manager.control.command_lock(serial_number)
    await lock.acquire()

    async def wait_for_command_waiter() -> None:
        for _ in range(30):
            waiters = getattr(lock, "_waiters", None)
            if waiters is not None and any(not waiter.done() for waiter in waiters):
                return
            await asyncio.sleep(0)
        pytest.fail("Stop did not reach the command lock")

    with patch.object(
        manager.control, "request_stop", wraps=manager.control.request_stop
    ) as request_stop:
        stop = asyncio.create_task(entity.async_stop())
        try:
            await wait_for_command_waiter()
            generation = manager.control.motion_generation(serial_number)
            manager.control.begin_command_teardown(serial_number)
        finally:
            lock.release()
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            await stop

    request_stop.assert_not_called()
    assert manager.control.motion_generation(serial_number) == generation
    assert not manager.control.cancellation_event(serial_number).is_set()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_admitted_coverage_finishes_after_teardown_fence(hass) -> None:
    """Teardown drains an external command admitted before the fence."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    client = entry.runtime_data.session.client
    preflight_started = asyncio.Event()
    release_preflight = asyncio.Event()

    async def delayed_preflight(*_args, **kwargs) -> None:
        preflight_started.set()
        await release_preflight.wait()
        kwargs["require_current"]()

    client.async_start_coverage.side_effect = delayed_preflight
    start = asyncio.create_task(entity.async_start())
    try:
        await asyncio.wait_for(preflight_started.wait(), timeout=3)
        manager.control.begin_command_teardown("synthetic-serial")
        release_preflight.set()
        await start
    finally:
        release_preflight.set()
        if not start.done():
            await asyncio.gather(start, return_exceptions=True)

    client.async_start_coverage.assert_awaited_once()
    entry.runtime_data.session.heartbeat.async_request_refresh.assert_awaited_once()


async def test_command_admission_closure_rejects_late_managed_dispatch(hass) -> None:
    """A managed task that reaches command admission after unload cannot dispatch."""
    manager = memory_manager(hass)
    token = manager.control.begin_managed_motion("synthetic-serial")
    await manager.control.async_close_command_admission_and_wait("synthetic-serial")
    dispatch = AsyncMock()

    with pytest.raises(HomeAssistantError, match="unavailable during unload"):
        async with manager.control.managed_command("synthetic-serial", token):
            await dispatch()

    dispatch.assert_not_awaited()


@pytest.mark.parametrize(
    "command", ["resume", "clean_all", "sink_summon", "go_to_room"]
)
@pytest.mark.parametrize("waiting_check", [1, 2])
async def test_stop_cancels_undispatched_direct_motion(
    hass, command: str, waiting_check: int
) -> None:
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entered = asyncio.Event()
    release = asyncio.Event()
    checks = 0

    async def delayed(_serial: str) -> None:
        nonlocal checks
        checks += 1
        if checks == waiting_check:
            entered.set()
            await release.wait()

    with patch.object(RobotCommands, "async_ensure_stop_settled", side_effect=delayed):
        task = asyncio.create_task(
            entity._commands.async_clean()
            if command == "clean_all"
            else entity.async_send_command(command, {"room": "Kitchen"})
        )
        await entered.wait()
        manager.control.request_stop("synthetic-serial")
        release.set()
        with pytest.raises(ServiceValidationError, match="superseded"):
            await task
    client = entry.runtime_data.session.client
    client.async_start_coverage.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
    client.async_go_to_posture.assert_not_awaited()
    client.async_go_to_room.assert_not_awaited()


async def test_stop_supersedes_direct_room_clean_queued_for_command_lock(hass) -> None:
    """A queued direct room clean cannot replace a Stop issued while it waits."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    serial_number = "synthetic-serial"
    lock = manager.control.command_lock(serial_number)
    await lock.acquire()

    task = asyncio.create_task(entity._commands.async_clean(["Study"]))
    for _ in range(30):
        waiters = getattr(lock, "_waiters", None)
        if waiters is not None and any(not waiter.done() for waiter in waiters):
            break
        await asyncio.sleep(0)
    else:
        lock.release()
        await task
        pytest.fail("Direct room clean never queued for the command lock")

    manager.control.request_stop(serial_number)
    lock.release()

    with pytest.raises(ServiceValidationError, match="superseded"):
        await task
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()


@pytest.mark.parametrize("command", ["clean_rooms", "resume", "return_home"])
async def test_after_room_stop_supersedes_queued_direct_motion(
    hass, command: str
) -> None:
    """A graceful Stop preserves its run and fences older direct motion."""
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial_number = "synthetic-serial"
    room = CleaningRoom("room-2", "Study", "vacuum", "quick")
    run_id = "synthetic-managed-run"
    token = manager.control.begin_managed_motion(serial_number)
    await manager.ledger.async_begin_run(
        serial_number,
        "plan",
        run_id,
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=True,
        finish_current_room_threshold=0,
    )
    await manager.ledger.async_mark_started(serial_number, "plan", room, run_id=run_id)
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    command_lock = manager.control.command_lock(serial_number)
    await command_lock.acquire()
    entity = vacuum.MaticVacuum(entry)
    if command == "clean_rooms":
        task = asyncio.create_task(entity._commands.async_clean(["Study"]))
    elif command == "resume":
        task = asyncio.create_task(entity.async_send_command("resume"))
    else:
        task = asyncio.create_task(entity.async_return_to_base())
    try:
        for _ in range(30):
            waiters = getattr(command_lock, "_waiters", None)
            if waiters is not None and any(not waiter.done() for waiter in waiters):
                break
            await asyncio.sleep(0)
        else:
            pytest.fail("Direct room clean never queued for the command lock")

        decision = manager.control.request_stop(serial_number)
        assert decision.behavior == "after_room"
        assert manager.control.finish_room_event(serial_number).is_set()
        assert not manager.control.cancellation_event(serial_number).is_set()

        command_lock.release()
        with pytest.raises(ServiceValidationError, match="superseded"):
            await task

        assert manager.control.managed_motion_is_current(serial_number, token)
        entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()
        entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()
    finally:
        if command_lock.locked():
            command_lock.release()
        if plan_lock.locked():
            plan_lock.release()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
