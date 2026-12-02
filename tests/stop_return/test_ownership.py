"""Only the owning session can finish a stop or clear its fence."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.stop_return import (
    async_clear_ownerless_stop_if_settled,
    async_dock_when_stop_settles,
)
from tests.entity_test_support import _state
from tests.plans.fakes import memory_manager
from tests.session_fakes import direct_state
from tests.stop_return.fakes import ENTITY, settle_stop, stop_client, stop_manager


async def test_unknown_native_status_with_cleared_identity_docks_and_confirms(
    hass,
) -> None:
    """Stable task-ended evidence lets STOP settle without decoding status IDs."""
    hass.states.async_set(ENTITY, "idle", {})
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    token = manager.control.stop_fence_token("serial")
    assert token is not None

    client = MaticHermesClient("192.0.2.1", 16320)
    client.async_get_property = AsyncMock(side_effect=[b""] * 12)
    unknown_state = replace(
        _state(idle=True).state.value.operational,
        state_codes=(108, 109, 110),
    )
    docked_state = replace(unknown_state, charging_idle=True)
    client.async_get_state = AsyncMock(
        side_effect=[unknown_state] * 3 + [docked_state] * 9
    )
    client.async_send_user_command = AsyncMock()

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "docked", {})

    sent = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        stop_fence_token=token,
    )

    assert sent
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert client.async_get_state.await_count == 5
    assert client.async_get_property.await_count == 2
    assert manager.control.stop_fence_token("serial") is None


@pytest.mark.parametrize(
    ("changes", "expected_dock"),
    [
        ({"state_codes": ()}, True),
        ({"charging": True}, True),
        ({"charging": True, "cleaning": True}, False),
        ({"charging": True, "paused": True}, False),
        ({"charging": True, "error_codes": (999,)}, False),
        ({"returning": True}, False),
    ],
)
async def test_final_dock_uses_task_state_under_retained_identity(
    hass, monkeypatch, changes, expected_dock
) -> None:
    """A retained key is neither active-task nor native-stop evidence."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 0)
    hass.states.async_set(ENTITY, "idle", {})
    client = MaticHermesClient("192.0.2.1", 16320)
    client.async_get_property = AsyncMock(return_value=b"\x0a\x03key")
    client.async_get_state = AsyncMock(
        return_value=replace(_state(idle=True).state.value.operational, **changes)
    )
    client.async_send_user_command = AsyncMock()
    assert await client.async_get_cleaning_session_identity() == b"\x0a\x03key"

    assert await settle_stop(hass, client, stop_manager()) is expected_dock

    assert client.async_get_state.await_count == (2 if expected_dock else 1)
    if expected_dock and not changes.get("charging"):
        client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    else:
        client.async_send_user_command.assert_not_awaited()


async def test_retained_inactive_identity_allows_exact_ownerless_fence_clear(
    hass,
) -> None:
    """Native inactivity clears only the captured stop token after dock readback."""
    hass.states.async_set(ENTITY, "charging", {})
    client = MaticHermesClient("192.0.2.1", 16320)
    client.async_get_property = AsyncMock(return_value=b"\x0a\x03key")
    client.async_get_state = AsyncMock(
        return_value=replace(_state(idle=True).state.value.operational, charging=True)
    )
    manager = SimpleNamespace(
        control=SimpleNamespace(
            stop_fence_token=MagicMock(return_value=7),
            async_clear_stop_pending_if_token=AsyncMock(return_value=True),
        )
    )
    assert await client.async_get_cleaning_session_identity() == b"\x0a\x03key"

    assert await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=client.async_get_active_cleaning_session_state,
        fresh_state=client.async_get_state,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )

    manager.control.async_clear_stop_pending_if_token.assert_awaited_once_with(
        "serial", 7, run_id=None
    )


async def test_final_dock_preserves_run_correlation_and_closes_stop(hass) -> None:
    """The final DOCK observation and callback share the stopped run ID."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    scope: dict[str, str | None] = {"run_id": None}
    observed_scopes: list[str | None] = []

    def set_run_id(run_id: str | None) -> None:
        scope["run_id"] = run_id

    def get_run_id() -> str | None:
        return scope["run_id"]

    async def refresh() -> None:
        observed_scopes.append(scope["run_id"])
        hass.states.async_set(ENTITY, "charging", {})

    on_docked = AsyncMock()

    docked = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=stop_manager(),
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        set_run_id=set_run_id,
        get_run_id=get_run_id,
        on_docked=on_docked,
    )

    assert docked is True
    assert observed_scopes == ["run-1"]
    assert scope["run_id"] is None
    on_docked.assert_awaited_once()


@pytest.mark.parametrize("native_active", [False, True, None, "error"])
async def test_ownerless_stop_fence_clears_only_after_native_inactive_dock(
    hass, monkeypatch, native_active: bool | str | None
) -> None:
    """A docked session state alone cannot clear an ownerless STOP fence."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 0)
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "docked", {})
    client = stop_client(session=native_active)
    if native_active is False:
        client.async_get_state = AsyncMock(
            return_value=direct_state(charging_idle=True)
        )
    if native_active == "error":
        client.async_get_active_cleaning_session_state = AsyncMock(
            side_effect=MaticError("unavailable")
        )

    settled = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=AsyncMock(),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        stop_fence_token=token,
    )

    assert settled is (native_active is False)
    assert client.async_get_active_cleaning_session_state.await_count == (
        2 if native_active is False else 1
    )
    if native_active is False:
        assert manager.control.stop_fence_token("serial") is None
    else:
        assert manager.control.stop_fence_token("serial") == token


@pytest.mark.parametrize("native_active", [False, True])
async def test_managed_dock_callback_requires_native_inactive(
    hass, monkeypatch, native_active: bool
) -> None:
    """A charging state cannot terminalize a run while native activity remains."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TIMEOUT_SECONDS", 0)
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial", run_id="run-1")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "charging", {})
    client = stop_client(session=native_active)
    if native_active is False:
        client.async_get_state = AsyncMock(
            return_value=direct_state(charging_idle=True)
        )
    on_docked = AsyncMock()

    settled = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=AsyncMock(),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        on_docked=on_docked,
        stop_fence_token=token,
    )

    if native_active:
        assert not settled
        on_docked.assert_not_awaited()
        assert manager.control.stop_fence_token("serial") == token
    else:
        assert settled
        on_docked.assert_awaited_once()


async def test_transient_native_probe_failure_retries_until_stop_settles(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=[False, MaticError("transient"), False])
    client.async_get_state = AsyncMock(
        side_effect=[direct_state(), direct_state(charging_idle=True)]
    )

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "docked", {})

    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)

    sent = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        stop_fence_token=token,
    )

    assert sent
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert client.async_get_active_cleaning_session_state.await_count == 3
    assert manager.control.stop_fence_token("serial") is None


async def test_persistent_native_probe_failure_keeps_fence_after_dock_send(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=[False, True])

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "docked", {})

    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 0)

    sent = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        stop_fence_token=token,
    )

    assert sent
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert client.async_get_active_cleaning_session_state.await_count == 2
    assert manager.control.stop_fence_token("serial") == token


async def test_ownerless_preflight_rejects_state_change_during_native_read(
    hass,
) -> None:
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    hass.states.async_set(ENTITY, "charging", {})

    async def active_read() -> bool:
        hass.states.async_set(ENTITY, "cleaning", {})
        return False

    assert not await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=active_read,
        fresh_state=AsyncMock(return_value=direct_state(charging=True)),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
    assert manager.control.stop_pending("serial")


async def test_ownerless_preflight_preserves_new_fence_created_during_probe(
    hass,
) -> None:
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial")
    hass.states.async_set(ENTITY, "charging", {})
    current_token: int | None = None

    async def active_read() -> bool:
        nonlocal current_token
        await manager.control.async_mark_stop_pending("serial")
        current_token = manager.control.stop_fence_token("serial")
        return False

    assert not await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=active_read,
        fresh_state=AsyncMock(return_value=direct_state(charging=True)),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
    assert current_token is not None
    assert manager.control.stop_fence_token("serial") == current_token


async def test_ownerless_preflight_skips_native_read_without_a_fence(hass) -> None:
    manager = CleaningPlanManager(hass)
    native_active = AsyncMock(return_value=False)

    assert not await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=native_active,
        fresh_state=AsyncMock(return_value=direct_state(charging=True)),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
    native_active.assert_not_awaited()


async def test_run_owned_fence_is_retained_without_settlement_owner(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = memory_manager(hass)
    await manager.control.async_mark_stop_pending("serial", run_id="run-1")
    token = manager.control.stop_fence_token("serial")
    assert token is not None
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=[False, False])

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "docked", {})

    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 0)

    sent = await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        run_id="run-1",
        stop_fence_token=token,
    )

    assert sent
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    assert manager.control.stop_fence_token("serial") == token


async def test_final_dock_does_not_clear_a_newer_run_scope(hass) -> None:
    """A replacement run keeps ownership of the activity journal."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    scope: dict[str, str | None] = {"run_id": None}

    def set_run_id(run_id: str | None) -> None:
        scope["run_id"] = run_id

    async def on_docked() -> None:
        scope["run_id"] = "run-new"

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "charging", {})

    assert (
        await async_dock_when_stop_settles(
            hass,
            client=client,
            refresh=refresh,
            manager=stop_manager(),
            serial_number="serial",
            entity_id=ENTITY,
            run_id="run-old",
            set_run_id=set_run_id,
            get_run_id=lambda: scope["run_id"],
            on_docked=on_docked,
        )
        is True
    )
    assert scope["run_id"] == "run-new"


async def test_rejected_dock_clears_its_run_scope(hass) -> None:
    """A failed final command releases the run scope it claimed."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    client.async_send_user_command = AsyncMock(side_effect=MaticError("rejected"))
    scope: dict[str, str | None] = {"run_id": None}

    def set_run_id(run_id: str | None) -> None:
        scope["run_id"] = run_id

    assert (
        await async_dock_when_stop_settles(
            hass,
            client=client,
            refresh=AsyncMock(),
            manager=stop_manager(),
            serial_number="serial",
            entity_id=ENTITY,
            run_id="run-1",
            set_run_id=set_run_id,
            get_run_id=lambda: scope["run_id"],
        )
        is False
    )
    assert scope["run_id"] is None


async def test_final_dock_does_not_close_run_without_docked_state(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An accepted DOCK command alone does not create dock evidence."""
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    # Keep the first confirmation inside the deadline, then advance beyond it
    # after a second refresh regardless of scheduler latency.
    monkeypatch.setattr(
        stop_return, "monotonic", MagicMock(side_effect=[0, 0, 0, 0, 2])
    )
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    on_docked = AsyncMock()
    refresh = AsyncMock()

    assert (
        await async_dock_when_stop_settles(
            hass,
            client=client,
            refresh=refresh,
            manager=stop_manager(),
            serial_number="serial",
            entity_id=ENTITY,
            on_docked=on_docked,
        )
        is True
    )
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    on_docked.assert_not_awaited()
    assert refresh.await_count >= 2


async def test_final_dock_confirmation_aborts_replacement_motion(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A replacement task cannot claim an obsolete final DOCK."""
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 1)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "cleaning", {})

    on_docked = AsyncMock()
    assert await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=stop_manager(),
        serial_number="serial",
        entity_id=ENTITY,
        on_docked=on_docked,
    )
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    on_docked.assert_not_awaited()


async def test_final_dock_confirmation_survives_stop_fence_expiry(hass) -> None:
    """An accepted DOCK keeps its independent confirmation window."""
    hass.states.async_set(ENTITY, "idle", {})
    client = stop_client(session=False)
    manager = stop_manager()
    manager.control.stop_pending.side_effect = [True, True, True]
    on_docked = AsyncMock()

    async def refresh() -> None:
        hass.states.async_set(ENTITY, "charging", {})

    assert await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
        on_docked=on_docked,
    )
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)
    on_docked.assert_awaited_once()


async def test_idle_native_inactivity_does_not_clear_ownerless_dock_fence(hass) -> None:
    hass.states.async_set(ENTITY, "idle", {})
    manager = SimpleNamespace(
        control=SimpleNamespace(
            stop_fence_token=MagicMock(return_value=7),
            async_clear_stop_pending_if_token=AsyncMock(return_value=True),
        )
    )
    assert not await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=AsyncMock(return_value=False),
        fresh_state=AsyncMock(return_value=direct_state()),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
    manager.control.async_clear_stop_pending_if_token.assert_not_awaited()
    assert manager.control.stop_fence_token("serial") == 7
