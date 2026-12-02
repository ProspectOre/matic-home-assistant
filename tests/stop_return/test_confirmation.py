"""Confirm docking against the current robot session and run."""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.stop_return import (
    async_confirm_docked,
    async_dock_when_stop_settles,
    async_mark_run_docked,
    schedule_dock_confirmation,
)
from tests.plans.fakes import memory_manager
from tests.session_fakes import direct_state
from tests.stop_return.fakes import ENTITY, settle_stop, stop_client, stop_manager


@pytest.mark.parametrize("state", ["docked", "charging", "returning"])
async def test_cached_homeward_state_with_fresh_ready_robot_dispatches_dock(
    hass, state: str
) -> None:
    hass.states.async_set(ENTITY, state, {})
    client = stop_client(session=False)

    assert await settle_stop(hass, client, stop_manager()) is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


@pytest.mark.parametrize("state", ["docked", "charging"])
async def test_already_docked_stop_closes_the_correlated_run(hass, state: str) -> None:
    """An OEM stop that already reached the dock still records dock evidence."""
    hass.states.async_set(ENTITY, state, {})
    on_docked = AsyncMock()

    assert await async_dock_when_stop_settles(
        hass,
        client=stop_client(session=False),
        refresh=AsyncMock(),
        manager=stop_manager(),
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        set_run_id=MagicMock(),
        on_docked=on_docked,
    )
    on_docked.assert_awaited_once()


async def test_returning_stop_waits_for_correlated_dock(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A returning robot is confirmed at the dock before closing the run."""
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    hass.states.async_set(ENTITY, "returning", {})
    refresh = AsyncMock(side_effect=lambda: hass.states.async_set(ENTITY, "docked", {}))
    on_docked = AsyncMock()

    assert await async_dock_when_stop_settles(
        hass,
        client=stop_client(session=False),
        refresh=refresh,
        manager=stop_manager(),
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        set_run_id=MagicMock(),
        on_docked=on_docked,
    )
    on_docked.assert_awaited_once()


async def test_schedule_confirmation_registers_and_closes_docked_run(hass) -> None:
    manager = stop_manager()
    hass.states.async_set(ENTITY, "charging", {})
    on_docked = AsyncMock()
    scope: dict[str, str | None] = {"run_id": None}
    observed_scopes: list[str | None] = []

    def set_run_id(run_id: str | None) -> None:
        scope["run_id"] = run_id

    async def refresh() -> None:
        observed_scopes.append(scope["run_id"])

    schedule_dock_confirmation(
        hass,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        on_docked=on_docked,
        set_run_id=set_run_id,
        get_run_id=lambda: scope["run_id"],
    )
    await hass.async_block_till_done()

    manager.control.register_reconciliation_task.assert_called_once()
    on_docked.assert_awaited_once()
    assert observed_scopes == ["run-1"]
    assert scope["run_id"] is None


async def test_confirmation_waits_for_docked_state(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    hass.states.async_set(ENTITY, "returning", {})
    refresh = AsyncMock(side_effect=lambda: hass.states.async_set(ENTITY, "docked", {}))
    on_docked = AsyncMock()

    assert await async_confirm_docked(
        hass, refresh=refresh, entity_id=ENTITY, on_docked=on_docked
    )
    on_docked.assert_awaited_once()


async def test_confirmation_times_out_without_docked_state(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 0)
    hass.states.async_set(ENTITY, "returning", {})
    on_docked = AsyncMock()

    assert not await async_confirm_docked(
        hass, refresh=AsyncMock(), entity_id=ENTITY, on_docked=on_docked
    )
    on_docked.assert_not_awaited()


@pytest.mark.parametrize("state", ["cleaning", "paused"])
async def test_confirmation_aborts_after_replacement_motion(hass, state: str) -> None:
    """A later unrelated task cannot upgrade this run when it docks."""
    hass.states.async_set(ENTITY, state, {})
    on_docked = AsyncMock()

    assert not await async_confirm_docked(
        hass, refresh=AsyncMock(), entity_id=ENTITY, on_docked=on_docked
    )
    on_docked.assert_not_awaited()


async def test_confirmation_refreshes_past_stale_pre_dock_state(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stale pre-command cleaning state gets one bounded transition edge."""
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TRANSITION_GRACE_SECONDS", 1)
    hass.states.async_set(ENTITY, "cleaning", {})
    refresh_count = 0

    async def refresh() -> None:
        nonlocal refresh_count
        refresh_count += 1
        if refresh_count == 2:
            hass.states.async_set(ENTITY, "returning", {})
        elif refresh_count == 3:
            hass.states.async_set(ENTITY, "charging", {})

    on_docked = AsyncMock()
    assert await async_confirm_docked(
        hass, refresh=refresh, entity_id=ENTITY, on_docked=on_docked
    )
    on_docked.assert_awaited_once()
    assert refresh_count == 3


async def test_confirmation_aborts_persistent_replacement_motion(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Persistent cleaning after the transition edge cannot claim the dock."""
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, "cleaning", {})
    on_docked = AsyncMock()

    assert not await async_confirm_docked(
        hass, refresh=AsyncMock(), entity_id=ENTITY, on_docked=on_docked
    )
    on_docked.assert_not_awaited()


async def test_confirmation_does_not_claim_a_newer_run_scope(hass) -> None:
    """A newer activity scope prevents an obsolete dock watcher from running."""
    hass.states.async_set(ENTITY, "charging", {})
    set_run_id = MagicMock()
    on_docked = AsyncMock()

    assert not await async_confirm_docked(
        hass,
        refresh=AsyncMock(),
        entity_id=ENTITY,
        on_docked=on_docked,
        run_id="run-old",
        set_run_id=set_run_id,
        get_run_id=lambda: "run-new",
    )
    set_run_id.assert_not_called()
    on_docked.assert_not_awaited()


async def test_timeout_failure_can_finalize_while_dock_confirmation_waits(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A dock watcher must release the command lease for failure persistence."""
    manager = memory_manager(hass)
    motion_token = manager.control.begin_managed_motion("serial")
    await manager.control.async_mark_stop_pending("serial", run_id="run-1")
    token = manager.control.stop_fence_token("serial")
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    client.async_get_state = AsyncMock(
        side_effect=[direct_state(), direct_state(charging=True)]
    )
    dock_sent = asyncio.Event()
    failure_saved = asyncio.Event()

    async def send(_command) -> None:
        dock_sent.set()

    client.async_send_user_command.side_effect = send

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "charging", {})
        await asyncio.sleep(0)

    async def save_failure() -> None:
        await dock_sent.wait()
        async with manager.control.managed_reconciliation(
            "serial", motion_token
        ) as owned:
            assert owned
            failure_saved.set()

    async def on_docked() -> bool:
        return failure_saved.is_set()

    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 30)
    writer = asyncio.create_task(save_failure())
    watcher = asyncio.create_task(
        async_dock_when_stop_settles(
            hass,
            client=client,
            refresh=refresh,
            manager=manager,
            serial_number="serial",
            entity_id=ENTITY,
            run_id="run-1",
            stop_fence_token=token,
            on_docked=on_docked,
        )
    )
    try:
        async with asyncio.timeout(1):
            await failure_saved.wait()
            assert await watcher
            await writer
    finally:
        for task in (writer, watcher):
            task.cancel()
        await asyncio.gather(writer, watcher, return_exceptions=True)
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


@pytest.mark.parametrize("matching_fence", [True, False])
async def test_failed_run_dock_settlement_preserves_failure_and_credit(
    hass, matching_fence: bool
) -> None:
    """Only its captured fence can settle a failed run without changing credit."""
    manager = memory_manager(hass)
    before = {
        "run_id": "run-1",
        "plan_id": "test-plan",
        "provenance": "user",
        "trigger": "user",
        "outcome": "failed",
        "completed_room_count": 0,
    }
    manager.repository.robot("serial")["last_run"] = dict(before)
    await manager.control.async_mark_stop_pending("serial", run_id="run-1")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    if not matching_fence:
        await manager.control.async_mark_stop_pending("serial", run_id="run-new")
    assert (
        await async_mark_run_docked(manager, "serial", "run-1", ENTITY, None, token)
        is matching_fence
    )
    assert manager.history.snapshot("serial")["last_run"] == before
    assert manager.control.stop_pending("serial") is (not matching_fence)


@pytest.mark.parametrize("replacement", ["new_fence", "new_run", "unload"])
async def test_post_dispatch_dock_confirmation_preserves_replacement_or_unload(
    hass, replacement: str
) -> None:
    """Releasing the lease cannot settle an old fence after ownership changes."""
    manager = memory_manager(hass)
    record = {
        "run_id": "run-1",
        "plan_id": "plan",
        "outcome": "failed",
        "completed_room_count": 0,
        "provenance": "user",
        "trigger": "user",
    }
    manager.repository.robot("serial")["last_run"] = dict(record)
    await manager.control.async_mark_stop_pending("serial", run_id="run-1")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)

    async def refresh() -> None:
        # This is the first await after releasing the guarded DOCK dispatch.
        assert not manager.control.command_lock("serial").locked()
        hass.states.async_set(ENTITY, "docked", {})
        if replacement == "unload":
            await manager.control.async_close_command_admission_and_wait("serial")
            await manager.repository.async_close_metadata_admission_and_wait("serial")
        else:
            await manager.control.async_mark_stop_pending("serial", run_id="run-new")
            if replacement == "new_run":
                manager.repository.robot("serial")["last_run"] = {
                    **record,
                    "run_id": "run-new",
                }

    async def on_docked() -> bool:
        return await async_mark_run_docked(
            manager, "serial", "run-1", ENTITY, None, token
        )

    assert await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        stop_fence_token=token,
        on_docked=on_docked,
    )
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert manager.control.stop_pending("serial")
    expected = {**record, "run_id": "run-new"} if replacement == "new_run" else record
    assert manager.history.snapshot("serial")["last_run"] == expected
