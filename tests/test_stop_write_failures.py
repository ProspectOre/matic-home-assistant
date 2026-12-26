"""Stop safety when saving intent or receiving the command reply fails."""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import service_execution, stop_return, vacuum
from custom_components.matic_robot.client import MaticError, UserCommand
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import CleaningRoom, PlanStopDecision
from custom_components.matic_robot.stop_return import admit_stop
from tests.plans.fakes import memory_manager
from tests.session_fakes import direct_state
from tests.test_entities import _entry

SERIAL = "synthetic-serial"


async def test_service_stop_retries_after_managed_checkpoint_failure(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run", 1, trigger="user", service="run_selected_plan"
    )
    await manager.ledger.async_mark_started(
        SERIAL,
        "plan",
        CleaningRoom("kitchen", "Kitchen", "vacuum", "standard"),
        run_id="run",
    )
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    checkpoint = manager.recovery.async_checkpoint_stop_intent
    attempts = 0

    async def fail_once(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError("disk full")
        await checkpoint(*args, **kwargs)

    async def dispatch(*args, **kwargs):
        await entity.async_return_to_base()

    lock = manager.control.lock(SERIAL)
    await lock.acquire()
    try:
        with (
            patch.object(manager.recovery, "async_checkpoint_stop_intent", fail_once),
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=("vacuum.test", entry, SERIAL, {}),
            ),
            patch.object(type(hass.services), "async_call", side_effect=dispatch),
            patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"),
        ):
            with pytest.raises(OSError, match="disk full"):
                await service_execution._async_stop_intelligent_cleaning(
                    hass, manager, stop, ["vacuum.test"]
                )
            assert manager.control.stop_pending(SERIAL)
            assert await manager.ledger.async_finish_run(
                SERIAL,
                "run",
                "cancelled",
                "managed_stop",
                0,
                cause="managed_cancellation",
            )
            lock.release()
            await service_execution._async_stop_intelligent_cleaning(
                hass, manager, stop, ["vacuum.test"]
            )
    finally:
        if lock.locked():
            lock.release()
    commands = entry.runtime_data.session.client.async_send_user_command.await_args_list
    assert [call.args[0] for call in commands] == [UserCommand.STOP, UserCommand.STOP]


@pytest.mark.parametrize("route", ["vacuum", "service"])
async def test_stop_survives_failed_intent_save(hass, route) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    manager.control.begin_managed_motion(SERIAL)
    checkpoint = AsyncMock(side_effect=OSError("disk full"))
    client = entry.runtime_data.session.client

    async def send(command, *, on_transmitted=None):
        if on_transmitted is not None:
            on_transmitted()

    client.async_send_user_command = AsyncMock(side_effect=send)
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "include_unmanaged": True},
    )

    async def dispatch(*args, **kwargs):
        await entity.async_return_to_base()

    with (
        patch.object(manager.recovery, "async_checkpoint_stop_intent", checkpoint),
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, {}),
        ),
        patch.object(type(hass.services), "async_call", side_effect=dispatch),
        patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop") as watch,
    ):
        with pytest.raises(OSError, match="disk full"):
            if route == "vacuum":
                await entity.async_stop()
            else:
                await service_execution._async_stop_intelligent_cleaning(
                    hass, manager, stop, ["vacuum.test"]
                )
        client.async_send_user_command.assert_awaited_once()
        assert client.async_send_user_command.await_args.args == (UserCommand.STOP,)
        assert manager.control.stop_pending(SERIAL)
        watch.assert_called_once()

    with patch("custom_components.matic_robot.vacuum.schedule_dock_after_stop"):
        await entity.async_stop()
    assert client.async_send_user_command.await_count == 2


@pytest.mark.parametrize("failure", ["lost", "timeout", "cancelled"])
async def test_written_stop_keeps_fence_and_watcher_on_missing_reply(
    hass, failure
) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"
    manager.control.begin_managed_motion(SERIAL)
    client = entry.runtime_data.session.client
    docked = False
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_state = AsyncMock(
        side_effect=lambda: direct_state(charging_idle=docked)
    )
    hass.states.async_set("vacuum.test", "cleaning")

    async def send(command, **kwargs):
        nonlocal docked
        if command is UserCommand.DOCK:
            docked = True
            return
        assert command is UserCommand.STOP
        callback = kwargs.get("on_transmitted")
        if callback:
            callback()
        if failure == "cancelled":
            raise asyncio.CancelledError
        if failure == "timeout":
            raise TimeoutError("reply timed out")
        raise MaticError("reply lost")

    client.async_send_user_command = AsyncMock(side_effect=send)
    error = {
        "lost": MaticError,
        "timeout": TimeoutError,
        "cancelled": asyncio.CancelledError,
    }[failure]
    with patch(
        "custom_components.matic_robot.vacuum.schedule_dock_after_stop"
    ) as watch:
        with pytest.raises(error):
            await entity.async_stop()
        assert manager.control.stop_pending(SERIAL)
        watch.assert_called_once()
    with pytest.raises(ServiceValidationError) as start:
        await entity.async_start()
    assert start.value.translation_key == "robot_stop_pending"
    with pytest.raises(ServiceValidationError) as resume:
        await entity._commands.async_send_user_command(UserCommand.RESUME)
    assert resume.value.translation_key == "robot_stop_pending"
    client.async_send_user_command.assert_awaited_once()

    client.async_get_active_cleaning_session_state.return_value = False
    hass.states.async_set("vacuum.test", "idle")

    async def refresh():
        if docked:
            hass.states.async_set("vacuum.test", "docked")

    token = manager.control.stop_fence_token(SERIAL)
    assert token is not None
    assert await stop_return.async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number=SERIAL,
        entity_id="vacuum.test",
        stop_fence_token=token,
    )
    assert [
        call.args[0] for call in client.async_send_user_command.await_args_list
    ] == [UserCommand.STOP, UserCommand.DOCK]
    assert not manager.control.stop_pending(SERIAL)


async def test_graceful_stop_save_failure_does_not_send(hass) -> None:
    manager = memory_manager(hass)
    target = {"kind": "room", "id": "kitchen", "name": "Kitchen"}
    with (
        patch.object(
            manager.control,
            "request_stop",
            return_value=PlanStopDecision("after_room", target=target),
        ),
        patch.object(
            manager.recovery,
            "async_checkpoint_stop_intent",
            AsyncMock(side_effect=OSError("disk full")),
        ),
        pytest.raises(OSError, match="disk full"),
    ):
        async with admit_stop(manager, SERIAL):
            pytest.fail("A failed graceful Stop must not be admitted")


async def test_queued_stop_does_not_dispatch_after_newer_motion(hass) -> None:
    manager = memory_manager(hass)
    lock = manager.control.command_lock(SERIAL)
    await lock.acquire()

    async def stop():
        async with admit_stop(manager, SERIAL) as admitted:
            return admitted

    pending = asyncio.create_task(stop())
    await asyncio.sleep(0)
    manager.control.begin_managed_motion(SERIAL)
    lock.release()
    assert await pending is None


async def test_superseded_managed_return_sends_nothing(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.test"

    @asynccontextmanager
    async def superseded(*args, **kwargs):
        yield None

    with (
        manager.control.managed_stop_dispatch(
            SERIAL, expected_generation=0, expected_stop_generation=0
        ),
        patch.object(manager.control, "external_motion", superseded),
    ):
        await entity.async_return_to_base()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_stop_rejected_before_write_leaves_no_fence(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    client = entry.runtime_data.session.client
    client.async_send_user_command = AsyncMock(side_effect=MaticError("not written"))
    with pytest.raises(MaticError, match="not written"):
        await vacuum.async_send_stop(entry, manager, SERIAL, None)
    assert not manager.control.stop_pending(SERIAL)


async def test_stop_without_write_notification_does_not_arm_fence(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.session.client.async_send_user_command = AsyncMock()
    with patch.object(manager.repository, "async_save_fences", AsyncMock()) as save:
        await vacuum.async_send_stop(entry, manager, SERIAL, None)
    assert not manager.control.stop_pending(SERIAL)
    save.assert_not_awaited()


async def test_successful_service_stop_returns_without_save_error(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "include_unmanaged": True},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, {}),
        ),
        patch.object(
            type(hass.services), "async_call", new_callable=AsyncMock
        ) as dispatch,
    ):
        await service_execution._async_stop_intelligent_cleaning(
            hass, manager, call, ["vacuum.test"]
        )
    dispatch.assert_awaited_once()
