"""Workspace socket tests grouped by snapshot, event, replay, and lifecycle behavior."""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_HOMEASSISTANT_STOP

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.workspace_socket import (
    WorkspaceSocket,
)
from tests.workspace_socket_fixtures import (
    _connection,
    _entry,
    _Hass,
    _LifecycleEntry,
    _snapshot,
)


@pytest.mark.asyncio
async def test_untracked_entries_and_repeated_cleanup_are_safe() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))
    manager._untrack_entry("missing")
    manager._async_session_changed("entry-a")
    manager._async_scene_changed("entry-a")
    manager._async_history_changed("entry-a")
    manager._invalidate("entry-a", ["workspace"])
    assert manager._sequence.get("entry-a", 0) == 1

    manager.track_entry(entry)
    plans = entry.runtime_data.cleaning_plans
    history = entry.runtime_data.slam_history
    plan_listener = next(iter(plans.listeners))
    history_listener = next(iter(history.listeners))
    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    plan_listener()
    history_listener()
    entry.run_unload_callbacks()
    manager._untrack_entry("entry-a")
    await manager.async_stop()
    manager._invalidate("entry-a", ["workspace"])
    assert manager._sequence.get("entry-a", 0) == 1


@pytest.mark.asyncio
async def test_start_and_stop_are_idempotent_and_stop_callback_closes_manager() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)

    await manager.async_start()
    await manager.async_start()
    assert hass.bus.async_listen.call_count == 3
    assert hass.bus.async_listen_once.call_count == 0

    stop_callback = hass.bus.async_listen.call_args_list[2].args[1]
    await stop_callback(None)
    await manager.async_stop()

    assert manager._closed
    assert not manager._unsubscribers
    assert hass.bus.async_listen.call_count == 3


@pytest.mark.asyncio
async def test_async_register_returns_existing_workspace_socket() -> None:
    from custom_components.matic_robot.workspace_socket import async_register

    hass = _Hass([_entry("entry-a")])
    existing = WorkspaceSocket(hass)
    hass.data[DOMAIN] = {"workspace_socket": existing}

    with patch(
        "custom_components.matic_robot.workspace_socket.websocket_api.async_register_command"
    ) as register_command:
        assert await async_register(hass) is existing

    register_command.assert_not_called()


@pytest.mark.asyncio
async def test_async_register_creates_and_starts_workspace_socket() -> None:
    from custom_components.matic_robot.workspace_socket import async_register

    hass = _Hass([_entry("entry-a")])

    with patch(
        "custom_components.matic_robot.workspace_socket.websocket_api.async_register_command"
    ) as register_command:
        manager = await async_register(hass)

    assert manager is hass.data[DOMAIN]["workspace_socket"]
    assert isinstance(manager, WorkspaceSocket)
    assert not manager._closed
    assert len(manager._unsubscribers) == 3
    assert register_command.call_count == 2


@pytest.mark.asyncio
async def test_stop_sends_restart_resync_and_removes_subscriptions() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 11)
    await manager.async_start()

    await manager.async_stop()

    connection.send_event.assert_called_once_with(
        11, {"type": "resync", "reason": "restart"}
    )
    assert connection.subscriptions == {}
    assert not manager._subscriptions
    assert not manager._history
    assert not manager._unsubscribers
    assert hass.bus.async_listen.call_count == 3
    assert hass.bus.async_listen_once.call_count == 0


@pytest.mark.asyncio
async def test_stop_event_removes_listener_and_cleans_subscriptions(
    hass: Any, caplog: pytest.LogCaptureFixture
) -> None:
    entry = _entry("entry-a")
    with patch.object(hass.config_entries, "async_entries", return_value=[entry]):
        manager = WorkspaceSocket(hass)
        connection = _connection()
        manager.subscribe(connection, "entry-a", 11)
        stop_listener_count = hass.bus.async_listeners().get(
            EVENT_HOMEASSISTANT_STOP, 0
        )
        await manager.async_start()
        assert (
            hass.bus.async_listeners()[EVENT_HOMEASSISTANT_STOP]
            == stop_listener_count + 1
        )

        hass.bus.async_fire(EVENT_HOMEASSISTANT_STOP)
        await hass.async_block_till_done()

        assert manager._closed
        assert connection.subscriptions == {}
        connection.send_event.assert_called_once_with(
            11, {"type": "resync", "reason": "restart"}
        )
        assert hass.bus.async_listeners().get(EVENT_HOMEASSISTANT_STOP, 0) == 0

        await manager.async_stop()

    assert "Unable to remove unknown job listener" not in caplog.text


@pytest.mark.asyncio
async def test_stop_removes_pending_snapshot_cursor_cleanup() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    await manager.async_start()

    await manager.async_stop()

    assert not manager._snapshots
    assert connection.subscriptions == {}


def test_idle_entry_unload_resyncs_once_and_unregisters_lifecycle_listener() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 14)

    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)

    connection.send_event.assert_called_once_with(
        14, {"type": "resync", "reason": "entry_removed"}
    )
    assert connection.subscriptions == {}
    assert connection not in manager._snapshots
    assert manager._subscriptions == {}
    assert manager._history == {}
    assert manager._coherence_generation["entry-a"] == 2

    entry.run_unload_callbacks()
    entry.set_state(ConfigEntryState.NOT_LOADED)
    assert not entry.state_callbacks
    assert "entry-a" not in manager._tracked_entries
    connection.send_event.assert_called_once()


def test_track_entry_is_idempotent_for_same_entry_object() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))

    manager.track_entry(entry)
    manager.track_entry(entry)

    assert len(entry.state_callbacks) == 1
    assert len(entry.unload_callbacks) == 1
    assert manager._tracked_entries["entry-a"].entry is entry


def test_track_entry_replaces_prior_object_for_same_entry_id() -> None:
    first = _LifecycleEntry("entry-a")
    replacement = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([replacement]))

    manager.track_entry(first)
    manager.track_entry(replacement)

    assert not first.state_callbacks
    assert len(replacement.state_callbacks) == 1
    assert manager._tracked_entries["entry-a"].entry is replacement


@pytest.mark.asyncio
async def test_track_entry_after_socket_close_does_not_register_listener() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))
    await manager.async_stop()

    manager.track_entry(entry)

    assert not entry.state_callbacks
    assert not entry.unload_callbacks
    assert not manager._tracked_entries


@pytest.mark.asyncio
async def test_restart_unhooks_lifecycle_listener_without_duplicate_resync() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 15)

    await manager.async_stop()

    connection.send_event.assert_called_once_with(
        15, {"type": "resync", "reason": "restart"}
    )
    assert not entry.state_callbacks
    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    connection.send_event.assert_called_once()
