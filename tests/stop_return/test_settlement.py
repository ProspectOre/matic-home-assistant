"""Recognize when an accepted Stop has settled."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.stop_return import (
    async_clear_ownerless_stop_if_settled,
    async_dock_when_stop_settles,
)
from tests.session_fakes import direct_state
from tests.stop_return.fakes import (
    ENTITY,
    settle_stop,
    stop_client,
    stop_command_context,
    stop_manager,
)


async def test_docks_once_the_stopped_task_reports_inactive(hass) -> None:
    """A settled stop docks immediately instead of waiting out the countdown."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    refresh = AsyncMock()

    docked = await settle_stop(hass, client, stop_manager(), refresh)

    assert docked is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    refresh.assert_awaited_once()


async def test_cached_docked_but_fresh_ready_state_dispatches_dock(hass) -> None:
    """A stale HA docked state cannot settle STOP while the robot is ready."""
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=False)

    assert await settle_stop(hass, client, stop_manager())

    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_cached_docked_but_fresh_ready_does_not_clear_stop_fence(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=False)
    manager = SimpleNamespace(
        control=SimpleNamespace(
            stop_fence_token=MagicMock(return_value=7),
            async_clear_stop_pending_if_token=AsyncMock(return_value=True),
        )
    )

    assert not await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=client.async_get_active_cleaning_session_state,
        fresh_state=client.async_get_state,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )

    manager.control.async_clear_stop_pending_if_token.assert_not_awaited()


async def test_unreadable_direct_state_never_proves_docking(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    assert not await stop_return.async_native_stop_is_settled(
        hass,
        AsyncMock(return_value=False),
        ENTITY,
        fresh_state=AsyncMock(side_effect=MaticError("unavailable")),
    )


@pytest.mark.parametrize(
    "changes", [{"returning": True}, {"cleaning": True}, {"paused": True}]
)
async def test_fresh_moving_states_do_not_prove_docking(hass, changes) -> None:
    hass.states.async_set(ENTITY, "idle", {})
    assert not await stop_return.async_native_stop_is_settled(
        hass,
        AsyncMock(return_value=False),
        ENTITY,
        fresh_state=AsyncMock(return_value=direct_state(**changes)),
    )


async def test_fresh_charging_with_latched_error_can_clear_stop_fence(hass) -> None:
    """An explicit physical charging flag remains dock evidence with warnings."""
    hass.states.async_set(ENTITY, "charging", {})
    manager = SimpleNamespace(
        control=SimpleNamespace(
            stop_fence_token=MagicMock(return_value=7),
            async_clear_stop_pending_if_token=AsyncMock(return_value=True),
        )
    )

    assert await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=AsyncMock(return_value=False),
        fresh_state=AsyncMock(
            return_value=direct_state(charging=True, error_codes=(999,))
        ),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
    manager.control.async_clear_stop_pending_if_token.assert_awaited_once_with(
        "serial", 7, run_id=None
    )


async def test_replacement_during_fresh_state_read_prevents_dock(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    manager = stop_manager()
    client = stop_client(session=False)

    async def replacement_state() -> SimpleNamespace:
        hass.states.async_set(ENTITY, "cleaning", {})
        return SimpleNamespace(
            returning=False,
            cleaning=False,
            paused=False,
            charging=False,
            charging_idle=False,
            error_codes=(),
        )

    client.async_get_state = AsyncMock(side_effect=replacement_state)

    assert not await settle_stop(hass, client, manager)
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize(
    "snapshot", [direct_state(error_codes=(999,)), SimpleNamespace()]
)
async def test_incomplete_or_error_only_fresh_snapshot_is_not_treated_as_ready(
    hass, monkeypatch, snapshot
) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 0)
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(return_value=snapshot)

    assert not await settle_stop(hass, client, stop_manager())
    client.async_send_user_command.assert_not_awaited()


async def test_new_stop_fence_wins_during_fresh_dock_read(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    manager = stop_manager()
    manager.control.stop_pending.side_effect = [True, True, False]
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(return_value=direct_state(charging_idle=True))

    assert not await settle_stop(hass, client, manager)
    client.async_send_user_command.assert_not_awaited()


async def test_replacement_during_fresh_dock_read_prevents_settlement(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=False)

    async def replacement_state() -> SimpleNamespace:
        hass.states.async_set(ENTITY, "cleaning", {})
        return direct_state(charging_idle=True)

    client.async_get_state = AsyncMock(side_effect=replacement_state)

    assert not await settle_stop(hass, client, stop_manager())
    client.async_send_user_command.assert_not_awaited()


async def test_fresh_replacement_state_never_dispatches_dock(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(return_value=direct_state(cleaning=True))

    assert not await settle_stop(hass, client, stop_manager())
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("run_id", [None, "run"])
async def test_stop_callback_without_finalizer_keeps_fence(hass, run_id) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    manager = stop_manager()
    manager.control.stop_fence_token = MagicMock(return_value=4)
    # The run control refuses: the fence now belongs to a run.
    manager.control.async_clear_stop_pending_if_token = AsyncMock(return_value=False)
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(return_value=direct_state(charging_idle=True))

    assert not await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=AsyncMock(),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        run_id=run_id,
        stop_fence_token=4,
    )
    clear = manager.control.async_clear_stop_pending_if_token
    if run_id is None:
        clear.assert_awaited_with("serial", 4, run_id=None)
    else:
        # A run's fence settles only through that run's finalizer.
        clear.assert_not_awaited()


async def test_transient_fresh_state_failure_retries_until_ready(
    hass, monkeypatch
) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 1)
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(
        side_effect=[MaticError("temporary read failure"), direct_state()]
    )

    assert await settle_stop(hass, client, stop_manager())
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_transient_native_failure_with_cached_homeward_retries(hass, monkeypatch):
    hass.states.async_set(ENTITY, "docked", {})
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 1)
    client = stop_client(session=[MaticError("temporary native failure"), False])

    assert await settle_stop(hass, client, stop_manager())
    assert client.async_get_active_cleaning_session_state.await_count == 2
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_already_docked_callback_runs_after_command_lease_releases(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(return_value=direct_state(charging_idle=True))
    manager = stop_manager()
    lock = asyncio.Lock()
    manager.control.command_lock = MagicMock(return_value=lock)
    manager.control.external_command = MagicMock(
        side_effect=lambda _serial: stop_command_context(manager, _serial)
    )
    manager.control.stop_fence_token = MagicMock(return_value=3)
    on_docked = AsyncMock(return_value=True)

    async def reacquire_command_lease() -> bool:
        async with manager.control.external_command("serial"):
            return await on_docked()

    assert await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=AsyncMock(),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        stop_fence_token=3,
        on_docked=reacquire_command_lease,
    )
    on_docked.assert_awaited_once()


@pytest.mark.parametrize("state", ["cleaning", "paused"])
async def test_skips_when_new_work_replaced_the_stop(
    hass, state: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, state, {})
    client = stop_client(session=False)

    assert await settle_stop(hass, client, stop_manager()) is False
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("state", ["cleaning", "paused"])
async def test_refreshes_past_the_stale_pre_stop_state_before_docking(
    hass, state: str
) -> None:
    """The accepted STOP can settle before the session leaves cleaning."""
    hass.states.async_set(ENTITY, state, {})
    client = stop_client(session=False)

    def settle_state() -> None:
        hass.states.async_set(ENTITY, "idle", {})

    refresh = AsyncMock(side_effect=settle_state)

    assert await settle_stop(hass, client, stop_manager(), refresh) is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert refresh.await_count == 2


async def test_abandons_when_new_work_starts_after_stop_settlement(hass) -> None:
    """A post-settlement cleaning edge belongs to replacement motion."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=True)

    async def start_replacement() -> bool:
        hass.states.async_set(ENTITY, "cleaning", {})
        return True

    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=start_replacement
    )
    refresh = AsyncMock()

    assert await settle_stop(hass, client, stop_manager(), refresh) is False
    client.async_get_active_cleaning_session_state.assert_awaited_once()
    client.async_send_user_command.assert_not_awaited()
    refresh.assert_not_awaited()


async def test_skips_when_the_stop_fence_was_cleared(hass) -> None:
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)

    assert await settle_stop(hass, client, stop_manager(pending=False)) is False
    client.async_send_user_command.assert_not_awaited()


async def test_terminal_exit_clears_the_inherited_run_scope(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A dock watcher releases run correlation when replacement work wins."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, "cleaning", {})
    scope: dict[str, str | None] = {"run_id": "run-1"}

    assert not await async_dock_when_stop_settles(
        hass,
        client=stop_client(session=False),
        refresh=AsyncMock(),
        manager=stop_manager(),
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        set_run_id=lambda run_id: scope.update(run_id=run_id),
        get_run_id=lambda: scope["run_id"],
    )
    assert scope["run_id"] is None


async def test_cancellation_clears_the_inherited_run_scope(hass) -> None:
    """Cancelling a dock watcher releases correlation owned by that watcher."""
    hass.states.async_set(ENTITY, "idle", {})
    entered = asyncio.Event()

    async def read_active_session() -> bool:
        entered.set()
        await asyncio.Event().wait()
        return False

    client = stop_client()
    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=read_active_session
    )
    scope: dict[str, str | None] = {"run_id": "run-1"}
    task = asyncio.create_task(
        async_dock_when_stop_settles(
            hass,
            client=client,
            refresh=AsyncMock(),
            manager=stop_manager(),
            serial_number="serial",
            entity_id=ENTITY,
            run_id="run-1",
            set_run_id=lambda run_id: scope.update(run_id=run_id),
            get_run_id=lambda: scope["run_id"],
        )
    )
    await entered.wait()
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert scope["run_id"] is None


async def test_waits_for_an_active_session_to_end_before_docking(hass) -> None:
    """A still-running task is never docked mid-flight."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=[True, None, False])

    docked = await settle_stop(hass, client, stop_manager())

    assert docked is True
    assert client.async_get_active_cleaning_session_state.await_count == 3
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_rechecks_stop_fence_before_reading_native_session(hass) -> None:
    """A replacement that wins before the read prevents any native query."""
    hass.states.async_set(ENTITY, "idle", {})
    manager = stop_manager()
    manager.control.command_lock = MagicMock(return_value=asyncio.Lock())
    manager.control.stop_pending.side_effect = [True, False]
    client = stop_client(session=False)

    assert await settle_stop(hass, client, manager) is False
    client.async_get_active_cleaning_session_state.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()


async def test_rechecks_entity_state_before_reading_native_session(hass) -> None:
    """A state transition while taking the command lock fails closed."""
    hass.states.async_set(ENTITY, "idle", {})
    manager = stop_manager()

    class StateChangingLock:
        async def __aenter__(self):
            hass.states.async_set(ENTITY, "cleaning", {})
            return self

        async def __aexit__(self, *_args):
            return False

    manager.control.command_lock = MagicMock(return_value=StateChangingLock())
    client = stop_client(session=False)

    assert await settle_stop(hass, client, manager) is False
    client.async_get_active_cleaning_session_state.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()


async def test_rechecks_entity_state_after_native_session_read(hass) -> None:
    """A state transition during the read cannot be followed by DOCK."""
    hass.states.async_set(ENTITY, "idle", {})
    manager = stop_manager()
    manager.control.command_lock = MagicMock(return_value=asyncio.Lock())
    client = stop_client()

    async def read_active_session() -> bool:
        hass.states.async_set(ENTITY, "cleaning", {})
        return False

    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=read_active_session
    )

    assert await settle_stop(hass, client, manager) is False
    client.async_send_user_command.assert_not_awaited()


async def test_replacement_during_session_read_cannot_trigger_stale_dock(hass) -> None:
    """A replacement that starts during the native read wins the race."""
    hass.states.async_set(ENTITY, "idle", {})
    manager = stop_manager()
    manager.control.command_lock = MagicMock(return_value=asyncio.Lock())
    entered = asyncio.Event()
    release = asyncio.Event()

    async def read_active_session() -> bool:
        entered.set()
        await release.wait()
        return False

    client = stop_client()
    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=read_active_session
    )
    task = asyncio.create_task(settle_stop(hass, client, manager))
    await entered.wait()
    # The replacement path invalidates the stop fence before it waits for the
    # same command lock. The watcher must observe that invalidation after the
    # blocked session read and decline to send DOCK.
    manager.control.stop_pending.return_value = False
    release.set()

    assert await task is False
    client.async_send_user_command.assert_not_awaited()


async def test_missing_entity_and_unreadable_session_never_dock(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Absent evidence leaves the firmware countdown in charge."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 0)
    client = stop_client()
    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=MaticError("unavailable")
    )
    hass.states.async_set(ENTITY, "idle", {})

    assert await settle_stop(hass, client, stop_manager()) is False
    client.async_send_user_command.assert_not_awaited()

    hass.states.async_remove(ENTITY)
    assert await settle_stop(hass, stop_client(session=False), stop_manager()) is False


async def test_a_rejected_dock_command_is_reported_without_raising(hass) -> None:
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    client.async_send_user_command = AsyncMock(side_effect=MaticError("rejected"))

    assert await settle_stop(hass, client, stop_manager()) is False
