"""Stop ownership across command waits, replacement runs and docking."""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.commands import (
    UserCommand,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
)
from tests.plans.fakes import memory_manager, recovery_record
from tests.service_fakes import (
    registered_handler,
    registered_services,
)


async def test_stop_service_immediately_stops_after_owner_replacement(hass) -> None:
    """A Stop after replacement must not honor a stale plan's after-room rule."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    serial_number = "synthetic-serial"
    manager = memory_manager(hass)
    run_id = "run-id"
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
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id=run_id,
    )
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    services = await registered_services(hass, manager)
    entry = entity_entry()
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    command_lock = manager.control.command_lock(serial_number)
    await command_lock.acquire()
    persistence_started = asyncio.Event()
    release_persistence = asyncio.Event()

    async def persist_replacement(*_args) -> None:
        persistence_started.set()
        await release_persistence.wait()

    async def route_return_to_base(domain, service, data, **kwargs) -> None:
        assert (domain, service, data) == (
            "vacuum",
            "return_to_base",
            {"entity_id": "vacuum.test"},
        )
        dispatch = manager.control.managed_stop_dispatch_transaction.get()
        assert dispatch is not None and dispatch[0] == serial_number
        assert kwargs["blocking"] is True
        assert kwargs["context"] is stop.context
        await asyncio.create_task(entity.async_return_to_base())

    with (
        patch.object(
            manager.control,
            "async_persist_reconciliation_removal",
            side_effect=persist_replacement,
        ),
        patch.object(
            manager.control, "request_stop", wraps=manager.control.request_stop
        ) as request,
        patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"),
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, serial_number, {}),
        ),
    ):
        services.async_call.side_effect = route_return_to_base
        replacement = asyncio.create_task(
            manager.control.async_replace_managed_motion(serial_number)
        )
        stop_task = None
        try:
            await persistence_started.wait()
            stop_task = asyncio.create_task(
                registered_handler(services, "stop_intelligent_cleaning")(stop)
            )
            for _ in range(30):
                waiters = getattr(command_lock, "_waiters", None)
                if waiters is not None and any(not waiter.done() for waiter in waiters):
                    break
                await asyncio.sleep(0)
            else:
                pytest.fail("Stop service never queued behind motion persistence")

            request.assert_not_called()
            release_persistence.set()
            await replacement
            command_lock.release()
            await stop_task

            request.assert_called_once_with(serial_number)
            assert not manager.control.managed_motion_is_current(serial_number, token)
            assert (
                manager.control.cancellation_reason(serial_number) == "motion_replaced"
            )
            assert not manager.control.finish_room_event(serial_number).is_set()
            assert manager.control.cancellation_event(serial_number).is_set()
            services.async_call.assert_awaited_once_with(
                "vacuum",
                "return_to_base",
                {"entity_id": "vacuum.test"},
                blocking=True,
                context=stop.context,
            )
            entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
                UserCommand.STOP
            )
        finally:
            release_persistence.set()
            if command_lock.locked():
                command_lock.release()
            if plan_lock.locked():
                plan_lock.release()
            for task in (replacement, stop_task):
                if task is not None and not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)


async def test_stop_service_preserves_managed_stop_reason_for_return_to_base(
    hass,
) -> None:
    """The Stop service keeps its reason across HA's nested service task."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    serial_number = "synthetic-serial"
    manager = memory_manager(hass)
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
        "run-id",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id="run-id",
    )
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    services = await registered_services(hass, manager)
    entry = entity_entry()
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )

    async def route_return_to_base(_domain, _service, _data, **_kwargs) -> None:
        await asyncio.create_task(entity.async_return_to_base())

    try:
        with (
            patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"),
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=("vacuum.test", entry, serial_number, {}),
            ),
        ):
            services.async_call.side_effect = route_return_to_base
            await registered_handler(services, "stop_intelligent_cleaning")(stop)
    finally:
        if plan_lock.locked():
            plan_lock.release()

    assert manager.control.cancellation_reason(serial_number) == "managed_stop"
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


async def test_stop_service_return_to_base_does_not_stop_replacement_motion(
    hass,
) -> None:
    """A delayed Stop Return Home cannot stop motion admitted after its request."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    serial_number = "synthetic-serial"
    manager = memory_manager(hass)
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
        "run-id",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id="run-id",
    )
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    # A direct replacement is admitted after Stop records its request, while
    # the nested Return Home service is deliberately paused.
    services = await registered_services(hass, manager)
    entry = entity_entry()
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    nested_service_started = asyncio.Event()
    release_nested_service = asyncio.Event()

    async def route_return_to_base(_domain, _service, _data, **_kwargs) -> None:
        nested_service_started.set()
        await release_nested_service.wait()
        await asyncio.create_task(entity.async_return_to_base())

    with (
        patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"),
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, serial_number, {}),
        ),
    ):
        services.async_call.side_effect = route_return_to_base
        stop_task = asyncio.create_task(
            registered_handler(services, "stop_intelligent_cleaning")(stop)
        )
        try:
            await asyncio.wait_for(nested_service_started.wait(), timeout=1)
            await entity._commands.async_clean(["Study"])
            replacement_generation = manager.control.motion_generation(serial_number)
            release_nested_service.set()
            await stop_task
        finally:
            release_nested_service.set()
            if not stop_task.done():
                stop_task.cancel()
                await asyncio.gather(stop_task, return_exceptions=True)
            if plan_lock.locked():
                plan_lock.release()

    assert manager.control.motion_generation(serial_number) == replacement_generation
    assert manager.control.cancellation_reason(serial_number) == "motion_replaced"
    entry.runtime_data.session.client.async_start_coverage.assert_awaited_once()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_stop_service_blocks_resume_until_stop_dispatch(hass) -> None:
    """A paused task cannot resume between Stop acceptance and physical STOP."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    serial_number = "synthetic-serial"
    manager = memory_manager(hass)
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
        "run-id",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id="run-id",
    )
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    services = await registered_services(hass, manager)
    entry = entity_entry(paused=True)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    dispatch_started = asyncio.Event()
    release_dispatch = asyncio.Event()

    async def route_return_to_base(_domain, _service, _data, **_kwargs) -> None:
        dispatch_started.set()
        await release_dispatch.wait()
        await asyncio.create_task(entity.async_return_to_base())

    try:
        with (
            patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"),
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=("vacuum.test", entry, serial_number, {}),
            ),
        ):
            services.async_call.side_effect = route_return_to_base
            stop_task = asyncio.create_task(
                registered_handler(services, "stop_intelligent_cleaning")(stop)
            )
            try:
                await asyncio.wait_for(dispatch_started.wait(), timeout=1)
                assert manager.control.stop_dispatch_pending(serial_number)
                with pytest.raises(ServiceValidationError) as error:
                    await entity.async_start()
                assert error.value.translation_key == "robot_stop_pending"
                release_dispatch.set()
                await stop_task
            finally:
                release_dispatch.set()
                if not stop_task.done():
                    stop_task.cancel()
                    await asyncio.gather(stop_task, return_exceptions=True)
    finally:
        if plan_lock.locked():
            plan_lock.release()

    assert not manager.control.stop_dispatch_pending(serial_number)
    entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


async def test_stale_stop_does_not_discard_replacement_room_tracking(hass) -> None:
    """The Stop tracker discard must not cross a replacement generation."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from custom_components.matic_robot.session_tracking import CleaningSessionTracker
    from tests.entity_test_support import _entry as entity_entry

    serial_number = "synthetic-serial"
    manager = memory_manager(hass)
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
        "run-id",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.ledger.async_mark_started(
        serial_number,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id="run-id",
    )
    plan_lock = manager.control.lock(serial_number)
    await plan_lock.acquire()
    services = await registered_services(hass, manager)
    entry = entity_entry()
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    tracker = CleaningSessionTracker()
    entry.runtime_data.session.heartbeat.async_discard_current_room = lambda: (
        tracker.discard_current_room(now=dt_util.utcnow())
    )
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    stop_lock_released = asyncio.Event()
    replacement_started = asyncio.Event()
    original_external_command = manager.control.external_command

    @asynccontextmanager
    async def release_stop_lock_for_replacement(serial: str):
        async with original_external_command(serial):
            yield
        stop_lock_released.set()
        await replacement_started.wait()

    async def route_return_to_base(_domain, _service, _data, **_kwargs) -> None:
        await asyncio.create_task(entity.async_return_to_base())

    with (
        patch.object(
            manager.control, "external_command", release_stop_lock_for_replacement
        ),
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, serial_number, {}),
        ),
    ):
        services.async_call.side_effect = route_return_to_base
        stop_task = asyncio.create_task(
            registered_handler(services, "stop_intelligent_cleaning")(stop)
        )
        try:
            await asyncio.wait_for(stop_lock_released.wait(), timeout=1)
            await entity._commands.async_clean(["Study"])
            tracker.update(
                cleaning=True,
                current_area="Study",
                room_names=("Study",),
                now=dt_util.utcnow(),
            )
            tracker.confirm_room_completed("Study")
            replacement_started.set()
            await stop_task
        finally:
            replacement_started.set()
            if not stop_task.done():
                stop_task.cancel()
                await asyncio.gather(stop_task, return_exceptions=True)
            if plan_lock.locked():
                plan_lock.release()

    assert manager.control.cancellation_reason(serial_number) == "motion_replaced"
    assert tracker._current_room == "Study"
    assert tracker._active_started_at is not None
    assert tracker._confirmed_rooms == {"Study"}
    entry.runtime_data.session.client.async_start_coverage.assert_awaited_once()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("route", ["service", "vacuum"])
@pytest.mark.parametrize("wait_stage", ["checkpoint", "replacement"])
async def test_stop_checkpoint_does_not_target_replacement_run(
    hass, route, wait_stage
) -> None:
    """Replacing the owner during persistence cannot inherit a pending Stop."""
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    serial = "synthetic-serial"
    manager = memory_manager(hass)
    entry = entity_entry()
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum_platform.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    await manager.ledger.async_begin_run(
        serial,
        "plan",
        "old-run",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=False,
    )
    await manager.recovery.async_set_recovery_checkpoint(
        serial, "old-run", {"phase": "accepted"}
    )
    await manager.ledger.async_mark_started(
        serial,
        "plan",
        CleaningRoom("room-2", "Study", "vacuum", "quick"),
        run_id="old-run",
    )
    lock = manager.control.lock(serial)
    await lock.acquire()
    manager.control.begin_managed_motion(serial)
    checkpoint = manager.recovery.async_checkpoint_stop_intent
    entered = asyncio.Event()
    release = asyncio.Event()

    async def delayed_checkpoint(*args, **kwargs):
        if wait_stage == "checkpoint":
            entered.set()
            await release.wait()
        await checkpoint(*args, **kwargs)

    persist_replacement = manager.control.async_persist_reconciliation_removal

    async def delayed_replacement(*args, **kwargs):
        if wait_stage == "replacement":
            entered.set()
            await release.wait()
        await persist_replacement(*args, **kwargs)

    manager.control.async_persist_reconciliation_removal = delayed_replacement

    services = await registered_services(hass, manager)

    async def return_to_base(*_args, **_kwargs):
        await asyncio.create_task(entity.async_return_to_base())

    services.async_call.side_effect = return_to_base
    manager.recovery.async_checkpoint_stop_intent = delayed_checkpoint
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "expected_run_id": "old-run"},
    )
    with (
        patch(
            "custom_components.matic_robot.vacuum.schedule_dock_after_stop"
        ) as schedule_dock,
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, serial, {}),
        ),
    ):
        task = asyncio.create_task(
            registered_handler(services, "stop_intelligent_cleaning")(stop)
            if route == "service"
            else entity.async_stop()
        )
        try:
            await asyncio.wait_for(entered.wait(), timeout=1)
            assert await manager.ledger.async_finish_run(
                serial,
                "old-run",
                "cancelled",
                "managed_stop",
                0,
            )
            lock.release()
            await lock.acquire()
            manager.control.prepare_run(serial)
            replacement_generation = manager.control.begin_managed_motion(serial)
            await manager.ledger.async_begin_run(
                serial,
                "plan",
                "new-run",
                1,
                trigger="user",
                service="run_selected_plan",
                finish_current_room=False,
            )
            await manager.recovery.async_set_recovery_checkpoint(
                serial, "new-run", {"phase": "accepted"}
            )
            await manager.ledger.async_mark_started(
                serial,
                "plan",
                CleaningRoom("room-2", "Study", "vacuum", "quick"),
                run_id="new-run",
            )
            release.set()
            if wait_stage == "replacement":
                with pytest.raises(ServiceValidationError, match="superseded"):
                    await task
            else:
                await task
        finally:
            release.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            if lock.locked():
                lock.release()

    assert manager.ledger.active_run_id(serial) == "new-run"
    assert manager.control.managed_motion_is_current(serial, replacement_generation)
    assert not manager.control.cancellation_event(serial).is_set()
    assert "stop_intent" not in recovery_record(manager, serial)["recovery_checkpoint"]
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()
    schedule_dock.assert_not_called()


@pytest.mark.parametrize("active_run", [None, "replacement-run", "motion-replaced"])
async def test_stop_expected_run_mismatch_has_no_effect(hass, active_run) -> None:
    """A stale observer cannot Stop a newer run or unmanaged cleaning."""
    manager = memory_manager(hass)
    if active_run:
        await manager.ledger.async_begin_run(
            "serial",
            "plan",
            "old-run" if active_run == "motion-replaced" else active_run,
            1,
            trigger="user",
            service="run_selected_plan",
        )
    lock = None
    if active_run == "motion-replaced":
        lock = manager.control.lock("serial")
        await lock.acquire()
        manager.control.begin_managed_motion("serial")
        await manager.control.async_replace_managed_motion("serial")
        assert manager.ledger.active_run_id("serial") == "old-run"
        assert manager.control.cancellation_reason("serial") == "motion_replaced"
    services = await registered_services(hass, manager)
    from tests.entity_test_support import _entry as entity_entry

    entry = entity_entry()
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {
            "entity_id": ["vacuum.test"],
            "expected_run_id": "old-run",
            "include_unmanaged": True,
        },
    )
    try:
        generation = manager.control.motion_generation("serial")
        with (
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=("vacuum.test", entry, "serial", {}),
            ),
            patch.object(
                manager.control, "request_stop", wraps=manager.control.request_stop
            ) as request_stop,
            patch.object(
                manager.recovery, "async_checkpoint_stop_intent", new_callable=AsyncMock
            ) as checkpoint,
            pytest.raises(ServiceValidationError, match="run has changed"),
        ):
            await registered_handler(services, "stop_intelligent_cleaning")(stop)
        request_stop.assert_not_called()
        checkpoint.assert_not_awaited()
        services.async_call.assert_not_awaited()
        assert manager.control.motion_generation("serial") == generation
    finally:
        if lock is not None and lock.locked():
            lock.release()
